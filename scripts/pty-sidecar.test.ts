import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACP_KEEPER, architectures, assetFile, crateTree, expectedArchitectures, install, OVIS_LAUNCHER, TREE_RELEASE, type Manifest } from "./pty-sidecar.ts";

import { generateKeyPair, PTY_ASSETS, SERVER_PLATFORMS, releaseFile, DIST_ARCHIVE, signManifest, writeManifest, RELEASE_PUBLIC_KEY } from "./server-manifest.ts";

const version = (JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { version: string }).version;
const HOST = "#!/bin/sh\nprintf 'pty-sidecar: usage: fixture\\n' >&2\nexit 2\n";
const KEEPER = "#!/bin/sh\nprintf 'Usage: ovis-acp-keeper ROOT -- AGENT\\n' >&2\nexit 2\n";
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
    expect((await install({ releases, target: target(), platform: "win32-x64", part: ACP_KEEPER })).message).toContain("no ACP keeper for win32-x64");
  });

  describe.skipIf(!("tree" in crateTree(undefined, OVIS_LAUNCHER.crate)) || !("tree" in crateTree(undefined, ACP_KEEPER.crate)))("the Ovis launcher", () => {
    const launcherSources = crateTree(undefined, OVIS_LAUNCHER.crate);
    const launcherTree = "tree" in launcherSources ? launcherSources.tree : "";
    const keeperSources = crateTree(undefined, ACP_KEEPER.crate);
    const keeperTree = "tree" in keeperSources ? keeperSources.tree : "";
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
      launcher(`/v${version}`, KEEPER, "linux-x64", { assets: { "linux-x64": { file: "ovis-launcher-linux-x64", sha256: sha256(KEEPER) } } });
      const refused = launcherTarget();
      expect((await install({ releases, target: refused, platform: "linux-x64", part: OVIS_LAUNCHER })).message).toContain("does not run on this PC");
      expect(existsSync(refused)).toBe(false);
    });

    it("takes it from the prerelease named for all three crate trees, never from a host-and-keeper one", async () => {
      files.clear();
      launcher(`/v${version}`, LAUNCHER, "linux-x64", { crate: "0".repeat(40) });
      launcher(`/${TREE_RELEASE}${tree}-${keeperTree}`, LAUNCHER, "linux-x64", { crate: "1".repeat(40) });
      launcher(`/${TREE_RELEASE}${tree}-${keeperTree}-${launcherTree}`, LAUNCHER, "linux-x64", { version: "0.0.1" });
      const path = launcherTarget();
      expect((await install({ releases, target: path, platform: "linux-x64", part: OVIS_LAUNCHER })).ok).toBe(true);
      expect(readFileSync(path, "utf8")).toBe(LAUNCHER);
    });
  });

  describe("the ACP keeper", () => {
    const keeperSources = crateTree(undefined, ACP_KEEPER.crate);
    const keeperTree = "tree" in keeperSources ? keeperSources.tree : "";
    const keeper = (at: string, binary: string, manifest: Partial<Manifest> = {}) => {
      files.set(`${at}/ovis-acp-keeper-linux-x64`, binary);
      files.set(`${at}/ovis-acp-keeper.json`, JSON.stringify({
        version, crate: keeperTree, assets: { "linux-x64": { file: "ovis-acp-keeper-linux-x64", sha256: sha256(KEEPER) } }, ...manifest,
      }));
    };
    const keeperTarget = () => join(dir, crypto.randomUUID(), "ovis-acp-keeper");

    it("installs from its own manifest, checked against its own crate tree, and a failure of either binary leaves the other's install alone", async () => {
      files.clear();
      publish(HOST);
      keeper(`/v${version}`, KEEPER);
      const [host, path] = [target(), keeperTarget()];
      const results = await Promise.all([install({ releases, target: host, platform: "linux-x64" }), install({ releases, target: path, platform: "linux-x64", part: ACP_KEEPER })]);
      expect(results).toEqual([{ ok: true, message: expect.stringContaining("Rust PTY host") }, { ok: true, message: expect.stringContaining("installed the ACP keeper") }]);
      expect(readFileSync(path, "utf8")).toBe(KEEPER);
      expect(JSON.parse(readFileSync(`${path}.json`, "utf8"))).toEqual({ crate: keeperTree, sha256: sha256(KEEPER), version });

      keeper(`/v${version}`, `${KEEPER}# tampered\n`);
      const broken = await Promise.all([install({ releases, target: target(), platform: "linux-x64" }), install({ releases, target: keeperTarget(), platform: "linux-x64", part: ACP_KEEPER })]);
      expect(broken.map((result) => result.ok)).toEqual([true, false]);
      expect(broken[1]!.message).toContain("does not match its SHA-256");

      keeper(`/v${version}`, KEEPER);
      publish(`${HOST}# tampered\n`);
      const other = await Promise.all([install({ releases, target: target(), platform: "linux-x64" }), install({ releases, target: keeperTarget(), platform: "linux-x64", part: ACP_KEEPER })]);
      expect(other.map((result) => result.ok)).toEqual([false, true]);
    });

    it("refuses a keeper that runs as the PTY host, or one built from other sources", async () => {
      files.clear();
      keeper(`/v${version}`, HOST, { assets: { "linux-x64": { file: "ovis-acp-keeper-linux-x64", sha256: sha256(HOST) } } });
      expect((await install({ releases, target: keeperTarget(), platform: "linux-x64", part: ACP_KEEPER })).message).toContain("does not run on this PC");
      keeper(`/v${version}`, KEEPER, { crate: tree });
      expect((await install({ releases, target: keeperTarget(), platform: "linux-x64", part: ACP_KEEPER })).message).toContain("other crates/acp-keeper sources");
    });

    it("takes the keeper from the prerelease for both crate trees when the old host-only tag has another keeper", async () => {
      files.clear();
      keeper(`/v${version}`, KEEPER, { crate: "0".repeat(40) });
      keeper(`/${TREE_RELEASE}${tree}`, KEEPER, { crate: "1".repeat(40) });
      keeper(`/${TREE_RELEASE}${tree}-${keeperTree}`, KEEPER, { version: "0.0.1" });
      const path = keeperTarget();
      expect(await install({ releases, target: path, platform: "linux-x64", part: ACP_KEEPER })).toEqual({ ok: true, message: expect.stringContaining(`prerelease ${TREE_RELEASE}${tree.slice(0, 12)}`) });
      expect(readFileSync(path, "utf8")).toBe(KEEPER);
    });
  });
});

