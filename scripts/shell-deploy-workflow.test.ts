import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BEFORE } from "./before-shell.ts";
import {
  actionProblems, backgroundProblems, cacheProblems, DEPLOY_ACTIONS, type Job, parseWorkflow, root, runScript,
  scriptProblems, secretProblems, type Step, stepList, unpackOutcomes, type Workflow,
} from "./shell-workflow-rules.ts";

const loadWorkflow = (): Workflow => parseWorkflow(process.env.SHELL_DEPLOY_WORKFLOW ?? join(root, ".github/workflows/release.yml"));
const build = (): Job => loadWorkflow().jobs["shell-build"]!;
const before = (): Job => loadWorkflow().jobs["before-shell"]!;
const deploy = (): Job => loadWorkflow().jobs["shell-deploy"]!;
const attach = (): Job => loadWorkflow().jobs["shell-attach"]!;
const find = (job: Job, predicate: (step: Step) => boolean): Step => job.steps!.find(predicate)!;
const deployIndex = (): number => deploy().steps!.findIndex((step) => step.run?.includes("pages deploy dist-shell") === true);
const redeployIndex = (): number => deploy().steps!.findIndex((step) => step.name === "Deploy the previous release's shell to Cloudflare Pages");
const SHA256_OUTPUT = "${{ needs.shell-build.outputs.sha256 }}";

