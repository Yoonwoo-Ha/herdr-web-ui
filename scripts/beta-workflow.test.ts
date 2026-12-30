import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildVersion } from "../apps/host/services/updates/app-revision.ts";
import { taggedVersion } from "../packages/protocol/update.ts";
import { BEFORE_MARK } from "./before-shell.ts";
import { parseWorkflow, root, runScript, scriptProblems, type Job, type Step, type Workflow } from "./shell-workflow-rules.ts";
import { evaluateValue, truthy } from "./workflow-expression.ts";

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

test("the scheduled beta runs only while the repository variable BETA_NIGHTLY is 'on', and a run by hand always does", () => {
  const condition = loadBeta().jobs["pick"]!.if;
  const runs = (event: string, vars: Record<string, string>, repositoryId = "1374928133") =>
    truthy(evaluateValue(condition, { github: { ref: "refs/heads/main", event_name: event, repository_id: repositoryId }, vars }, true));
  expect([
    runs("schedule", {}),
    runs("schedule", { BETA_NIGHTLY: "off" }),
    runs("schedule", { BETA_NIGHTLY: "on" }),
    runs("schedule", { BETA_NIGHTLY: "on" }, "1"),
    runs("workflow_dispatch", {}),
    runs("workflow_dispatch", { BETA_NIGHTLY: "on" }),
  ]).toEqual([false, false, true, false, true, true]);
});

test("the picker resolves the mobile layout of the revision being built", async () => {
  const beta = loadBeta().jobs;
  const mobile = findStep(beta["pick"]!, (step) => step.id === "mobile").run!;
  await withDir(async (dir) => {
    git(dir, "init", "-q");
    git(dir, "commit", "-q", "--allow-empty", "-m", "no native apps");
    const empty = git(dir, "rev-parse", "HEAD");
    mkdirSync(join(dir, "app/android/app"), { recursive: true });
    writeFileSync(join(dir, "app/android/app/build.gradle"), "OVIS_NIGHTLY_VERSION_CODE\n");
    git(dir, "add", "app");
    git(dir, "commit", "-qm", "legacy layout");
    const legacy = git(dir, "rev-parse", "HEAD");
    mkdirSync(join(dir, "apps"));
    git(dir, "mv", "app", "apps/mobile");
    git(dir, "commit", "-qm", "moved layout");
    const moved = git(dir, "rev-parse", "HEAD");
    const output = join(dir, "outputs");
    const resolve = async (script: string, sha: string, expected: string | null) => {
      writeFileSync(output, "");
      const result = await runScript(script, dir, { GITHUB_OUTPUT: output, SHA: sha });
      if (expected === null) {
        expect(result.code).not.toBe(0);
        expect(result.output).toContain("::error::");
        expect(readFileSync(output, "utf8")).toBe("");
      } else {
        expect(result.code).toBe(0);
        expect(readFileSync(output, "utf8").trim()).toBe(`root=${expected}`);
      }
    };
    // The picker has main checked out, not the commit it selected.
    for (const [sha, path] of [[legacy, "app"], [moved, "apps/mobile"], [empty, null]] as const) await resolve(mobile, sha, path);
  });
});