describe.skipIf(!("tree" in crateTree()) || !("tree" in crateTree(undefined, ACP_KEEPER.crate)) || !("tree" in crateTree(undefined, OVIS_LAUNCHER.crate)))("manifest", () => {
  const MANIFEST_CLI = join(import.meta.dir, "pty-sidecar.ts");
  function set(extra: string[] = []): string {
    const dir = mkdtempSync(join(tmpdir(), "ovis-pty-sidecar-manifest-"));
    for (const name of ["ovis-pty-sidecar", "ovis-acp-keeper"]) for (const asset of ["linux-x64", "linux-arm64", "darwin-universal"]) writeFileSync(join(dir, `${name}-${asset}`), `${name} ${asset}`);
    for (const asset of OVIS_LAUNCHER.assets) writeFileSync(join(dir, assetFile(OVIS_LAUNCHER, asset)), `ovis-launcher ${asset}`);
    for (const name of extra) writeFileSync(join(dir, name), "x");
    return dir;
  }

  it("writes each binary's manifest for its own crate tree, and one SHA256SUMS over both", () => {
    const dir = set();
    try {
      const run = Bun.spawnSync([process.execPath, MANIFEST_CLI, "manifest", dir], { stdout: "pipe", stderr: "pipe" });
      expect(run.exitCode).toBe(0);
      for (const [name, crate] of [["ovis-pty-sidecar", crateTree()], ["ovis-acp-keeper", crateTree(undefined, ACP_KEEPER.crate)]] as const) {
        const manifest = JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as Manifest;
        expect(manifest.version).toBe(version);
        expect(manifest.crate).toBe("tree" in crate ? crate.tree : "");
        expect(manifest.assets["darwin-arm64"]).toEqual({ file: `${name}-darwin-universal`, sha256: sha256(`${name} darwin-universal`) });
        expect(Object.keys(manifest.assets).sort()).toEqual(["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"]);
      }
      const launcher = JSON.parse(readFileSync(join(dir, "ovis-launcher.json"), "utf8")) as Manifest;
      const launcherTree = crateTree(undefined, OVIS_LAUNCHER.crate);
      expect(launcher.crate).toBe("tree" in launcherTree ? launcherTree.tree : "");
      expect(Object.keys(launcher.assets).sort()).toEqual(["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-x64"]);
      expect(launcher.assets["win32-x64"]).toEqual({ file: "ovis-launcher-windows-x64.exe", sha256: sha256("ovis-launcher windows-x64") });
      const sums = readFileSync(join(dir, "SHA256SUMS"), "utf8").trim().split("\n");
      expect(sums).toHaveLength(10);
      expect(sums).toContain(`${sha256("ovis-acp-keeper linux-x64")}  ovis-acp-keeper-linux-x64`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("refuses a set with a file no manifest names", () => {
    const dir = set(["ovis-acp-keeper-win32-x64"]);
    try {
      const run = Bun.spawnSync([process.execPath, MANIFEST_CLI, "manifest", dir], { stdout: "pipe", stderr: "pipe" });
      expect(run.exitCode).not.toBe(0);
      expect(run.stderr.toString()).toContain("Unexpected files");
      expect(existsSync(join(dir, "ovis-acp-keeper.json"))).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("pty-sidecar-attach.sh", () => {
  const ATTACH = join(import.meta.dir, "pty-sidecar-attach.sh");
  const LAUNCHERS = ["ovis-launcher-linux-x64", "ovis-launcher-linux-arm64", "ovis-launcher-darwin-universal", "ovis-launcher-windows-x64.exe"];
  function attach(view: string | null, signed?: "good" | "changed", launcher = false): { code: number; uploads: string[]; stderr: string } {
    const dir = mkdtempSync(join(tmpdir(), "ovis-pty-attach-"));
    try {
      const set = join(dir, "set");
      mkdirSync(set);
      writeFileSync(join(set, "ovis-pty-sidecar.json"), JSON.stringify({ version }));
      for (const build of PTY_ASSETS) for (const prefix of ["ovis-pty-sidecar", "ovis-acp-keeper"]) writeFileSync(join(set, prefix + "-" + build), prefix + build);
      for (const name of ["ovis-acp-keeper.json", "ovis-launcher.json", "SHA256SUMS"]) writeFileSync(join(set, name), "metadata");
      for (const file of LAUNCHERS) writeFileSync(join(set, file), file);
      const docs = join(dir, "docs"); mkdirSync(docs);
      let script = ATTACH;
      if (signed) {
        const key = generateKeyPair();
        for (const build of PTY_ASSETS) for (const prefix of ["ovis-pty-sidecar", "ovis-acp-keeper"]) copyFileSync(join(set, prefix + "-" + build), join(docs, prefix + "-" + build));
        if (launcher) for (const file of LAUNCHERS) copyFileSync(join(set, file), join(docs, file));
        for (const file of [...SERVER_PLATFORMS.map(releaseFile), DIST_ARCHIVE]) writeFileSync(join(docs, file), file);
        writeManifest(docs, { version, sources: { server: "a".repeat(40), shared: "b".repeat(40) } }); signManifest(docs, key.privateKeyPem);
        script = join(dir, "pty-sidecar-attach.sh");
        for (const f of ["pty-sidecar-attach.sh", "verify-repair.ts", "release-assets.ts", "server-release-files.ts", "server-manifest.ts"]) copyFileSync(join(import.meta.dir, f), join(dir, f));
        const verifier = join(dir, "server-manifest.ts"); writeFileSync(verifier, readFileSync(verifier, "utf8").replace(RELEASE_PUBLIC_KEY, key.publicKey));
        if (signed === "changed") writeFileSync(join(set, "ovis-acp-keeper-linux-arm64"), "different build");
      }
      const bin = join(dir, "bin");
      mkdirSync(bin);
      const log = join(dir, "gh.log");
      const assets = join(dir, "assets.txt");
      if (view !== null) writeFileSync(assets, `${view}\n`);
      const answer = view === null ? `echo "HTTP 502: Bad Gateway" >&2; exit 1` : `cat "${assets}"`;
      writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$*" >> "${log}"\ncase "$2" in view) ${answer} ;; download) cp "${docs}/$5" "$7" ;; upload) exit 0 ;; esac\n`, { mode: 0o755 });
      const run = Bun.spawnSync(["bash", script, `v${version}`, set], { env: { ...process.env, PATH: `${bin}:${process.env["PATH"]}` }, stdout: "pipe", stderr: "pipe" });
      const calls = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
      return { code: run.exitCode, uploads: calls.filter((call) => call.startsWith("release upload")), stderr: run.stderr.toString() };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  it("never uploads when the published keeper companion cannot be authenticated", () => {
    const result = attach("ovis-acp-keeper-server.json\novis-acp-keeper-server.json.sig");
    expect(result.code).not.toBe(0);
    expect(result.uploads).toEqual([]);
  });

  it("refuses a rebuilt keeper that differs from the authenticated published bytes", () => {
    const result = attach("ovis-acp-keeper-server.json", "changed");
    expect(result.code).not.toBe(0);
    expect(result.uploads).toEqual([]);
  });

  it("repairs only the host on releases that never signed keepers", () => {
    const result = attach("Ovis.dmg");
    expect(result.code).toBe(0);
    expect(result.uploads).toHaveLength(2);
    expect(result.uploads.join(" ")).not.toContain("ovis-acp-keeper");
  });

  it("uploads nothing when the release lookup fails, so a complete set is never half replaced", () => {
    const result = attach(null);
    expect(result.code).toBe(1);
    expect(result.uploads).toEqual([]);
    expect(result.stderr).toContain("nothing was uploaded");
  });

  it("uploads nothing to a release that already has the host", () => {
    const result = attach("ovis-pty-sidecar-linux-x64\novis-pty-sidecar.json");
    expect(result.code).toBe(1);
    expect(result.uploads).toEqual([]);
  });

  it("uploads the binaries before the manifests, and the host's last, to a release without the host", () => {
    const result = attach("ovis-acp-keeper-server.json", "good");
    expect(result.code).toBe(0);
    expect(result.uploads).toHaveLength(3);
    expect(result.uploads[0]).toContain("--clobber");
    expect(result.uploads[0]).toMatch(/ovis-pty-sidecar-linux-x64 .*ovis-acp-keeper-linux-x64 .*SHA256SUMS/);
    expect(result.uploads[0]).not.toContain(".json");
    expect(result.uploads[0]).not.toContain("ovis-launcher");
    expect(result.uploads[1]).toMatch(/ovis-acp-keeper\.json --clobber$/);
    expect(result.uploads[2]).toMatch(/ovis-pty-sidecar\.json$/);
  });

  it("attaches the launchers, Windows' included, only to a release with their own signed companion", () => {
    const result = attach("ovis-acp-keeper-server.json\novis-launcher-server.json", "good", true);
    expect(result.code, result.stderr).toBe(0);
    expect(result.uploads).toHaveLength(4);
    expect(result.uploads[0]).toMatch(/ovis-acp-keeper-linux-x64 .*ovis-launcher-windows-x64\.exe .*SHA256SUMS --clobber$/);
    expect(result.uploads[2]).toMatch(/ovis-launcher\.json --clobber$/);
    expect(result.uploads[3]).toMatch(/ovis-pty-sidecar\.json$/);
  });

  it("never repairs a launcher whose companion is missing from the release", () => {
    const result = attach("ovis-acp-keeper-server.json\novis-launcher-linux-x64", "good");
    expect(result.code).not.toBe(0);
    expect(result.uploads).toEqual([]);
  });
});

describe("crateTree", () => {
  it("refuses crate sources that differ from HEAD", () => {
    const repo = mkdtempSync(join(tmpdir(), "ovis-pty-sidecar-git-"));
    try {
      const git = (...args: string[]) => expect(Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo }).exitCode).toBe(0);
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
      expect(crateTree(repo, ACP_KEEPER.crate)).toEqual({ error: expect.stringContaining("not a git checkout") });
      mkdirSync(join(repo, "crates/acp-keeper/src"), { recursive: true });
      writeFileSync(join(repo, "crates/acp-keeper/src/main.rs"), "fn main() {}\n");
      git("add", "crates/acp-keeper");
      git("commit", "-qm", "keeper");
      expect("tree" in crateTree(repo, ACP_KEEPER.crate)).toBe(true);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });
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