const withDir = async (body: (dir: string) => Promise<void>): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), "shell-deploy-"));
  try { await body(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};

test("the shell builds after publish and deploys after the build, from main of this repository only (its id, which a transfer keeps), never on a tag push", () => {
  const guard = "github.repository_id == '1374928133' && github.ref == 'refs/heads/main'";
  expect(build().needs).toEqual(["publish", "before-shell"] as unknown as string);
  expect([before().needs, before().if]).toEqual(["publish", guard]);
  expect(build().if).toBe(guard);
  expect(deploy().needs).toBe("shell-build");
  expect(deploy().if).toBe(guard);
  expect("push" in loadWorkflow().on).toBe(false);
});

test("the shell of 0.5.19 is the archive the build expects, and is checked where nothing of this repository runs", () => {
  const job = before(), [check, upload] = job.steps!;
  expect(check!.env).toMatchObject({ BEFORE_TAG: BEFORE.tag, BEFORE_SHA256: BEFORE.sha256 });
  expect(check!.run).toContain("gh attestation verify");
  expect([job.steps!.length, upload!.uses?.split("@")[0]]).toEqual([2, "actions/upload-artifact"]);
  expect(job.permissions).toEqual({ contents: "read", attestations: "read" });
  expect(find(build(), (step) => step.name === "Build the shell").env).toEqual({ OVIS_BEFORE_SHELL: "${{ runner.temp }}/before-shell/dist-shell.tar.gz" });
});

test("no script interpolates an expression or writes $GITHUB_ENV or $GITHUB_PATH, in any job", () => {
  expect(scriptProblems(loadWorkflow())).toEqual([]);
});

test("every job that installs packages restores no dependency cache or only reads it, and the build restores none", () => {
  expect(cacheProblems(loadWorkflow())).toEqual([]);
  expect(find(build(), (step) => step.uses === "./.github/actions/setup-ci").with).toEqual({ cache: "none" });
});

test("the build holds no secret and no environment, and builds the release tag's checkout after the tag gate", () => {
  const job = build();
  expect(job.environment).toBeUndefined();
  expect(job.permissions).toEqual({ contents: "read" });
  expect(JSON.stringify(job)).not.toContain("secrets.");
  const checkout = find(job, (step) => step.uses?.startsWith("actions/checkout@") === true);
  expect(checkout.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
  expect(checkout.with).toEqual({ ref: "refs/tags/v${{ inputs.version }}", "persist-credentials": false } as unknown as Record<string, string>);
  const names = stepList(job);
  const gate = names.indexOf("Require the release tag's commit");
  expect(gate).toBeGreaterThan(0);
  expect(gate).toBeLessThan(names.indexOf("bun install --frozen-lockfile"));
  expect(names.indexOf("Require the built shell")).toBe(names.indexOf("Build the shell") + 1);
  expect(names.slice(-2)).toEqual(["Pack the shell", "actions/upload-artifact"]);
  expect(job.outputs).toEqual({ sha256: "${{ steps.pack.outputs.sha256 }}" });
  expect(find(job, (step) => step.name === "Pack the shell").id).toBe("pack");
  expect(find(job, (step) => step.uses?.startsWith("actions/upload-artifact@") === true).with?.["if-no-files-found"]).toBe("error");
});

test("the deploy job runs exactly its pinned steps: no checkout, no local action, only allowed pinned actions", () => {
  expect(actionProblems("shell-deploy", deploy(), DEPLOY_ACTIONS)).toEqual([]);
  expect(stepList(deploy())).toEqual([
    "oven-sh/setup-bun",
    "actions/download-artifact",
    "Check and unpack the shell",
    "Install the pinned wrangler",
    "Check the Cloudflare secrets",
    "Deploy the shell to Cloudflare Pages",
    "Verify app.ovis.sh serves this revision",
    "Fetch the previous release's shell",
    "Check and unpack the previous release's shell",
    "Read the previous release's revision",
    "Deploy the previous release's shell to Cloudflare Pages",
    "Verify app.ovis.sh serves the previous release",
    "Say the hosted shell is rolled back",
  ]);
  const setupCi = Bun.YAML.parse(readFileSync(join(root, ".github/actions/setup-ci/action.yml"), "utf8")) as { inputs: Record<string, { default: string }> };
  expect(deploy().steps![0]!.with).toEqual({ "bun-version": setupCi.inputs["bun-version"]!.default, "no-cache": true } as unknown as Record<string, string>);
  expect(deploy().steps![1]!.with?.name).toBe(find(build(), (step) => step.uses?.startsWith("actions/upload-artifact@") === true).with?.name);
  expect(find(deploy(), (step) => step.name === "Check and unpack the shell").env).toEqual({ EXPECTED_SHA256: SHA256_OUTPUT });
});

test("it waits in production on a GitHub-hosted runner, reading only", () => {
  const environment = deploy().environment;
  expect(typeof environment === "string" ? environment : environment?.name).toBe("production");
  expect(deploy()["runs-on"]).toBe("ubuntu-24.04");
  expect(deploy().permissions).toEqual({ contents: "read", attestations: "read" });
  expect(deploy()["timeout-minutes"]).toBeGreaterThan(0);
});

test("only the two steps that run the pinned wrangler receive the Cloudflare secrets: the deploy and the rollback's redeploy", () => {
  expect(deployIndex()).toBeGreaterThanOrEqual(0);
  expect(redeployIndex()).toBeGreaterThan(deployIndex());
  expect(secretProblems(loadWorkflow(), "shell-deploy", [deployIndex(), redeployIndex()])).toEqual([]);
  const secrets = { CLOUDFLARE_API_TOKEN: "${{ secrets.CLOUDFLARE_API_TOKEN }}", CLOUDFLARE_ACCOUNT_ID: "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}" };
  expect(deploy().steps![deployIndex()]!.env).toEqual(secrets);
  expect(deploy().steps![redeployIndex()]!.env).toEqual(secrets);
  // one step fewer would be a different invariant: the rules still refuse a third holder
  expect(secretProblems(loadWorkflow(), "shell-deploy", [deployIndex()])).toEqual([`shell-deploy.steps[${redeployIndex()}] (Deploy the previous release's shell to Cloudflare Pages)`]);
});

test("no job that holds a token starts a background process", () => {
  for (const name of ["shell-deploy", "shell-attach"]) expect(backgroundProblems(name, loadWorkflow().jobs[name]!)).toEqual([]);
});

test("the deploy runs the wrangler the committed lockfile pins, installed from this commit with --frozen-lockfile", () => {
  const step = deploy().steps![deployIndex()]!;
  expect(step.run).toBe("deploy-tools/node_modules/.bin/wrangler pages deploy dist-shell --project-name ovis-app --branch main --no-bundle");
  expect(step["working-directory"]).toBe("${{ runner.temp }}");
  const install = find(deploy(), (candidate) => candidate.name === "Install the pinned wrangler").run!;
  expect(install).toContain('"https://raw.githubusercontent.com/$GITHUB_REPOSITORY/$GITHUB_SHA/.github/deploy-tools/$file"');
  expect(install).toContain("for file in package.json bun.lock; do");
  expect(install).toContain("bun install --frozen-lockfile --ignore-scripts");
  const manifest = JSON.parse(readFileSync(join(root, ".github/deploy-tools/package.json"), "utf8")) as { dependencies: Record<string, string> };
  expect(manifest.dependencies).toEqual({ wrangler: "4.156.0" });
  expect(readFileSync(join(root, ".github/deploy-tools/bun.lock"), "utf8")).toMatch(/"wrangler": \["wrangler@4\.156\.0", "", \{.*\}, "sha512-[A-Za-z0-9+/=]+"\]/);
});

test("the deploy is skipped with a notice without the secrets, and verification follows it", () => {
  const steps = deploy().steps!;
  const guard = steps.findIndex((step) => step.env?.HAS_CLOUDFLARE_API_TOKEN !== undefined);
  const verify = steps.findIndex((step) => step.env?.SHELL_BUILD_URL !== undefined);
  expect(guard).toBeLessThan(deployIndex());
  expect(verify).toBeGreaterThan(deployIndex());
  const guardStep = steps[guard]!;
  expect(guardStep.env?.HAS_CLOUDFLARE_API_TOKEN).toBe("${{ secrets.CLOUDFLARE_API_TOKEN != '' }}");
  expect(guardStep.env?.HAS_CLOUDFLARE_ACCOUNT_ID).toBe("${{ secrets.CLOUDFLARE_ACCOUNT_ID != '' }}");
  expect(guardStep.run).toContain("::notice");
  expect(guardStep.run).toContain("ready=false");
  const ready = `steps.${guardStep.id}.outputs.ready == 'true'`;
  expect(steps[deployIndex()]!.if).toBe(ready);
  expect(steps[verify]!.if).toBe(ready);
  expect(steps[verify]!.env).toEqual({ SHELL_BUILD_URL: "https://app.ovis.sh/build.json", EXPECTED_REVISION: "${{ github.sha }}" });
});

test("only the attach job may write; it checks nothing out, holds no secret and attaches only after a deploy that did not fail", () => {
  const job = attach();
  expect(job.needs).toEqual(["shell-build", "shell-deploy"]);
  expect(job.if).toBeUndefined();
  expect(job.permissions).toEqual({ contents: "write", "id-token": "write", attestations: "write" });
  expect(job.environment).toBeUndefined();
  expect(JSON.stringify(job)).not.toContain("secrets.");
  expect(actionProblems("shell-attach", job, [DEPLOY_ACTIONS[1]!, "actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8"])).toEqual([]);
  expect(stepList(job)).toEqual(["actions/download-artifact", "Attest the probed shell", "Attach the shell tarball and its SHA-256 to the release"]);
  const step = job.steps![2]!;
  expect(step.if).toBeUndefined();
  expect(step.env?.EXPECTED_SHA256).toBe(SHA256_OUTPUT);
  expect(step.run).toContain('echo "$EXPECTED_SHA256  dist-shell.tar.gz" | sha256sum --check --strict');
  expect(step.run).toContain('release_upload "$RELEASE_TAG" "" dist-shell.tar.gz dist-shell.tar.gz.sha256');
  for (const [name, candidate] of Object.entries(loadWorkflow().jobs)) {
    if (name.startsWith("shell-") && name !== "shell-attach") expect(candidate.permissions).toEqual(name === "shell-deploy" ? { contents: "read", attestations: "read" } : { contents: "read" });
  }
});

async function withRepo(body: (dir: string, first: string, second: string) => Promise<void>): Promise<void> {
  await withDir(async (dir) => {
    const git = (...args: string[]): string => {
      const result = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd: dir, env: { PATH: process.env.PATH!, HOME: dir } });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "first");
    const first = git("rev-parse", "HEAD");
    git("commit", "-q", "--allow-empty", "-m", "second");
    git("tag", "-a", "v1.2.3", "-m", "v1.2.3");
    git("tag", "v1.0.0", first);
    await body(dir, first, git("rev-parse", "HEAD"));
  });
}

