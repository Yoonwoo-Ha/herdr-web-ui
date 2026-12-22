import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { architectures, assetFile, crateTree, expectedArchitectures, install, OVIS_LAUNCHER, TREE_RELEASE, type Manifest } from "./pty-sidecar.ts";

import { parseWorkflow, runScript } from "./shell-workflow-rules.ts";
import { importClosure, read } from "./source-scan.ts";
import { tagTree } from "./tag-tree.ts";
import { generateKeyPair, PTY_ASSETS, SERVER_PLATFORMS, releaseFile, DIST_ARCHIVE, signManifest, writeManifest, RELEASE_PUBLIC_KEY } from "./server-manifest.ts";
import { testGitEnv } from "./test-git.ts";
import { outsidePaths } from "./workflow-paths.test-helpers.ts";

const version = (JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { version: string }).version;
const HOST = "#!/bin/sh\nprintf 'pty-sidecar: usage: fixture\\n' >&2\nexit 2\n";
const LAUNCHER = "#!/bin/sh\nprintf 'Usage: ovis-launcher PLAN-COMMAND\\n' >&2\nexit 2\n";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

describe("install", () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-pty-sidecar-install-"));
  const files = new Map<string, string>();
  let server: ReturnType<typeof Bun.serve>;
  let releases = "";
  const sources = crateTree();
  const tree = "tree" in sources ? sources.tree : "";
  const publish = (binary: string, manifest: Partial<Manifest> = {}) => {
    files.set(`/v${version}/ovis-pty-sidecar-linux-x64`, binary);
    files.set(`/v${version}/ovis-pty-sidecar.json`, JSON.stringify({
      version, crate: tree, assets: { "linux-x64": { file: "ovis-pty-sidecar-linux-x64", sha256: sha256(HOST) } }, ...manifest,
    }));
  };
  beforeAll(() => {
    server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => {
      const body = files.get(new URL(request.url).pathname);
      return body === undefined ? new Response("missing", { status: 404 }) : new Response(body);
    } });
    releases = `http://127.0.0.1:${server.port}`;
  });
  afterAll(() => { void server.stop(true); rmSync(dir, { recursive: true, force: true }); });
  const target = () => join(dir, crypto.randomUUID(), "ovis-pty-sidecar");

  it("installs the release's binary when its SHA-256 and crate tree match, and keeps it on a rerun", async () => {
    publish(HOST);
    const path = target();
    const first = await install({ releases, target: path, platform: "linux-x64" });
    expect(first.ok).toBe(true);
    expect(readFileSync(path, "utf8")).toBe(HOST);
    const again = await install({ releases, target: path, platform: "linux-x64" });
    expect(again).toEqual({ ok: true, message: expect.stringContaining("already installed") });
  });

  it("refuses a binary whose SHA-256 differs from the manifest, leaving nothing behind", async () => {
    publish(`${HOST}# tampered\n`);
    const path = target();
    const result = await install({ releases, target: path, platform: "linux-x64" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("does not match its SHA-256");
    expect(existsSync(path)).toBe(false);
    expect(existsSync(join(path, ".."))).toBe(false);
  });

  it("refuses a release built from other crate sources", async () => {
    publish(HOST, { crate: "0".repeat(40) });
    const path = target();
    const result = await install({ releases, target: path, platform: "linux-x64" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("other crates/pty-sidecar sources");
    expect(existsSync(path)).toBe(false);
  });

  it("refuses a binary that does not run as the host, leaving nothing behind", async () => {
    const other = "#!/bin/sh\nexit 0\n";
    publish(other, { assets: { "linux-x64": { file: "ovis-pty-sidecar-linux-x64", sha256: sha256(other) } } });
    const path = target();
    const result = await install({ releases, target: path, platform: "linux-x64" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("does not run on this PC");
    expect(existsSync(path)).toBe(false);
  });

  it("removes a host in place that a failed install cannot vouch for, and keeps the verified one", async () => {
    publish(HOST);
    const path = target();
    expect((await install({ releases, target: path, platform: "linux-x64" })).ok).toBe(true);
    files.clear();
    const offline = await install({ releases, target: path, platform: "linux-x64" });
    expect(offline.ok).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(HOST);
    writeFileSync(path, `${HOST}# replaced\n`);
    const stale = await install({ releases, target: path, platform: "linux-x64" });
    expect(stale.message).toContain("removed the unverified");
    expect(existsSync(path)).toBe(false);
    expect(existsSync(`${path}.json`)).toBe(false);
  });

  it("refuses a manifest that is not one for this version, without throwing", async () => {
    for (const body of ["null", "[]", JSON.stringify({ version: "0.0.0", crate: tree, assets: {} }), JSON.stringify({ version, crate: tree, assets: { "linux-x64": null } })]) {
      files.set(`/v${version}/ovis-pty-sidecar.json`, body);
      const result = await install({ releases, target: target(), platform: "linux-x64" });
      expect(result.ok).toBe(false);
    }
  });

  it("turns a PC without git into a failed result instead of throwing", async () => {
    const spawn = spyOn(Bun, "spawnSync").mockImplementation(() => { throw Object.assign(new Error("Executable not found in $PATH: \"git\""), { code: "ENOENT" }); });
    try {
      const result = await install({ releases, target: target(), platform: "linux-x64" });
      expect(result.ok).toBe(false);
      expect(result.message).toContain("git");
    } finally { spawn.mockRestore(); }
  });

  it("turns a filesystem failure into a failed result instead of throwing", async () => {
    publish(HOST);
    const blocked = join(dir, crypto.randomUUID());
    writeFileSync(blocked, "a file where the directory would go");
    const result = await install({ releases, target: join(blocked, "ovis-pty-sidecar"), platform: "linux-x64" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("could not install");
  });

  it("takes the host built from these sources from their crate tree's prerelease when the release's is from others", async () => {
    files.clear();
    publish(HOST, { crate: "0".repeat(40) });
    const built = (binary: string, crate = tree) => {
      files.set(`/${TREE_RELEASE}${tree}/ovis-pty-sidecar-linux-x64`, binary);
      files.set(`/${TREE_RELEASE}${tree}/ovis-pty-sidecar.json`, JSON.stringify({
        version: "0.0.1", crate, assets: { "linux-x64": { file: "ovis-pty-sidecar-linux-x64", sha256: sha256(HOST) } },
      }));
    };
    built(HOST);
    const path = target();
    const result = await install({ releases, target: path, platform: "linux-x64" });
    expect(result).toEqual({ ok: true, message: expect.stringContaining(`prerelease ${TREE_RELEASE}`) });
    expect(readFileSync(path, "utf8")).toBe(HOST);
    expect(JSON.parse(readFileSync(`${path}.json`, "utf8"))).toMatchObject({ crate: tree, version });

    built(HOST, "1".repeat(40));
    expect((await install({ releases, target: target(), platform: "linux-x64" })).ok).toBe(false);
    built(`${HOST}# tampered\n`);
    const tampered = await install({ releases, target: target(), platform: "linux-x64" });
    expect(tampered.ok).toBe(false);
    expect(tampered.message).toContain("does not match its SHA-256");
  });

  it("says so when the release has no host, or the platform has none", async () => {
    files.clear();
    expect((await install({ releases, target: target(), platform: "linux-x64" })).message).toContain("HTTP 404");
    expect((await install({ releases, target: target(), platform: "win32-x64" })).message).toContain("no Rust PTY host for win32-x64");
  });

  describe.skipIf(!("tree" in crateTree(undefined, OVIS_LAUNCHER.crate)))("the Ovis launcher", () => {
    const launcherSources = crateTree(undefined, OVIS_LAUNCHER.crate);
    const launcherTree = "tree" in launcherSources ? launcherSources.tree : "";
    const launcher = (at: string, binary: string, platform = "linux-x64", manifest: Partial<Manifest> = {}) => {
      const file = assetFile(OVIS_LAUNCHER, platform === "win32-x64" ? "windows-x64" : platform);
      files.set(`${at}/${file}`, binary);
      files.set(`${at}/ovis-launcher.json`, JSON.stringify({ version, crate: launcherTree, assets: { [platform]: { file, sha256: sha256(LAUNCHER) } }, ...manifest }));
    };
    const launcherTarget = () => join(dir, crypto.randomUUID(), "ovis-launcher");

    it("installs from its own manifest with its record, also for Windows, and refuses one that answers as another binary", async () => {
      files.clear();
      launcher(`/v${version}`, LAUNCHER);
      const path = launcherTarget();
      expect(await install({ releases, target: path, platform: "linux-x64", part: OVIS_LAUNCHER })).toEqual({ ok: true, message: expect.stringContaining("installed the Ovis launcher") });
      expect(JSON.parse(readFileSync(`${path}.json`, "utf8"))).toEqual({ crate: launcherTree, sha256: sha256(LAUNCHER), version });
      files.clear();
      launcher(`/v${version}`, LAUNCHER, "win32-x64");
      // the manifest names the .exe for Windows; the fixture runs here, so the download and checks are what is tested
      expect((await install({ releases, target: launcherTarget(), platform: "win32-x64", part: OVIS_LAUNCHER })).ok).toBe(true);
      files.clear();
      launcher(`/v${version}`, HOST, "linux-x64", { assets: { "linux-x64": { file: "ovis-launcher-linux-x64", sha256: sha256(HOST) } } });
      const refused = launcherTarget();
      expect((await install({ releases, target: refused, platform: "linux-x64", part: OVIS_LAUNCHER })).message).toContain("does not run on this PC");
      expect(existsSync(refused)).toBe(false);
    });

    it("takes it from the prerelease named for both crate trees, never from a host-only one", async () => {
      files.clear();
      launcher(`/v${version}`, LAUNCHER, "linux-x64", { crate: "0".repeat(40) });
      launcher(`/${TREE_RELEASE}${tree}`, LAUNCHER, "linux-x64", { crate: "1".repeat(40) });
      launcher(`/${TREE_RELEASE}${tree}-${launcherTree}`, LAUNCHER, "linux-x64", { version: "0.0.1" });
      const path = launcherTarget();
      expect((await install({ releases, target: path, platform: "linux-x64", part: OVIS_LAUNCHER })).ok).toBe(true);
      expect(readFileSync(path, "utf8")).toBe(LAUNCHER);
    });
  });
});

describe.skipIf(!("tree" in crateTree()) || !("tree" in crateTree(undefined, OVIS_LAUNCHER.crate)))("manifest", () => {
  const MANIFEST_CLI = join(import.meta.dir, "pty-sidecar.ts");
  function set(extra: string[] = []): string {
    const dir = mkdtempSync(join(tmpdir(), "ovis-pty-sidecar-manifest-"));
    for (const asset of ["linux-x64", "linux-arm64", "darwin-universal"]) writeFileSync(join(dir, `ovis-pty-sidecar-${asset}`), `ovis-pty-sidecar ${asset}`);
    for (const asset of OVIS_LAUNCHER.assets) writeFileSync(join(dir, assetFile(OVIS_LAUNCHER, asset)), `ovis-launcher ${asset}`);
    for (const name of extra) writeFileSync(join(dir, name), "x");
    return dir;
  }

  it("writes each binary's manifest for its own crate tree, and one SHA256SUMS over both", () => {
    const dir = set();
    try {
      const run = Bun.spawnSync([process.execPath, MANIFEST_CLI, "manifest", dir], { stdout: "pipe", stderr: "pipe" });
      expect(run.exitCode).toBe(0);
      const hostCrate = crateTree();
      const manifest = JSON.parse(readFileSync(join(dir, "ovis-pty-sidecar.json"), "utf8")) as Manifest;
      expect(manifest.version).toBe(version);
      expect(manifest.crate).toBe("tree" in hostCrate ? hostCrate.tree : "");
      expect(manifest.assets["darwin-arm64"]).toEqual({ file: "ovis-pty-sidecar-darwin-universal", sha256: sha256("ovis-pty-sidecar darwin-universal") });
      expect(Object.keys(manifest.assets).sort()).toEqual(["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"]);
      const launcher = JSON.parse(readFileSync(join(dir, "ovis-launcher.json"), "utf8")) as Manifest;
      const launcherTree = crateTree(undefined, OVIS_LAUNCHER.crate);
      expect(launcher.crate).toBe("tree" in launcherTree ? launcherTree.tree : "");
      expect(Object.keys(launcher.assets).sort()).toEqual(["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-x64"]);
      expect(launcher.assets["win32-x64"]).toEqual({ file: "ovis-launcher-windows-x64.exe", sha256: sha256("ovis-launcher windows-x64") });
      const sums = readFileSync(join(dir, "SHA256SUMS"), "utf8").trim().split("\n");
      expect(sums).toHaveLength(7);
      expect(sums).toContain(`${sha256("ovis-launcher linux-x64")}  ovis-launcher-linux-x64`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("refuses a set with a file no manifest names", () => {
    const dir = set(["ovis-launcher-win32-x64"]);
    try {
      const run = Bun.spawnSync([process.execPath, MANIFEST_CLI, "manifest", dir], { stdout: "pipe", stderr: "pipe" });
      expect(run.exitCode).not.toBe(0);
      expect(run.stderr.toString()).toContain("Unexpected files");
      expect(existsSync(join(dir, "ovis-launcher.json"))).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("pty-sidecar-attach.yml", () => {
  const LAUNCHERS = ["ovis-launcher-linux-x64", "ovis-launcher-linux-arm64", "ovis-launcher-darwin-universal", "ovis-launcher-windows-x64.exe"];
  const KEEPERS = PTY_ASSETS.map((build) => "ovis-acp-keeper-" + build);
  const SERVER = "ovis-server.json\novis-server.json.sig";
  const COMPANION = "ovis-launcher-server.json\novis-launcher-server.json.sig";
  const workflow = parseWorkflow(join(import.meta.dir, "..", ".github/workflows/pty-sidecar-attach.yml"));
  const script = (job: string, name: string): string => workflow.jobs[job]!.steps!.find((step) => step.name === name)!.run!;
  const STAGE = script("prepare", "Stage the Rust PTY host for the release");
  const ATTACH = script("attach", "Attach the Rust PTY host to the release");
  /** Runs between the two jobs: `staged` is attach's download, `assets` the release's asset list, `docs` its published files. */
  type Between = (at: { staged: string; assets: string; docs: string }) => void;
  type Result = { code: number; uploads: string[]; stderr: string; staged: boolean };
  const uploads = (log: string): string[] => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((call) => call.startsWith("release upload")) : []);
  const outputs = (text: string): Record<string, string> => Object.fromEntries([...text.matchAll(/^(\w+)<<(\w+)\n([\s\S]*?)\n\2$/gm)].map((match) => [match[1]!, match[3]!]));
  /** A built set as the build job hands it over, in `checkout`'s pty-sidecar folder. */
  function builtSet(checkout: string): string {
    const set = join(checkout, "pty-sidecar");
    mkdirSync(set, { recursive: true });
    writeFileSync(join(set, "ovis-pty-sidecar.json"), JSON.stringify({ version }));
    for (const build of PTY_ASSETS) writeFileSync(join(set, "ovis-pty-sidecar-" + build), "ovis-pty-sidecar" + build);
    for (const name of ["ovis-launcher.json", "SHA256SUMS"]) writeFileSync(join(set, name), "metadata");
    for (const file of LAUNCHERS) writeFileSync(join(set, file), file);
    return set;
  }
  /** The published files a signed release holds besides the host, from the set's own bytes: what the tag's writeManifest signs. */
  function publishedFiles(set: string, docs: string, companions: string[]): void {
    for (const build of PTY_ASSETS) copyFileSync(join(set, "ovis-pty-sidecar-" + build), join(docs, "ovis-pty-sidecar-" + build));
    for (const file of companions) {
      if (existsSync(join(set, file))) copyFileSync(join(set, file), join(docs, file));
      else writeFileSync(join(docs, file), file);
    }
    for (const file of [...SERVER_PLATFORMS.map(releaseFile), DIST_ARCHIVE]) writeFileSync(join(docs, file), file);
  }
  /** prepare's stage step in `checkout` (the tag's scripts), then, when it passes, attach's step on what it staged (as the artifact would carry it), against a fake gh serving `docs`. */
  async function run(checkout: string, docs: string, view: string | null, between?: Between): Promise<Result> {
    const dir = mkdtempSync(join(tmpdir(), "ovis-pty-attach-run-"));
    try {
      const bin = join(dir, "bin");
      mkdirSync(bin);
      const log = join(dir, "gh.log");
      const assets = join(dir, "assets.txt");
      if (view !== null) writeFileSync(assets, view + "\n");
      // release_files' lines (release-upload.sh): the digest is the published file's, if there is one
      const answer = view === null ? 'echo "HTTP 502: Bad Gateway" >&2; exit 1'
        : 'while read -r name; do digest=no-digest; [ ! -f "' + docs + '/$name" ] || digest="sha256:$(sha256sum <"' + docs + '/$name" | cut -d " " -f 1)"; echo "$name 1 1 $digest"; done <"' + assets + '"';
      writeFileSync(join(bin, "gh"), "#!/bin/sh\necho \"$*\" >> \"" + log + "\"\ncase \"$1 $2\" in api*DELETE*|\"api --method\") exit 0 ;; api*) " + answer + " ;; *download) cp \"" + docs + "/$5\" \"$7\" ;; *upload) exit 0 ;; esac\n", { mode: 0o755 });
      const output = join(dir, "output");
      writeFileSync(output, "");
      const env = { PATH: bin + ":" + dirname(process.execPath) + ":" + process.env["PATH"], RELEASE_TAG: "v" + version, GH_REPO: "o/r", GH_TOKEN: "t" };
      const prepare = await runScript(STAGE, checkout, { ...env, GITHUB_OUTPUT: output });
      if (prepare.code !== 0) return { code: prepare.code, uploads: uploads(log), stderr: prepare.output, staged: false };
      const passed = outputs(readFileSync(output, "utf8"));
      const runner = join(dir, "runner");
      mkdirSync(runner);
      cpSync(join(checkout, "pty-sidecar-attach"), join(runner, "pty-sidecar-attach"), { recursive: true });
      between?.({ staged: join(runner, "pty-sidecar-attach"), assets, docs });
      const attached = await runScript(ATTACH, runner, { ...env, SUMS: passed["sums"] ?? "", RELEASE_DOCS: passed["docs"] ?? "", RELEASE_FILES: passed["files"] ?? "" });
      return { code: attached.code, uploads: uploads(log), stderr: attached.output, staged: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  /** A repair checked by this checkout's checker, which reads no keeper. */
  async function attach(view: string | null, signed?: "good" | "changed" | "host-changed", between?: Between): Promise<Result> {
    const dir = mkdtempSync(join(tmpdir(), "ovis-pty-attach-"));
    try {
      const checkout = join(dir, "checkout");
      const set = builtSet(checkout);
      mkdirSync(join(checkout, "scripts"));
      for (const f of ["verify-repair.ts", "release-assets.ts", "server-release-files.ts", "server-manifest.ts"]) copyFileSync(join(import.meta.dir, f), join(checkout, "scripts", f));
      const docs = join(dir, "docs"); mkdirSync(docs);
      if (signed) {
        const key = generateKeyPair();
        publishedFiles(set, docs, LAUNCHERS);
        writeManifest(docs, { version, sources: { server: "a".repeat(40), shared: "b".repeat(40) } }); signManifest(docs, key.privateKeyPem);
        const verifier = join(checkout, "scripts", "server-manifest.ts"); writeFileSync(verifier, readFileSync(verifier, "utf8").replace(RELEASE_PUBLIC_KEY, key.publicKey));
        if (signed === "changed") writeFileSync(join(set, "ovis-launcher-linux-arm64"), "different build");
        if (signed === "host-changed") writeFileSync(join(set, "ovis-pty-sidecar-" + PTY_ASSETS[0]), "different build");
      }
      return await run(checkout, docs, view, between);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  it("never uploads when the published launcher companion cannot be authenticated", async () => {
    const result = await attach("ovis-server.json\n" + COMPANION);
    expect(result.code).not.toBe(0);
    expect(result.uploads).toEqual([]);
  });

  it("refuses a rebuilt launcher that differs from the authenticated published bytes", async () => {
    const result = await attach(SERVER + "\n" + COMPANION, "changed");
    expect(result.code).not.toBe(0);
    expect(result.staged).toBe(false);
    expect(result.uploads).toEqual([]);
  });

  it("repairs only the host on releases that never signed launchers", async () => {
    const result = await attach("Ovis.dmg");
    expect(result.code, result.stderr).toBe(0);
    expect(result.uploads).toHaveLength(2);
    expect(result.uploads.join(" ")).not.toContain("ovis-launcher");
  });

  it("checks the hosts against the signed server manifest on a release without launchers, and attaches no launcher", async () => {
    const result = await attach(SERVER, "good");
    expect(result.code, result.stderr).toBe(0);
    expect(result.uploads).toHaveLength(2);
    expect(result.uploads.join(" ")).not.toContain("ovis-launcher");
  });

  it("refuses a rebuilt host that differs from the signed server manifest on a release without launchers", async () => {
    const result = await attach(SERVER, "host-changed");
    expect(result.code).not.toBe(0);
    expect(result.staged).toBe(false);
    expect(result.uploads).toEqual([]);
  });

  it("uploads nothing when the release lookup fails, so a complete set is never half replaced", async () => {
    const result = await attach(null);
    expect(result.code).toBe(1);
    expect(result.uploads).toEqual([]);
    expect(result.stderr).toContain("nothing was uploaded");
  });

  it("uploads nothing to a release that already has the host", async () => {
    const result = await attach("ovis-pty-sidecar-linux-x64\novis-pty-sidecar.json");
    expect(result.code).toBe(1);
    expect(result.uploads).toEqual([]);
  });

  // `writer | grep -q` under pipefail misses a match when grep leaves before the writer is done: SIGPIPE ends the writer and
  // the pipe fails. A listing longer than a pipe holds (64 KiB) makes the writer outlast grep every time.
  const LONG_LISTING = ["ovis-pty-sidecar.json", ...Array.from({ length: 4_000 }, (_, index) => `another-asset-of-this-release-${index}.zip`)].join("\n");
  it("uploads nothing to a release that already has the host, however much is listed after it", async () => {
    const before = await attach(LONG_LISTING);
    expect([before.staged, before.code, before.uploads]).toEqual([false, 1, []]);
    const since = await attach("ovis-pty-sidecar-linux-x64", undefined, ({ assets }) => writeFileSync(assets, LONG_LISTING + "\n"));
    expect([since.staged, since.code, since.uploads]).toEqual([true, 1, []]);
  });

  /** Each `| grep` of `script` told to be quiet, in any of grep's spellings and on whichever line it stands; `||` is no pipe. */
  const quietPipes = (script: string): string[] =>
    [...script.replace(/^\s*#.*\n/gm, "").replace(/\\\n/g, " ").matchAll(/(?<!\|)\|&?\s*[ef]?grep\b([^|;&\n]*)/g)]
      .filter((pipe) => /\s(?:-[a-zA-Z]*q[a-zA-Z]*|--quiet|--silent)(?=\s|$)/.test(pipe[1]!.split(/\s--(?=\s|$)/)[0]!)).map((pipe) => pipe[0]);
  it("never pipes into grep -q, which takes a match for a miss when it leaves before the writer", () => {
    expect(quietPipes(STAGE + "\n" + ATTACH)).toEqual([]);
  });

  it.each([
    ["one word of options", "list | grep -qx name"],
    ["an option of its own", "list | grep -xF -q -- name"],
    ["the long option", "list | grep --quiet name"],
    ["the other long option", "list | grep -x --silent name"],
    ["the next line, after the pipe", "list |\n  grep -q name"],
    ["the next line, after a comment", "list |\n  # the name alone\n  grep -q name"],
    ["the next line, before the pipe", "list \\\n  | grep -q name"],
    ["the option last", "list | grep name -q"],
    ["options on two lines", "list | grep -x \\\n  -q name"],
    ["the errors too", "list |& grep -q name"],
  ])("sees a pipe into a quiet grep written with %s", (_, script) => {
    expect(quietPipes(script)).toHaveLength(1);
  });

  it.each([
    ["a here-string", 'grep -qxF -- name <<<"$list"'],
    ["an or", 'test -f name || grep -q name <<<"$list"'],
    ["a grep that reads to the end", "list | grep -xF -- name"],
    ["a pattern that looks like the option", "list | grep -x -- -q"],
  ])("takes %s for no such pipe", (_, script) => {
    expect(quietPipes(script)).toEqual([]);
  });

  // a dot in a pattern is any character: each of these names is another file than the one it looks like
  it.each([["ovis-pty-sidecar-json"], ["ovis-server-json"]])("takes a listed name for the host's or the signed manifest's only when it is exactly that, unlike %s", async (listed) => {
    const result = await attach(listed);
    expect([result.staged, result.code], result.stderr).toEqual([true, 0]);
    expect(result.uploads).toHaveLength(2);
  });

  it("attaches the launchers, Windows' included, only to a release with their own signed companion", async () => {
    const result = await attach(SERVER + "\n" + COMPANION, "good");
    expect(result.code, result.stderr).toBe(0);
    expect(result.uploads).toHaveLength(3);
    expect(result.uploads[0]).toMatch(/ovis-pty-sidecar-linux-x64 .*ovis-launcher-windows-x64\.exe .*SHA256SUMS$/);
    expect(result.uploads[0]).not.toContain(".json");
    expect(result.uploads[1]).toMatch(/ovis-launcher\.json$/);
    expect(result.uploads[2]).toMatch(/ovis-pty-sidecar\.json$/);
  });

  it("never repairs a launcher whose companion is missing from the release", async () => {
    const result = await attach(SERVER + "\novis-launcher-linux-x64", "good");
    expect(result.code).not.toBe(0);
    expect(result.uploads).toEqual([]);
  });

  it("attach uploads nothing when a staged file changed after prepare hashed it", async () => {
    const result = await attach(SERVER + "\n" + COMPANION, "good", ({ staged }) => writeFileSync(join(staged, "ovis-launcher-linux-x64"), "swapped"));
    expect(result.staged).toBe(true);
    expect(result.code).not.toBe(0);
    expect(result.uploads).toEqual([]);
  });

  it("attach uploads nothing when the download holds a file prepare did not stage", async () => {
    const result = await attach("Ovis.dmg", undefined, ({ staged }) => writeFileSync(join(staged, "install.sh"), "echo"));
    expect(result.staged).toBe(true);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("not the ones prepare staged");
    expect(result.uploads).toEqual([]);
  });

  // the release read again right before the first upload must show the signing documents prepare decided on
  const changed: [string, string, Between][] = [
    ["the launcher's signed companion is gone", SERVER + "\n" + COMPANION, ({ assets }) => writeFileSync(assets, SERVER + "\n")],
    ["the companion's signature is gone", SERVER + "\n" + COMPANION, ({ assets }) => writeFileSync(assets, SERVER + "\novis-launcher-server.json\n")],
    ["the server manifest's signature is gone", SERVER + "\n" + COMPANION, ({ assets }) => writeFileSync(assets, "ovis-server.json\n" + COMPANION + "\n")],
    ["the companion was replaced by other bytes under its name", SERVER + "\n" + COMPANION, ({ docs }) => writeFileSync(join(docs, "ovis-launcher-server.json.sig"), "another signature\n")],
    ["the server manifest was replaced by other bytes under its name", SERVER + "\n" + COMPANION, ({ docs }) => writeFileSync(join(docs, "ovis-server.json"), "{}\n")],
    ["a launcher companion appeared on a release prepare saw without one", SERVER, ({ assets }) => writeFileSync(assets, SERVER + "\n" + COMPANION + "\n")],
  ];
  for (const [what, view, between] of changed) {
    it("attach uploads nothing when " + what + " after prepare", async () => {
      const result = await attach(view, "good", between);
      expect(result.staged).toBe(true);
      expect(result.code).not.toBe(0);
      expect(result.uploads).toEqual([]);
    });
  }

  // a signature the release did not list when prepare read it is never fetched and checked as if it had been
  const unlisted: [string, string][] = [
    ["the server manifest's signature", "ovis-server.json\n" + COMPANION],
    ["the launcher companion's signature", SERVER + "\novis-launcher-server.json"],
  ];
  for (const [what, view] of unlisted) {
    it("prepare stops when the release does not list " + what + ", even though its download would succeed", async () => {
      const result = await attach(view, "good");
      expect(result.staged).toBe(false);
      expect(result.code).not.toBe(0);
      expect(result.uploads).toEqual([]);
    });
  }

  it("attach uploads nothing when a signed server manifest appeared after prepare staged a legacy host", async () => {
    const result = await attach("Ovis.dmg", undefined, ({ assets }) => writeFileSync(assets, "Ovis.dmg\n" + SERVER + "\n"));
    expect(result.staged).toBe(true);
    expect(result.code).not.toBe(0);
    expect(result.uploads).toEqual([]);
  });

  // Each generation of the checker a release tag holds, run as the tag holds it: v0.5.10 to v0.5.13 read hosts and the
  // ACP keeper, v0.5.14 to v0.5.16 also the launcher. Both require the keeper's signed companion and hash the keepers.
  // ci.yml fetches each tag in the jobs that run this file.
  const CHECKERS = [["v0.5.10", "dcada8ffbce2deb3fb1e9dda0934931e4b90da21"], ["v0.5.16", "8556abc1dba265355fd9d83a0ea121e3a887c142"]] as const;
  /** A signed repair of a release that shipped keepers, checked by `tag`'s own checker, its key swapped for a test key. */
  async function historical(tag: string, commit: string, launchers: boolean, spoil?: (docs: string) => void): Promise<Result> {
    const tree = await tagTree(tag, commit, ["scripts/verify-repair.ts"]);
    const dir = mkdtempSync(join(tmpdir(), "ovis-pty-attach-tag-"));
    try {
      const manifest = await import(join(tree.root, "scripts/server-manifest.ts")) as typeof import("./server-manifest.ts");
      const key = manifest.generateKeyPair();
      const set = builtSet(tree.root);
      const docs = join(dir, "docs"); mkdirSync(docs);
      publishedFiles(set, docs, [...KEEPERS, ...(launchers ? LAUNCHERS : [])]);
      manifest.writeManifest(docs, { version, sources: { server: "a".repeat(40), shared: "b".repeat(40) } });
      manifest.signManifest(docs, key.privateKeyPem);
      const verifier = join(tree.root, "scripts", "server-manifest.ts");
      writeFileSync(verifier, readFileSync(verifier, "utf8").replace(RELEASE_PUBLIC_KEY, key.publicKey));
      spoil?.(docs);
      // the release to repair lacks the binaries
      return await run(tree.root, docs, readdirSync(docs).filter((name) => !name.startsWith("ovis-pty-sidecar") && !LAUNCHERS.includes(name)).join("\n"));
    } finally { rmSync(dir, { recursive: true, force: true }); tree.remove(); }
  }
  for (const [tag, commit] of CHECKERS) {
    it(tag + "'s checker passes a correctly signed repair of a release with keepers, and no keeper is attached", async () => {
      const result = await historical(tag, commit, false);
      expect(result.code, result.stderr).toBe(0);
      expect(result.uploads).toHaveLength(2);
      expect(result.uploads.join(" ")).not.toContain("keeper");
      expect(result.uploads.join(" ")).not.toContain("ovis-launcher");
    });

    it(tag + "'s checker stops a repair whose server manifest signature is bad", async () => {
      const result = await historical(tag, commit, false, (docs) => writeFileSync(join(docs, "ovis-server.json.sig"), Buffer.alloc(64, 1).toString("base64") + "\n"));
      expect(result.code).not.toBe(0);
      expect(result.staged).toBe(false);
      expect(result.uploads).toEqual([]);
    });

    it(tag + "'s checker stops a repair whose keeper companion signature is bad", async () => {
      const result = await historical(tag, commit, false, (docs) => writeFileSync(join(docs, "ovis-acp-keeper-server.json.sig"), Buffer.alloc(64, 1).toString("base64") + "\n"));
      expect(result.code).not.toBe(0);
      expect(result.uploads).toEqual([]);
    });
  }

  it("v0.5.16's checker passes a signed repair with launchers, and attaches the launchers but no keeper", async () => {
    const result = await historical(...CHECKERS[1], true);
    expect(result.code, result.stderr).toBe(0);
    expect(result.uploads).toHaveLength(3);
    expect(result.uploads[0]).toMatch(/ovis-launcher-windows-x64\.exe .*SHA256SUMS$/);
    expect(result.uploads.join(" ")).not.toContain("keeper");
  });

  it("v0.5.10's checker, which never reads a launcher, refuses to stage launchers", async () => {
    const result = await historical(...CHECKERS[0], false, (docs) => {
      for (const file of ["ovis-launcher-server.json", "ovis-launcher-server.json.sig"]) writeFileSync(join(docs, file), file);
    });
    expect(result.code).not.toBe(0);
    expect(result.uploads).toEqual([]);
  });
});

describe("crateTree", () => {
  it("refuses crate sources that differ from HEAD", () => withTempDir("ovis-pty-sidecar-git-", (repo) => {
    const git = (...args: string[]) => expect(Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, env: testGitEnv() }).exitCode).toBe(0);
    git("init", "-q");
    mkdirSync(join(repo, "crates/pty-sidecar/src"), { recursive: true });
    writeFileSync(join(repo, "crates/pty-sidecar/src/main.rs"), "fn main() {}\n");
    git("add", ".");
    git("commit", "-qm", "crate");
    expect("tree" in crateTree(repo)).toBe(true);
    writeFileSync(join(repo, "crates/pty-sidecar/src/main.rs"), "fn main() { loop {} }\n");
    expect(crateTree(repo)).toEqual({ error: expect.stringContaining("not committed") });
    git("checkout", "-q", "--", ".");
    writeFileSync(join(repo, "crates/pty-sidecar/src/extra.rs"), "");
    expect(crateTree(repo)).toEqual({ error: expect.stringContaining("not committed") });
    expect(crateTree(repo, OVIS_LAUNCHER.crate)).toEqual({ error: expect.stringContaining("not a git checkout") });
    mkdirSync(join(repo, "crates/ovis-launcher/src"), { recursive: true });
    writeFileSync(join(repo, "crates/ovis-launcher/src/main.rs"), "fn main() {}\n");
    git("add", "crates/ovis-launcher");
    git("commit", "-qm", "launcher");
    expect("tree" in crateTree(repo, OVIS_LAUNCHER.crate)).toBe(true);
  }));
});

describe("architectures", () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-pty-sidecar-arch-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const file = (bytes: Buffer) => {
    const path = join(dir, crypto.randomUUID());
    writeFileSync(path, Buffer.concat([bytes, Buffer.alloc(64)]));
    return path;
  };

  it("reads ELF and Mach-O headers, every slice of a universal file, and expects them per target", () => {
    const elf = Buffer.alloc(20);
    elf.writeUInt32BE(0x7f454c46, 0);
    elf.writeUInt16LE(0xb7, 18);
    expect(architectures(file(elf))).toEqual(["elf-aarch64"]);
    const fat = Buffer.alloc(48);
    fat.writeUInt32BE(0xcafebabe, 0);
    fat.writeUInt32BE(2, 4);
    fat.writeUInt32BE(0x0100000c, 8);
    fat.writeUInt32BE(0x01000007, 28);
    expect(architectures(file(fat)).sort()).toEqual(expectedArchitectures(["aarch64-apple-darwin", "x86_64-apple-darwin"]));
    expect(expectedArchitectures(["x86_64-unknown-linux-musl"])).toEqual(["elf-x86_64"]);
    expect(architectures(file(Buffer.from("#!/bin/sh\n")))).toEqual(["unknown"]);
  });
});

describe("the launcher's test on Windows", () => {
  const root = join(import.meta.dir, "..");
  const test = "apps/host/services/updates/launcher.test.ts";
  const workflow = parseWorkflow(join(root, ".github/workflows/pty-sidecar.yml"));

  // imported, and yet nothing the test sees depends on it
  const LEFT_OUT: Record<string, string> = {
    "package.json": "its version, which only a compiled server reads there; every release changes it",
  };

  it("runs before a merge for a pull request that changes the launcher, the test or a file of Ovis the test runs", () => {
    // what the server that the test writes imports: join(import.meta.dir, "<file>")
    const written = [...read(test).matchAll(/import\.meta\.dir, "(\.{1,2}\/[^"]+\.ts)"/g)].map((found) => posix.join(posix.dirname(test), found[1]!));
    expect(written).toContain("apps/host/platform/launcher-channel.ts");
    const { reached } = importClosure([test, ...written], read);
    expect(outsidePaths(workflow, ["crates/ovis-launcher/src/main.rs", "crates/ovis-launcher/Cargo.lock", ...reached])).toEqual(Object.keys(LEFT_OUT));
  });

  it("is a step of the Windows build", () => {
    const job = workflow.jobs["build-windows"]!;
    expect(job["runs-on"]).toStartWith("windows-");
    expect(job.if).toBeUndefined();
    expect((job.steps ?? []).filter((step) => step.run?.includes(test)).map((step) => step.if)).toEqual(["hashFiles('crates/ovis-launcher/Cargo.toml') != ''"]);
  });
});
