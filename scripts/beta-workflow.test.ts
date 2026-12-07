import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRevision, buildVersion } from "../server/app-revision.ts";
import { taggedVersion } from "../shared/update.ts";
import { parseWorkflow, root, runScript, scriptProblems, stepList, type Job, type Step, type Workflow } from "./shell-workflow-rules.ts";

const loadBeta = (): Workflow => parseWorkflow(join(root, ".github/workflows/beta.yml"));
const findStep = (job: Job, predicate: (step: Step) => boolean): Step => {
  const found = job.steps?.find(predicate);
  if (!found) throw new Error("Expected step not found in beta.yml");
  return found;
};

const withDir = async (body: (dir: string) => Promise<void>): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), "beta-workflow-"));
  try { await body(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args],
    { cwd, env: { PATH: process.env.PATH!, HOME: cwd } },
  );
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

test("Beta desktop build jobs check out the beta tag, gate it, stage on a clean base package.json, verify the stamp, and only then bump package.json", () => {
  const beta = loadBeta();
  expect(scriptProblems(beta)).toEqual([]);

  const stagingJobs = Object.entries(beta.jobs).filter(([, job]) =>
    job.steps?.some((step) => step.run?.includes("scripts/build.ts stage")));
  expect(stagingJobs.map(([id]) => id)).toEqual(["desktop"]);

  for (const [, job] of stagingJobs) {
    expect([job.needs ?? []].flat()).toEqual(["pick", "tag"]);
    const checkout = findStep(job, (step) => step.uses?.startsWith("actions/checkout@") === true);
    expect(checkout.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(checkout.with).toEqual({
      ref: "refs/tags/${{ needs.pick.outputs.tag }}",
      "persist-credentials": false,
    } as unknown as Record<string, string>);

    const names = stepList(job);
    const checkoutAt = names.indexOf("actions/checkout");
    const tagGateAt = names.indexOf("Require the beta tag's commit");
    const installClientAt = names.indexOf("Install the client's packages");
    const installAppAt = names.indexOf("Install the app's packages");
    const stageAt = names.indexOf("Stage hc, Bun and the server");
    const stampGateAt = names.indexOf("Require the staged beta stamp");
    const setVersionAt = names.indexOf("Set the app's beta version");
    const buildAt = names.findIndex((name) => name.startsWith("Build "));

    expect(checkoutAt).toBe(0);
    expect(tagGateAt).toBeGreaterThan(checkoutAt);
    expect(tagGateAt).toBeLessThan(installClientAt);
    expect(installClientAt).toBeLessThan(installAppAt);
    expect(installAppAt).toBeLessThan(stageAt);
    expect(stampGateAt).toBe(stageAt + 1);
    // Editing package.json before staging would dirty the tree (dropping buildRevision())
    // and make pty-sidecar.ts install look up a non-existent vX.Y.Z-beta.N release.
    expect(setVersionAt).toBeGreaterThan(stampGateAt);
    expect(setVersionAt).toBeLessThan(buildAt);

    expect(findStep(job, (step) => step.name === "Require the beta tag's commit").env).toEqual({
      BETA_TAG: "${{ needs.pick.outputs.tag }}",
      BETA_VERSION: "${{ needs.pick.outputs.version }}",
      BETA_SHA: "${{ needs.pick.outputs.sha }}",
    });
    expect(findStep(job, (step) => step.name === "Require the staged beta stamp").env).toEqual({
      VERSION: "${{ needs.pick.outputs.version }}",
      SHA: "${{ needs.pick.outputs.sha }}",
    });
  }
});

test("the beta tag gate passes a matching beta tag on pick's commit at HEAD and refuses mismatches", async () => {
  const script = findStep(loadBeta().jobs["desktop"]!, (step) => step.name === "Require the beta tag's commit").run!;
  await withDir(async (dir) => {
    git(dir, "init", "-q");
    git(dir, "commit", "-q", "--allow-empty", "-m", "first");
    const first = git(dir, "rev-parse", "HEAD");
    git(dir, "commit", "-q", "--allow-empty", "-m", "second");
    const head = git(dir, "rev-parse", "HEAD");
    git(dir, "tag", "beta/v0.5.16-beta.1", head);
    git(dir, "tag", "beta/v0.5.16-beta.0", first);

    const ok = await runScript(script, dir, { BETA_TAG: "beta/v0.5.16-beta.1", BETA_VERSION: "0.5.16-beta.1", BETA_SHA: head });
    expect(ok.code).toBe(0);

    for (const [tag, version, sha, message] of [
      ["v0.5.16", "0.5.16", head, "is not a beta tag"],
      ["beta/v0.5.16-beta.1;true", "0.5.16-beta.1;true", head, "is not a beta tag"],
      ["beta/v0.5.16-beta.1", "0.5.16-beta.2", head, "does not match beta version"],
      ["beta/v0.5.16-beta.9", "0.5.16-beta.9", head, "is not a tag in this checkout"],
      ["beta/v0.5.16-beta.0", "0.5.16-beta.0", head, "points at"],
      ["beta/v0.5.16-beta.1", "0.5.16-beta.1", first, "points at"],
    ] as const) {
      const result = await runScript(script, dir, { BETA_TAG: tag, BETA_VERSION: version, BETA_SHA: sha });
      expect([tag, version, result.code === 0, result.output.includes(message)]).toEqual([tag, version, false, true]);
    }

    git(dir, "checkout", "-q", first);
    const elsewhere = await runScript(script, dir, { BETA_TAG: "beta/v0.5.16-beta.1", BETA_VERSION: "0.5.16-beta.1", BETA_SHA: head });
    expect(elsewhere.code).not.toBe(0);
    expect(elsewhere.output).toContain("The checkout is not");
  });
});

test("the staged beta stamp gate accepts only a clean build.json with the beta version and commit SHA", async () => {
  const script = findStep(loadBeta().jobs["desktop"]!, (step) => step.name === "Require the staged beta stamp").run!;
  const sha = "a".repeat(40);
  const otherSha = "b".repeat(40);
  const version = "0.5.16-beta.1";

  await withDir(async (dir) => {
    const missing = await runScript(script, dir, { VERSION: version, SHA: sha });
    expect(missing.code).not.toBe(0);
    expect(missing.output).toContain("left no");

    const buildPath = join(dir, "app/electron/stage/server/dist/build.json");
    mkdirSync(join(dir, "app/electron/stage/server/dist"), { recursive: true });

    writeFileSync(buildPath, `${JSON.stringify({ revision: sha, dirty: false, version })}\n`);
    expect((await runScript(script, dir, { VERSION: version, SHA: sha })).code).toBe(0);
    expect((await runScript(script, dir, { VERSION: "0.5.16", SHA: sha })).code).not.toBe(0);
    expect((await runScript(script, dir, { VERSION: version, SHA: "not-a-sha" })).code).not.toBe(0);

    for (const [label, body] of [
      ["prior stable release", JSON.stringify({ revision: sha, dirty: false, version: "0.5.15" })],
      ["dirty checkout", JSON.stringify({ revision: sha, dirty: true, version })],
      ["string dirty flag", JSON.stringify({ revision: sha, dirty: "false", version })],
      ["missing dirty flag", JSON.stringify({ revision: sha, version })],
      ["wrong revision", JSON.stringify({ revision: otherSha, dirty: false, version })],
      ["non-object JSON", "[]"],
      ["invalid JSON", "not json"],
    ] as const) {
      writeFileSync(buildPath, `${body}\n`);
      const result = await runScript(script, dir, { VERSION: version, SHA: sha });
      expect([label, result.code === 0]).toEqual([label, false]);
    }
  });
});

test("checking out the beta tag stamps the beta version cleanly for vite and server/app-revision while keeping package.json at the base release", async () => {
  await withDir(async (dir) => {
    const origin = join(dir, "origin");
    const bySha = join(dir, "by-sha");
    const byTag = join(dir, "by-tag");
    for (const folder of [origin, bySha, byTag]) mkdirSync(folder);

    git(origin, "init", "-q");
    writeFileSync(join(origin, "package.json"), `${JSON.stringify({ version: "0.5.15" })}\n`);
    git(origin, "add", "package.json");
    git(origin, "commit", "-q", "-m", "base");
    const sha = git(origin, "rev-parse", "HEAD");
    git(origin, "tag", "beta/v0.5.16-beta.1", sha);

    // Old behavior: shallow checkout by commit SHA leaves no local tags, falling back to package.json's 0.5.15.
    git(bySha, "init", "-q");
    git(bySha, "remote", "add", "origin", origin);
    git(bySha, "fetch", "--no-tags", "--prune", "--depth=1", "origin", `+${sha}:refs/remotes/origin/main`);
    git(bySha, "checkout", "--force", sha);
    const shaTags = git(bySha, "tag", "--points-at", "HEAD").split("\n");
    expect(taggedVersion(shaTags)).toBeNull();

    // Fixed behavior: shallow checkout of refs/tags/<beta-tag> exposes the beta tag on a clean base checkout.
    git(byTag, "init", "-q");
    git(byTag, "remote", "add", "origin", origin);
    git(byTag, "fetch", "--no-tags", "--prune", "--depth=1", "origin", "+refs/tags/beta/v0.5.16-beta.1:refs/tags/beta/v0.5.16-beta.1");
    git(byTag, "checkout", "--force", "refs/tags/beta/v0.5.16-beta.1");

    const revision = git(byTag, "rev-parse", "HEAD");
    const dirty = git(byTag, "status", "--porcelain", "--untracked-files=normal") !== "";
    const tags = git(byTag, "tag", "--points-at", "HEAD").split("\n");
    const pkgVersion = (JSON.parse(readFileSync(join(byTag, "package.json"), "utf8")) as { version: string }).version;
    const stamped = taggedVersion(tags) ?? pkgVersion;

    expect(revision).toBe(sha);
    expect(dirty).toBe(false);
    expect(pkgVersion).toBe("0.5.15");
    expect(stamped).toBe("0.5.16-beta.1");

    mkdirSync(join(byTag, "dist"));
    writeFileSync(join(byTag, "dist", "build.json"), `${JSON.stringify({ revision, dirty, version: stamped })}\n`);
    expect(buildVersion(byTag)).toBe("0.5.16-beta.1");
    expect(buildRevision(byTag, { OVIS_DESKTOP_APP: "1" })).toBe(sha);

    // Editing package.json before staging would mark the tree dirty and drop buildRevision() in the desktop app.
    writeFileSync(join(byTag, "package.json"), `${JSON.stringify({ version: "0.5.16-beta.1" })}\n`);
    const dirtyAfterEdit = git(byTag, "status", "--porcelain", "--untracked-files=normal") !== "";
    expect(dirtyAfterEdit).toBe(true);
    writeFileSync(join(byTag, "dist", "build.json"), `${JSON.stringify({ revision, dirty: dirtyAfterEdit, version: stamped })}\n`);
    expect(buildRevision(byTag, { OVIS_DESKTOP_APP: "1" })).toBeUndefined();
  });
});

/**
 * android-publish's upload step against a fake release folder: `gh` keeps the release's files in `release/` and logs
 * each call, `aapt2` reads the signed APK's package line. Returns the exit code, output, calls and what the release holds.
 */
async function publishNightly(dir: string, setup: { apk: string; bytes: string; release: Record<string, string>; versionCode?: string }) {
  const script = findStep(loadBeta().jobs["android-publish"]!, (step) => step.name === "Upload to the android-nightly prerelease").run!;
  const release = join(dir, "release");
  const bin = join(dir, "bin");
  const tools = join(dir, "sdk", "build-tools", "36.0.0");
  for (const folder of [release, bin, tools, join(dir, "android")]) mkdirSync(folder, { recursive: true });
  for (const [name, body] of Object.entries(setup.release)) writeFileSync(join(release, name), body);
  writeFileSync(join(bin, "gh"), [
    "#!/bin/bash",
    'echo "$*" >> "$GH_LOG"',
    'case "$1 $2" in',
    '  "release view") [[ " $* " != *" --json "* ]] || ls "$RELEASE" ;;',
    '  "release upload") for file in "${@:4}"; do [ "$file" = --clobber ] || cp "$file" "$RELEASE/"; done ;;',
    '  "release download") cp "$RELEASE/$5" . ;;',
    '  "release delete-asset") rm "$RELEASE/$4" ;;',
    '  "api "*) echo ahead ;;',
    "esac",
  ].join("\n") + "\n");
  writeFileSync(join(tools, "aapt2"), `#!/bin/bash\necho "package: name='sh.ovis.app.nightly' versionCode='5540' versionName='1.0.12-nightly.5540' platformBuildVersionName='16'"\n`);
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(tools, "aapt2"), 0o755);
  writeFileSync(join(dir, "android", setup.apk), setup.bytes);
  writeFileSync(join(dir, "android", `${setup.apk}.sha256`), `${createHash("sha256").update(setup.bytes).digest("hex")}  ${setup.apk}\n`);
  const log = join(dir, "gh.log");
  writeFileSync(log, "");
  const result = await runScript(script, dir, {
    PATH: `${bin}:${process.env.PATH}`, GH_LOG: log, RELEASE: release, ANDROID_HOME: join(dir, "sdk"), GITHUB_STEP_SUMMARY: join(dir, "summary"),
    SHA: "8a0aa6072b0000000000000000000000000000000", NIGHTLY_VERSION_CODE: setup.versionCode ?? "5540", RUN: "https://example.invalid/run",
  });
  const calls = readFileSync(log, "utf8").split("\n").filter(Boolean);
  const held = Object.fromEntries(readdirSync(release).map((name) => [name, readFileSync(join(release, name), "utf8")]));
  return { ...result, calls, held };
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const NEW_APK = "Ovis-android-nightly-20261207-8a0aa6072.apk";
const OLD_APK = "Ovis-android-nightly-20261206-1111aaaa2.apk";

test("android-publish uploads the APK, then version.json naming it, and removes the older APK and version.json", async () => {
  await withDir(async (dir) => {
    const { code, output, calls, held } = await publishNightly(dir, {
      apk: NEW_APK, bytes: "new apk",
      release: { [OLD_APK]: "old apk", [`${OLD_APK}.sha256`]: `${sha256("old apk")}  ${OLD_APK}\n`, "version.json": '{"versionCode":5530}' },
    });
    expect([code, output]).toEqual([0, expect.any(String)]);
    expect(Object.keys(held).sort()).toEqual([NEW_APK, `${NEW_APK}.sha256`, "version.json"]);
    expect(JSON.parse(held["version.json"]!)).toEqual({ versionCode: 5540, versionName: "1.0.12-nightly.5540", apk: NEW_APK, sha256: sha256("new apk") });
    const uploads = calls.filter((call) => call.startsWith("release upload"));
    expect(uploads).toEqual([`release upload android-nightly ${NEW_APK} ${NEW_APK}.sha256 --clobber`, "release upload android-nightly version.json --clobber"]);
    // the old APK goes only once version.json names the new one
    expect(calls.findIndex((call) => call.startsWith(`release delete-asset android-nightly ${OLD_APK} `)))
      .toBeGreaterThan(calls.indexOf("release upload android-nightly version.json --clobber"));
  });
});

test("android-publish names the checksum of this commit's APK already up, which it keeps", async () => {
  await withDir(async (dir) => {
    const { code, calls, held } = await publishNightly(dir, {
      apk: NEW_APK, bytes: "this run's signing",
      release: { [NEW_APK]: "an earlier run's signing", [`${NEW_APK}.sha256`]: `${sha256("an earlier run's signing")}  ${NEW_APK}\n` },
    });
    expect(code).toBe(0);
    expect(held[NEW_APK]).toBe("an earlier run's signing");
    expect(JSON.parse(held["version.json"]!).sha256).toBe(sha256("an earlier run's signing"));
    expect(calls.filter((call) => call.startsWith("release upload"))).toEqual(["release upload android-nightly version.json --clobber"]);
  });
});

test("android-publish puts nothing up for an APK whose version code is not the one picked", async () => {
  await withDir(async (dir) => {
    const { code, output, calls, held } = await publishNightly(dir, { apk: NEW_APK, bytes: "new apk", release: {}, versionCode: "5541" });
    expect(code).not.toBe(0);
    expect(output).toContain("is not the Nightly with version code 5541");
    expect(held).toEqual({});
    expect(calls).toEqual([]);
  });
});