const gate = (dir: string, tag: string, sha: string) =>
  runScript(find(build(), (step) => step.name === "Require the release tag's commit").run!, dir, { RELEASE_TAG: tag, RELEASE_SHA: sha });

test("the tag gate passes a release tag on the published commit at HEAD", async () => {
  await withRepo(async (dir, _first, head) => expect((await gate(dir, "v1.2.3", head)).code).toBe(0));
});

test("the tag gate refuses a malformed version, a missing tag, a tag on another commit and another checkout", async () => {
  await withRepo(async (dir, first, head) => {
    for (const [tag, sha, message] of [
      ["v1.2", head, "is not a release tag"],
      ["v1.2.3;true", head, "is not a release tag"],
      ["v9.9.9", head, "is not a tag in this checkout"],
      ["v1.0.0", head, "points at"],
      ["v1.2.3", first, "points at"],
    ] as const) {
      const result = await gate(dir, tag, sha);
      expect([tag, result.code === 0, result.output.includes(message)]).toEqual([tag, false, true]);
    }
    Bun.spawnSync(["git", "checkout", "-q", first], { cwd: dir });
    const elsewhere = await gate(dir, "v1.2.3", head);
    expect(elsewhere.code).not.toBe(0);
    expect(elsewhere.output).toContain("The checkout is not");
  });
});