test("a beta is named after the next patch, or after the release that .github/next-release names while that is not out", async () => {
  const pick = findStep(loadBeta().jobs["pick"]!, (step) => step.name === "Pick the beta version").run!;
  const named = (next: string | null, tags: readonly string[]): Promise<string | undefined> => {
    let name: string | undefined;
    return withDir(async (dir) => {
      const origin = join(dir, "origin"), bin = join(dir, "bin"), output = join(dir, "output");
      for (const folder of [join(origin, ".github"), bin]) mkdirSync(folder, { recursive: true });
      git(origin, "init", "-q", "-b", "main");
      git(origin, "commit", "-q", "--allow-empty", "-m", "earlier");
      for (const tag of tags) git(origin, "tag", tag);
      writeFileSync(join(origin, "package.json"), `${JSON.stringify({ version: "0.5.19" })}\n`);
      if (next !== null) writeFileSync(join(origin, ".github", "next-release"), `${next}\n`);
      git(origin, "add", "-A");
      git(origin, "commit", "-q", "-m", "main");
      const sha = git(origin, "rev-parse", "HEAD"), checkout = join(dir, "checkout");
      git(dir, "clone", "-q", origin, checkout);
      writeFileSync(join(bin, "gh"), `#!/bin/sh\necho ${sha}\n`, { mode: 0o755 });
      writeFileSync(output, "");
      const run = Bun.spawnSync(["bash", "-eo", "pipefail", "-c", pick], { cwd: checkout, env: { ...process.env, PATH: `${bin}:${process.env["PATH"]}`, GITHUB_OUTPUT: output, GH_REPO: "o/r", BY_HAND: "true" } });
      expect([run.exitCode, run.stderr.toString()]).toEqual([0, ""]);
      name = /^tag=(.*)$/m.exec(readFileSync(output, "utf8"))?.[1];
    }).then(() => name);
  };
  const out = ["v0.5.19"];
  expect(await named(null, out)).toBe("beta/v0.5.20-beta.1");
  expect(await named("0.6.0", out)).toBe("beta/v0.6.0-beta.1");
  expect(await named("0.6.0", [...out, "beta/v0.6.0-beta.1", "beta/v0.6.0-beta.10"])).toBe("beta/v0.6.0-beta.11");
  // it is out, older than the last release, or no version
  expect(await named("0.6.0", [...out, "v0.6.0"])).toBe("beta/v0.5.20-beta.1");
  expect(await named("0.5.3", out)).toBe("beta/v0.5.20-beta.1");
  expect(await named("0.6", out)).toBe("beta/v0.5.20-beta.1");
  expect(await named("0.06.0", out)).toBe("beta/v0.5.20-beta.1");
  // the updater takes the newest beta: one that went below the last would reach nobody
  for (const taken of [null, "0.5.30"]) expect(await named(taken, [...out, "beta/v0.6.0-beta.1"])).toBe("beta/v0.6.0-beta.2");
  expect(await named(null, [...out, "beta/v0.6.0-beta.1", "v0.6.0"])).toBe("beta/v0.5.20-beta.1");
});

test("the Nightly carries the shell of 0.5.19, checked as for a release, and is not built without it", async () => {
  const jobs = loadBeta().jobs, android = jobs["android"]!;
  const { needs: _needs, if: _if, ...released } = parseWorkflow(join(root, ".github/workflows/release.yml")).jobs["before-shell"]!;
  const { needs, if: when, ...before } = jobs["before-shell"]!;
  expect(before).toEqual(released);
  expect([needs, when]).toEqual(["pick", android.if]);
  expect(android.needs).toEqual(["pick", "before-shell"] as unknown as string);
  const at = (name: string): number => android.steps!.findIndex((step) => step.name === name);
  const fetched = android.steps!.findIndex((step) => step.with?.["name"] === "before-shell"), built = at("Build the pages and the shell the app carries");
  const required = at("Require the shell of the release for PCs that still run it");
  expect(fetched).toBeGreaterThan(-1);
  expect(built).toBeGreaterThan(fetched);
  expect(required).toBeGreaterThan(built);
  expect(at("Build the nightly APK")).toBeGreaterThan(required);
  expect(android.steps![built]!.env).toEqual({ OVIS_BEFORE_SHELL: "${{ runner.temp }}/before-shell/dist-shell.tar.gz" });
  await withDir(async (dir) => {
    const shell = join(dir, "bundled-shell/shell"), check = async (): Promise<boolean> => (await runScript(android.steps![required]!.run!, dir, {})).code === 0;
    mkdirSync(shell, { recursive: true });
    writeFileSync(join(shell, "index.html"), "<head></head>");
    expect(await check()).toBe(false);
    writeFileSync(join(shell, "before.html"), "0.5.19");
    expect(await check()).toBe(false);
    writeFileSync(join(shell, "index.html"), BEFORE_MARK);
    expect(await check()).toBe(true);
  });
});

test("every script of the workflow is one the rules can read", () => {
  expect(scriptProblems(loadBeta())).toEqual([]);
});

test("checking out the beta tag stamps the beta version cleanly for vite and apps/host/app-revision while keeping package.json at the base release", async () => {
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