function pack(dir: string, files: Record<string, string>): string {
  mkdirSync(join(dir, "src"));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, "src", name), body);
  mkdirSync(join(dir, "shell"));
  Bun.spawnSync(["tar", "-czf", join(dir, "shell/dist-shell.tar.gz"), "-C", join(dir, "src"), "."]);
  return new Bun.CryptoHasher("sha256").update(readFileSync(join(dir, "shell/dist-shell.tar.gz"))).digest("hex");
}

const unpack = (dir: string, expected: string) => runScript(find(deploy(), (step) => step.name === "Check and unpack the shell").run!, dir, { EXPECTED_SHA256: expected });

test("the deploy unpacks only the tarball whose SHA-256 the build passed, and only a complete shell", async () => {
  await withDir(async (dir) => {
    const digest = pack(dir, { "index.html": "<!doctype html>", "build.json": "{}\n" });
    expect((await unpack(dir, "")).code).not.toBe(0);
    expect((await unpack(dir, "0".repeat(64))).code).not.toBe(0);
    const ok = await unpack(dir, digest);
    expect(ok.code).toBe(0);
    expect(readFileSync(join(dir, "dist-shell/build.json"), "utf8")).toBe("{}\n");
  });
  await withDir(async (dir) => {
    const result = await unpack(dir, pack(dir, { "index.html": "<!doctype html>" }));
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("no build.json");
  });
});

test("the deploy refuses links, special files, paths outside the tarball and Pages server code before unpacking", async () => {
  const outcomes = await unpackOutcomes(find(deploy(), (step) => step.name === "Check and unpack the shell").run!);
  expect(outcomes["a clean shell"]!.code).toBe(0);
  const refused = Object.entries(outcomes).filter(([name]) => name !== "a clean shell")
    .map(([name, { code, output }]) => [name, code !== 0 && /::error::the tarball holds a (link or a special file|path outside it or Pages server code)/.test(output)]);
  expect(refused).toEqual(refused.map(([name]) => [name, true]));
  expect(refused.length).toBe(12);
}, 30_000);

async function runVerifyStep(statuses: number[], body: string): Promise<{ code: number; output: string; requests: number }> {
  const step = find(deploy(), (candidate) => candidate.env?.SHELL_BUILD_URL !== undefined);
  let requests = 0;
  const server = Bun.serve({
    port: 0,
    fetch: () => {
      const status = statuses[Math.min(requests++, statuses.length - 1)]!;
      return status === 302 ? new Response(null, { status, headers: { location: "/moved" } }) : new Response(body, { status });
    },
  });
  try {
    let result = { code: -1, output: "" };
    await withDir(async (dir) => {
      result = await runScript(step.run!.replace("sleep 5", "sleep 0"), dir, { SHELL_BUILD_URL: `http://127.0.0.1:${server.port}/build.json`, EXPECTED_REVISION: REVISION });
    });
    return { ...result, requests };
  } finally {
    await server.stop(true);
  }
}

const REVISION = "a".repeat(40);
const revisionBody = (revision: string): string => `${JSON.stringify({ revision })}\n`;

test("verification passes on a 200 that names the tag's revision", async () => {
  expect((await runVerifyStep([200], revisionBody(REVISION))).code).toBe(0);
}, 30_000);

test("verification retries a 503 and a 302 until a 2xx", async () => {
  const result = await runVerifyStep([503, 302, 201], revisionBody(REVISION));
  expect(result.code).toBe(0);
  expect(result.requests).toBe(3);
}, 30_000);

test("verification fails on a 302 after bounded retries and says the code", async () => {
  const result = await runVerifyStep([302], revisionBody(REVISION));
  expect(result.code).not.toBe(0);
  expect(result.requests).toBe(12);
  expect(result.output).toContain("HTTP 302");
}, 30_000);

test("verification fails on a 200 that serves another revision", async () => {
  const result = await runVerifyStep([200], revisionBody("b".repeat(40)));
  expect(result.code).not.toBe(0);
  expect(result.requests).toBe(12);
  expect(result.output).toContain("did not serve revision");
}, 30_000);

test("verification fails when only a nested revision matches the tag's", async () => {
  const result = await runVerifyStep([200], JSON.stringify({ revision: "b".repeat(40), metadata: { revision: REVISION } }));
  expect(result.code).not.toBe(0);
  expect(result.requests).toBe(12);
}, 30_000);

test("verification fails on a body that is not JSON, even if it contains the revision", async () => {
  const result = await runVerifyStep([200], `<html>revision ${REVISION}</html>`);
  expect(result.code).not.toBe(0);
  expect(result.requests).toBe(12);
}, 30_000);

test("verification fails when the top-level revision is not a string", async () => {
  const result = await runVerifyStep([200], JSON.stringify({ revision: [REVISION] }));
  expect(result.code).not.toBe(0);
}, 30_000);

const ROLLBACK = ["Fetch the previous release's shell", "Check and unpack the previous release's shell", "Read the previous release's revision", "Deploy the previous release's shell to Cloudflare Pages", "Verify app.ovis.sh serves the previous release", "Say the hosted shell is rolled back"];
const step = (name: string): Step => find(deploy(), (candidate) => candidate.name === name);

test("the rollback runs only after the probe failed following a deploy, each step only after the step before it succeeded", () => {
  const failed = "failure() && steps.cloudflare.outputs.ready == 'true' && steps.verify.outcome == 'failure'";
  expect(step("Verify app.ovis.sh serves this revision").id).toBe("verify");
  expect(ROLLBACK.map((name) => step(name).id)).toEqual(["previous", "previous-unpack", "previous-revision", "previous-deploy", "previous-verify", undefined]);
  expect(ROLLBACK.map((name) => step(name).if)).toEqual([
    failed,
    `${failed} && steps.previous.outcome == 'success'`,
    `${failed} && steps.previous-unpack.outcome == 'success'`,
    `${failed} && steps.previous-revision.outcome == 'success'`,
    `${failed} && steps.previous-deploy.outcome == 'success'`,
    `${failed} && steps.previous-verify.outcome == 'success'`,
  ]);
});

test("the rollback is bound to this release: it looks only below its tag, and only the preview may take any release", () => {
  expect(step("Fetch the previous release's shell").env).toEqual({
    GH_TOKEN: "${{ github.token }}", RELEASE_TAG: "v${{ inputs.version }}", ANY_RELEASE: "false",
    RELEASES_API: "https://api.github.com/repos/${{ github.repository }}/releases", DOWNLOADS: "https://github.com/${{ github.repository }}/releases/download/",
  });
});

test("the rollback puts back only a release's attested artifact, by the deploy's own checks, wrangler and probe, never main or a new build", () => {
  const unpacked = step("Check and unpack the previous release's shell");
  expect(unpacked.run).toBe(step("Check and unpack the shell").run);
  expect(unpacked["working-directory"]).toBe("${{ runner.temp }}/previous");
  expect(unpacked.env).toEqual({ EXPECTED_SHA256: "${{ steps.previous.outputs.sha256 }}" });
  expect(step("Check and unpack the shell")["working-directory"]).toBe("${{ runner.temp }}");
  expect(step("Read the previous release's revision").env).toEqual({ ATTESTED_REVISION: "${{ steps.previous.outputs.revision }}" });
  const redeploy = step("Deploy the previous release's shell to Cloudflare Pages");
  expect(redeploy.run).toBe(`../${deploy().steps![deployIndex()]!.run}`);
  expect(redeploy["working-directory"]).toBe("${{ runner.temp }}/previous");
  const probe = step("Verify app.ovis.sh serves the previous release");
  expect(probe.run).toBe(step("Verify app.ovis.sh serves this revision").run);
  expect(probe.env).toEqual({ SHELL_BUILD_URL: "https://app.ovis.sh/build.json", EXPECTED_REVISION: "${{ steps.previous-revision.outputs.revision }}" });
  for (const name of ROLLBACK) expect(step(name).run ?? "").not.toMatch(/\b(git|bun (run|install|build)|actions\/checkout)\b/);
  expect(step("Fetch the previous release's shell").run).toContain(`gh attestation verify "$RUNNER_TEMP/previous/shell/dist-shell.tar.gz" --repo "$GITHUB_REPOSITORY" --cert-identity "https://github.com/$GITHUB_REPOSITORY/.github/workflows/release.yml@refs/heads/main" --source-ref refs/heads/main --deny-self-hosted-runners --format json`);
});

test("the shell is attested only after its production probe passed, and only the attach job may sign", () => {
  expect(deploy().outputs).toEqual({ probed: "${{ steps.verify.outcome == 'success' }}" });
  const attest = find(attach(), (candidate) => candidate.name === "Attest the probed shell");
  expect(attest.if).toBe("needs.shell-deploy.outputs.probed == 'true'");
  expect(attest.uses).toBe("actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8");
  expect(attest.with).toEqual({ "subject-path": "${{ runner.temp }}/shell/dist-shell.tar.gz" });
  for (const [name, job] of Object.entries(loadWorkflow().jobs)) {
    if (name.startsWith("shell-") && name !== "shell-attach") expect(Object.entries(job.permissions ?? {}).filter(([, level]) => level === "write")).toEqual([]);
  }
});

/**
 * Runs `script` (a fetch step) with a curl that serves `releases` as page 1 of the API (an empty page 2) and each asset's
 * body for its URL, and a gh whose `attestation verify` names `attested` as the commit (or fails when it is null).
 */
const fetchPrevious = async (script: string, dir: string, releases: unknown, assets: Record<string, string>, env: Record<string, string>, attested: string | null = "c".repeat(40), subject = "dist-shell.tar.gz") => {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(dir, "page1.json"), JSON.stringify(releases));
  for (const [url, body] of Object.entries(assets)) writeFileSync(join(dir, url.replace(/[/:]/g, "_")), body);
  writeFileSync(join(bin, "curl"), `#!/bin/bash\nout=''; for ((i = 1; i <= $#; i++)); do [ "\${!i}" = -o ] && { j=$((i + 1)); out=\${!j}; }; done; url=\${!#}\npage=''; for a in "$@"; do case $a in page=*) page=\${a#page=} ;; esac; done\ncase $url in *"/releases") if [ "$page" = 1 ]; then cp "${dir}/page1.json" "$out"; else [ -n "\${LIST_FAILS:-}" ] && exit 22; echo '[]' > "$out"; fi ;; *) f="${dir}/$(printf %s "$url" | tr '/:' '__')"; [ -f "$f" ] || exit 22; cp "$f" "$out" ;; esac\n`);
  writeFileSync(join(bin, "gh"), [
    "#!/bin/bash",
    `if [ "$1 $2" = "attestation verify" ]; then ${attested === null ? "echo 'no attestation' >&2; exit 1" : `echo '[{"verificationResult":{"statement":{"subject":[{"name":"${subject}","digest":{"sha256":"'"$(sha256sum "$3" | cut -d ' ' -f 1)"'"}}],"predicate":{"buildDefinition":{"resolvedDependencies":[{"digest":{"gitCommit":"${attested}"}}]}}}}}]'; exit 0`}; fi`,
    `if [ "$1" = api ]; then case $2 in */commits/*) echo "\${TAGGED:-${"c".repeat(40)}}" ;; *) exit 9 ;; esac; exit 0; fi`,
    "exit 9",
    "",
  ].join("\n"));
  Bun.spawnSync(["chmod", "755", join(bin, "curl"), join(bin, "gh")]);
  writeFileSync(join(dir, "output"), "");
  const result = await runScript(script, dir, {
    PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`, GITHUB_OUTPUT: join(dir, "output"), GITHUB_REPOSITORY: "ovis-sh/ovis",
    RELEASES_API: "https://api.github.com/repos/ovis-sh/ovis/releases", DOWNLOADS: "https://github.com/ovis-sh/ovis/releases/download/", ...env,
  });
  return { ...result, outputs: readFileSync(join(dir, "output"), "utf8") };
};
const release = (tag: string, extra: Record<string, unknown> = {}, names = ["dist-shell.tar.gz", "dist-shell.tar.gz.sha256"]) =>
  ({ tag_name: tag, draft: false, prerelease: false, assets: names.map((name) => ({ name, browser_download_url: `https://github.com/ovis-sh/ovis/releases/download/${tag}/${name}` })), ...extra });
const TARBALL_SHA = new Bun.CryptoHasher("sha256").update("tarball").digest("hex");
const SUM = `${TARBALL_SHA}  dist-shell.tar.gz\n`;
const assetsOf = (tag: string) => ({ [`https://github.com/ovis-sh/ovis/releases/download/${tag}/dist-shell.tar.gz`]: "tarball", [`https://github.com/ovis-sh/ovis/releases/download/${tag}/dist-shell.tar.gz.sha256`]: SUM });
const fetchStep = () => step("Fetch the previous release's shell").run!;
const BOUND = { RELEASE_TAG: "v1.4.0", ANY_RELEASE: "false" };

test("the rollback takes the newest published release older than this one that carries both shell assets, and the commit its attestation names", async () => {
  await withDir(async (dir) => {
    const releases = [release("v1.4.0"), release("v1.3.2", { prerelease: true }), release("v1.3.1", { draft: true }), release("v1.3.0", {}, ["dist-shell.tar.gz"]), release("v1.2.9"), release("v1.2.10"), release("beta/v1.3.5")];
    const result = await fetchPrevious(fetchStep(), dir, releases, { ...assetsOf("v1.2.10"), ...assetsOf("v1.2.9") }, BOUND);
    expect(result.code).toBe(0);
    expect(result.outputs).toBe(`tag=v1.2.10\nsha256=${TARBALL_SHA}\nrevision=${"c".repeat(40)}\n`);
    expect(readFileSync(join(dir, "previous/shell/dist-shell.tar.gz"), "utf8")).toBe("tarball");
  });
});

test("the rollback fails closed: no attestation, one of another file or another commit than the tag's, a foreign or misnamed asset, a failed listing, no earlier release, or no release bound", async () => {
  const fails = async (releases: unknown, assets: Record<string, string>, env: Record<string, string>, said: string, attested: string | null = "c".repeat(40), subject = "dist-shell.tar.gz") => {
    await withDir(async (dir) => {
      const result = await fetchPrevious(fetchStep(), dir, releases, assets, env, attested, subject);
      expect(result.code).not.toBe(0);
      expect(result.output).toContain(said);
      expect(result.outputs).toBe("");
    });
  };
  await fails([release("v1.4.0"), release("v1.2.0")], assetsOf("v1.2.0"), BOUND, "carries no build attestation from this repository's release.yml", null);
  const foreign = { ...release("v1.2.0"), assets: [{ name: "dist-shell.tar.gz", browser_download_url: "https://example.com/dist-shell.tar.gz" }, { name: "dist-shell.tar.gz.sha256", browser_download_url: "https://example.com/x.sha256" }] };
  await fails([foreign], {}, BOUND, "is not v1.2.0's dist-shell.tar.gz of this repository");
  const misnamed = { ...release("v1.2.0"), assets: [{ name: "dist-shell.tar.gz", browser_download_url: "https://github.com/ovis-sh/ovis/releases/download/v1.2.0/other.tar.gz" }, { name: "dist-shell.tar.gz.sha256", browser_download_url: "https://github.com/ovis-sh/ovis/releases/download/v1.2.0/dist-shell.tar.gz.sha256" }] };
  await fails([misnamed], {}, BOUND, "is not v1.2.0's dist-shell.tar.gz of this repository");
  await fails([release("v1.2.0")], assetsOf("v1.2.0"), { ...BOUND, LIST_FAILS: "1" }, "the releases could not be listed (page 2)");
  await fails([release("v1.4.0"), release("v1.5.0")], {}, BOUND, "nothing to roll back to");
  await fails([release("v1.2.0")], assetsOf("v1.2.0"), { RELEASE_TAG: "", ANY_RELEASE: "false" }, "is not a release tag (vX.Y.Z)");
  await fails([release("v1.4.0"), release("v1.2.0")], assetsOf("v1.2.0"), BOUND, "has no build attestation of these bytes as dist-shell.tar.gz", "c".repeat(40), "ovis-dist.tar.gz");
  await fails([release("v1.2.0")], { ...assetsOf("v1.2.0"), "https://github.com/ovis-sh/ovis/releases/download/v1.2.0/dist-shell.tar.gz.sha256": `${"b".repeat(64)}  dist-shell.tar.gz\n` }, BOUND, "does not match its dist-shell.tar.gz.sha256");
  await fails([release("v1.4.0"), release("v1.2.0")], assetsOf("v1.2.0"), { ...BOUND, TAGGED: "e".repeat(40) }, `v1.2.0 names ${"e".repeat(40)}, its shell's attestation ${"c".repeat(40)}: no rollback`);
  await fails([release("v1.2.0")], assetsOf("v1.2.0"), { RELEASE_TAG: "1.4", ANY_RELEASE: "false" }, "is not a release tag (vX.Y.Z)");
});

test("the rollback deploys only an archive whose build.json names the attested commit", async () => {
  const read = step("Read the previous release's revision").run!;
  for (const [named, code] of [["c".repeat(40), 0], ["d".repeat(40), 1]] as const) {
    await withDir(async (dir) => {
      mkdirSync(join(dir, "dist-shell"));
      writeFileSync(join(dir, "dist-shell/build.json"), JSON.stringify({ revision: named }));
      writeFileSync(join(dir, "output"), "");
      const result = await runScript(read, dir, { ATTESTED_REVISION: "c".repeat(40), GITHUB_OUTPUT: join(dir, "output") });
      expect(result.code).toBe(code);
      expect(readFileSync(join(dir, "output"), "utf8")).toBe(code === 0 ? `revision=${"c".repeat(40)}\n` : "");
    });
  }
});
