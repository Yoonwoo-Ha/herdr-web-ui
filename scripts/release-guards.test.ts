import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { check, DEPLOYED_FILE, gatesAt, siteFileProblems, WORKER_SOURCES, workerFingerprint, workerProblems } from "./release-guards.ts";
import { ARTIFACT_KINDS, gateProblems, GATES_FILE, readArtifactKinds, readGates, treeGateProblems } from "./release-gates.ts";

const made: string[] = [];
const ID = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"];
const run = (dir: string, ...args: string[]): void => {
  const result = spawnSync("git", ["-C", dir, ...ID, ...args], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
};
afterEach(() => { for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe("workerProblems", () => {
  it("passes the recorded deploy and tells how to deploy and record any other source", () => {
    const current = workerFingerprint(["worker", "schema"]);
    expect(workerProblems(current, current)).toEqual([]);
    expect(workerFingerprint(["worker", "schema\r\n"])).toBe(workerFingerprint(["worker", "schema\n"]));
    expect(workerProblems(workerFingerprint(["worker", "schema with attachLimit"]), current)[0]).toContain("bun scripts/release-guards.ts --worker-deployed");
    expect(workerProblems(current, undefined)).toHaveLength(1);
  });

  it("keeps the fingerprint when the sources move, and changes it for any other edit", () => {
    const worker = (from: string, body = "export default { fetch };") => `import { schema } from "${from}telemetry.ts";\nimport type { T } from '${from}telemetry.ts';\nconst late = await import("${from}telemetry.ts");\n${body}\n`;
    const before = workerFingerprint([worker("../shared/"), "export const schema = 1;"]);
    expect(workerFingerprint([worker("../../packages/protocol/"), "export const schema = 1;"])).toBe(before);
    expect(workerFingerprint([worker("./"), "export const schema = 1;"])).toBe(before);
    // a changed line of the Worker or of the pinned schema file
    expect(workerFingerprint([worker("../shared/", "export default { fetch, scheduled };"), "export const schema = 1;"])).not.toBe(before);
    expect(workerFingerprint([worker("../shared/"), "export const schema = 2;"])).not.toBe(before);
    // an import of a different file, wherever it sits
    expect(workerFingerprint([worker("../packages/protocol/").replace('"../packages/protocol/telemetry.ts"', '"../packages/protocol/telemetry-v2.ts"'), "export const schema = 1;"])).not.toBe(before);
    // import-looking text inside a string is what the Worker answers, not an import
    const answers = (path: string) => `export default { fetch: () => new Response(\`import("${path}schema.ts")\`) };\n`;
    expect(workerFingerprint([answers("./old/"), "s"])).not.toBe(workerFingerprint([answers("./new/"), "s"]));
    // a package import is code, not a place: it is kept as written
    expect(workerFingerprint([worker("../packages/protocol/").replace('"../packages/protocol/telemetry.ts"', '"telemetry.ts"'), "export const schema = 1;"])).not.toBe(before);
  });
});

describe("siteFileProblems", () => {
  const link = (name: string) => `/${name} https://github.com/ovis-sh/ovis/releases/latest/download/${name} 302\n`;
  const tree = (redirects: string | null) => (path: string) =>
    ({ "ovis-site/_redirects": redirects, ".github/workflows/release.yml": "server_files=(ovis-server-linux-x64 ovis-server-windows-x64.exe)" })[path] ?? null;

  it("refuses a release without a file that ovis.sh hands out of the latest one, naming each once", () => {
    const [problem, ...rest] = siteFileProblems(tree(link("Ovis-mac-arm64.dmg") + link("ovis-server-linux-x64") + link("Ovis-win-x64.exe") + "/Ovis.exe https://github.com/ovis-sh/ovis/releases/latest/download/Ovis-win-x64.exe 302\n"));
    expect(rest).toEqual([]);
    expect(problem).toContain("hands out Ovis-mac-arm64.dmg, Ovis-win-x64.exe of");
  });

  it("passes a site that hands out only what the release attaches, a page, or nothing", () => {
    expect(siteFileProblems(tree(link("ovis-server-windows-x64.exe")))).toEqual([]);
    expect(siteFileProblems(tree("/Ovis-mac-arm64.dmg / 302\n"))).toEqual([]);
    expect(siteFileProblems(tree(null))).toEqual([]);
  });
});

describe("release gates", () => {
  const gate = { id: "G-1", what: "The host half ships with the web half.", when: { path: "host.ts", contains: "SENDS_X" }, requires: [{ path: "web.ts", contains: "handlesX" }, { path: "notice.tsx", contains: "X notice" }] };
  const tree = (files: Record<string, string>) => (path: string) => files[path] ?? null;

  it("fails a tree with the host half and not the web half, naming what is missing", () => {
    const problems = gateProblems(tree({ "host.ts": "export const SENDS_X = 1;", "web.ts": "function handlesX() {}" }), [gate]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("Release gate G-1");
    expect(problems[0]).toContain('notice.tsx lacks "X notice"');
    expect(problems[0]).not.toContain("web.ts lacks");
  });

  it("passes both halves, and a tree without the host half", () => {
    expect(gateProblems(tree({ "host.ts": "SENDS_X", "web.ts": "handlesX", "notice.tsx": "X notice" }), [gate])).toEqual([]);
    expect(gateProblems(tree({ "web.ts": "nothing" }), [gate])).toEqual([]);
  });

  it("lets main hold a pending gate's first half before the rest lands, and still refuses it for a release", () => {
    const pending = { ...gate, pending: { issue: 1, until: "2026-12-20" } };
    const firstHalf = tree({ "host.ts": "SENDS_X" });
    expect(treeGateProblems(firstHalf, [pending], "2026-12-11")).toEqual([]);
    expect(gateProblems(firstHalf, [pending]).join("\n")).toContain("Release gate G-1");
    // a gate without it is held on main as before
    expect(treeGateProblems(firstHalf, [gate], "2026-12-11").join("\n")).toContain("Release gate G-1");
  });

  it("ends a pending gate on its date, at most 30 days ahead, and takes only an issue and a date", () => {
    const pending = (until: string) => ({ ...gate, pending: { issue: 1, until } });
    const firstHalf = tree({ "host.ts": "SENDS_X" });
    expect(treeGateProblems(firstHalf, [pending("2026-12-11")], "2026-12-11")).toEqual([]);
    expect(treeGateProblems(firstHalf, [pending("2026-12-10")], "2026-12-11").join("\n")).toContain("ran out after 2026-12-10");
    expect(treeGateProblems(firstHalf, [pending("2027-01-10")], "2026-12-11")).toEqual([]);
    expect(treeGateProblems(firstHalf, [pending("2027-01-11")], "2026-12-11").join("\n")).toContain("more than 30 days ahead");
    for (const mark of ["#1", "", { issue: 0, until: "2026-12-20" }, { issue: "1", until: "2026-12-20" }, { issue: 1, until: "2026-02-30" }, { issue: 1, until: "soon" }, { issue: 1, until: "2026-12-20", note: "x" }]) {
      expect(() => readGates(JSON.stringify({ gates: [{ ...gate, pending: mark }] }))).toThrow("pending mark");
    }
  });

  it("takes applies only as a non-empty list of known kinds, each once", () => {
    expect(readGates(JSON.stringify({ gates: [{ ...gate, applies: ["host", "mobile"] }] }))[0]!.applies).toEqual(["host", "mobile"]);
    expect(readGates(JSON.stringify({ gates: [gate] }))[0]!.applies).toBeUndefined();
    for (const applies of [[], ["web"], ["host", "host"], "host", ["Host"], [1]]) {
      expect(() => readGates(JSON.stringify({ gates: [{ ...gate, applies }] }))).toThrow("applies");
    }
  });

  it("holds on this tree, and refuses a gate file without its halves", () => {
    const root = join(import.meta.dir, "..");
    const gates = readGates(readFileSync(join(root, GATES_FILE), "utf8"));
    expect(gates.map((entry) => entry.id)).toContain("E-08");
    const read = (path: string) => { try { return readFileSync(join(root, path), "utf8"); } catch { return null; } };
    expect(treeGateProblems(read, gates)).toEqual([]);
    for (const entry of gates) {
      expect(read(entry.when.path)?.includes(entry.when.contains)).toBe(true);
      // a pending gate is pending only while its rest is missing: the pull request that lands it drops the mark
      if (entry.pending !== undefined) {
        expect(gateProblems(read, [entry])).not.toEqual([]);
        continue;
      }
      // each required half on its own: the gate fails when that one marker is gone
      for (const half of entry.requires) {
        const without = (path: string) => (path === half.path ? (read(path) ?? "").replaceAll(half.contains, "") : read(path));
        expect(gateProblems(without, [entry]).join("\n")).toContain(`${half.path} lacks`);
      }
    }
    expect(() => readGates(JSON.stringify({ gates: [{ ...gate, requires: [] }] }))).toThrow("at least one requires half");
    expect(() => readGates(JSON.stringify({ gates: [{ ...gate, when: { path: "host.ts", contains: "" } }] }))).toThrow();
  });
});

describe("gatesAt", () => {
  const until = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  const gateFile = (applies?: unknown) => JSON.stringify({ gates: [{ id: "G-1", what: "Host with web.", when: { path: "host.ts", contains: "SENDS" }, requires: [{ path: "web.ts", contains: "handles" }], pending: { issue: 1, until }, ...(applies === undefined ? {} : { applies }) }] });
  const MISSING = `Release gate G-1: Host with web. host.ts holds "SENDS", but web.ts lacks "handles". Land the missing half first (${GATES_FILE}).`;
  /** A repository whose commits are: the first half alone, both halves, and both halves without the gate file. */
  function history(applies?: unknown): { dir: string; firstHalf: string; both: string; noGates: string; commit: (files: Record<string, string | null>) => string } {
    const dir = mkdtempSync(join(tmpdir(), "hwc-gates-at-"));
    made.push(dir);
    const commit = (files: Record<string, string | null>): string => {
      for (const [path, text] of Object.entries(files)) {
        if (text === null) rmSync(join(dir, path));
        else { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); }
      }
      run(dir, "add", "-A");
      run(dir, "commit", "-qm", "next");
      return spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
    };
    run(dir, "init", "-q");
    const firstHalf = commit({ [GATES_FILE]: gateFile(applies), "host.ts": "SENDS", "web.ts": "nothing" });
    const both = commit({ "web.ts": "handles" });
    const noGates = commit({ [GATES_FILE]: null });
    return { dir, firstHalf, both, noGates, commit };
  }

  it("skips a path the commit's tree does not hold, and refuses a path it holds but cannot read", () => {
    const { dir, firstHalf, commit } = history();
    const noRest = commit({ [GATES_FILE]: gateFile(), "web.ts": null });
    const neither = commit({ "host.ts": null });
    expect(gatesAt(dir, noRest, ["host"])).toEqual([MISSING]);
    expect(gatesAt(dir, neither, ["host"])).toEqual([]);
    // a corrupt object: web.ts stays in firstHalf's tree, its blob is gone
    const blob = spawnSync("git", ["-C", dir, "rev-parse", `${firstHalf}:web.ts`], { encoding: "utf8" }).stdout.trim();
    rmSync(join(dir, ".git/objects", blob.slice(0, 2), blob.slice(2)));
    expect(() => gatesAt(dir, firstHalf, ["host"])).toThrow(`web.ts at ${firstHalf}`);
  });

  it("refuses a commit holding a pending gate's first half without its rest, reading every file from that commit", () => {
    const { dir, firstHalf, both } = history();
    expect(gatesAt(dir, firstHalf, ["host"])).toEqual([MISSING]);
    expect(gatesAt(dir, both, ["host"])).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("refuses a gate path that is a symlink in the commit, or under one, which a checkout would follow", () => {
    const { dir, commit } = history();
    // host.ts links to real.ts, which holds the marker: git show would return the link's target path instead
    rmSync(join(dir, "host.ts"));
    symlinkSync("real.ts", join(dir, "host.ts"));
    const linked = commit({ [GATES_FILE]: gateFile(), "real.ts": "SENDS" });
    expect(() => gatesAt(dir, linked, ["host"])).toThrow(`host.ts at ${linked} is a symlink`);
    // lib links to src: lib/host.ts is in no tree, yet a checkout reads src/host.ts through it
    symlinkSync("src", join(dir, "lib"));
    const under = commit({ [GATES_FILE]: gateFile().replace('"host.ts"', '"lib/host.ts"'), "src/host.ts": "SENDS" });
    expect(() => gatesAt(dir, under, ["host"])).toThrow(`lib at ${under} is a symlink`);
  });

  it("blocks every kind with a gate that names none", () => {
    const { dir, firstHalf } = history();
    for (const kind of ARTIFACT_KINDS) expect([kind, gatesAt(dir, firstHalf, [kind])]).toEqual([kind, [MISSING]]);
  });

  it("holds a host-only pending gate to beta, and lets the relay and the site deploy", () => {
    const { dir, firstHalf } = history(["host"]);
    // each workflow's own --artifact list (scripts/release-gates-workflow.test.ts holds them to what the workflow ships)
    const kinds = (file: string): string => /--artifact (\S+)/.exec(readFileSync(join(import.meta.dir, "..", ".github/workflows", file), "utf8"))?.[1] ?? "(none)";
    const blocked = (file: string): boolean => gatesAt(dir, firstHalf, readArtifactKinds(kinds(file))).length > 0;
    expect(["beta.yml", "relay-deploy.yml", "pages.yml", "shell-preview.yml"].map((file) => [file, blocked(file)])).toEqual([
      ["beta.yml", true], ["relay-deploy.yml", false], ["pages.yml", false], ["shell-preview.yml", false],
    ]);
    expect(gatesAt(dir, firstHalf, ["relay", "host"])).toEqual([MISSING]);
  });

  it("refuses a commit without the gate file, and a commit this repository does not have", () => {
    const { dir, noGates } = history(["relay"]);
    expect(() => gatesAt(dir, noGates, ["host"])).toThrow(`${GATES_FILE} is missing`);
    expect(() => gatesAt(dir, "0123456789abcdef0123456789abcdef01234567", ["host"])).toThrow("0123456789abcdef0123456789abcdef01234567");
  });

  it("reads --artifact as known kinds, each once", () => {
    expect(readArtifactKinds("host,mobile")).toEqual(["host", "mobile"]);
    for (const text of ["", "host,", "web", "host,host", "Host"]) expect(() => readArtifactKinds(text)).toThrow("--artifact");
  });

  it("exits 1 with each problem as an error annotation, and 0 with one line when the gates hold", () => {
    const { dir, firstHalf, both, noGates } = history();
    const cli = (...args: string[]) => {
      // the script reads the repository it sits in; GIT_DIR points its git at the fixture's instead
      const result = spawnSync(process.execPath, [join(import.meta.dir, "release-guards.ts"), ...args], { encoding: "utf8", env: { ...process.env, GIT_DIR: join(dir, ".git") } });
      return { code: result.status, out: result.stdout, err: result.stderr };
    };
    expect(cli("--gates-at", firstHalf, "--artifact", "relay")).toMatchObject({ code: 1, err: expect.stringContaining(`::error::${MISSING}`) });
    expect(cli("--gates-at", noGates, "--artifact", "relay")).toMatchObject({ code: 1, err: expect.stringContaining(`::error::${GATES_FILE} is missing`) });
    for (const args of [["--gates-at"], ["--gates-at", both], ["--gates-at", both, "--artifact"], ["--gates-at", both, "--artifact", "web"], ["--gates-at", both, "--artifact", "site", "--artifact", "host"], ["--gates-at", both, "--artifact", "host", "x"]]) {
      expect([args, cli(...args)]).toMatchObject([args, { code: 1, err: expect.stringContaining("::error::") }]);
    }
    const passed = cli("--gates-at", both, "--artifact", "host,relay");
    expect(passed).toMatchObject({ code: 0, err: "" });
    expect(passed.out.trim().split("\n")).toEqual([expect.stringContaining(both)]);
  });
});

describe("check", () => {
  function released(edit: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "hwc-release-"));
    made.push(dir);
    const git = (...args: string[]) => run(dir, ...args);
    const write = (files: Record<string, string>) => {
      for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); }
    };
    const metadata = (version: string) => ({
      "package.json": JSON.stringify({ version, dependencies: { a: "1" } }),
      "herdr-plugin.toml": `version = "${version}"\n`,
      "CHANGELOG.md": `## [Unreleased]\n\n## [${version}]\n\n- Fixed.\n`,
      "release-summaries.json": JSON.stringify({ [version]: Object.fromEntries(["en", "ko", "ja", "zh"].map((language) => [language, { fixed: ["Fixed."] }])) }),
    });
    const worker = { "apps/telemetry/worker.ts": "worker", "packages/protocol/telemetry.ts": "schema", "packages/protocol/telemetry-settings.ts": "settings" };
    write({ ...metadata("1.0.0"), ...worker, "apps/host/index.ts": "a", "apps/web/src/App.tsx": "a",
      [DEPLOYED_FILE]: JSON.stringify({ sha256: workerFingerprint(WORKER_SOURCES.map((path) => worker[path as keyof typeof worker])) }),
      [GATES_FILE]: JSON.stringify({ gates: [] }) });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "1.0.0");
    git("tag", "v1.0.0");
    write(edit);
    git("add", "-A");
    git("commit", "-qm", "next");
    return dir;
  }
  const releasePr = (dir: string) => {
    const files = { "package.json": JSON.stringify({ version: "1.1.0", dependencies: { a: "1" } }), "herdr-plugin.toml": 'version = "1.1.0"\n' };
    for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
    writeFileSync(join(dir, "CHANGELOG.md"), "## [Unreleased]\n\n## [1.1.0]\n\n- New.\n\n## [1.0.0]\n\n- Fixed.\n");
    const summaries = JSON.parse(readFileSync(join(dir, "release-summaries.json"), "utf8")) as Record<string, unknown>;
    writeFileSync(join(dir, "release-summaries.json"), JSON.stringify({ ...summaries, "1.1.0": summaries["1.0.0"] }));
    run(dir, "commit", "-qam", "release");
  };

  it("leaves any tree whose version is already released alone, whatever it changed", () => {
    expect(check(released({ "apps/host/index.ts": "b", "apps/telemetry/worker.ts": "new" }), false)).toEqual({ version: null, problems: [] });
  });

  it("uses origin's release tag names in CI without fetching them into the checkout", () => {
    const origin = released({ "apps/host/index.ts": "second" });
    const dir = released({ "apps/telemetry/worker.ts": "changed" });
    run(dir, "remote", "add", "origin", origin);
    run(dir, "tag", "-d", "v1.0.0");
    expect(check(dir, false, undefined, "origin")).toEqual({ version: null, problems: [] });
    expect(() => run(dir, "show-ref", "--verify", "refs/tags/v1.0.0")).toThrow();

    releasePr(dir);
    run(dir, "tag", "v1.1.0");
    run(origin, "tag", "v1.1.0-beta.1");
    const candidate = check(dir, false, "HEAD^", "origin");
    expect(candidate.version).toBe("1.1.0");
    expect(candidate.problems[0]).toContain("Worker");
    run(origin, "tag", "-a", "v1.1.0", "-m", "released");
    expect(check(dir, false, "HEAD^", "origin")).toEqual({ version: null, problems: [] });
  });

  it("fails closed when the remote tag list is missing or empty even with a local release tag", () => {
    const dir = released({ "apps/host/index.ts": "second" });
    const empty = mkdtempSync(join(tmpdir(), "release-tags-"));
    made.push(empty);
    run(empty, "init", "-q", "--bare");
    run(dir, "remote", "add", "origin", empty);
    expect(() => check(dir, false, undefined, "origin")).toThrow("No release tags");
    run(dir, "remote", "set-url", "origin", join(empty, "missing"));
    expect(() => check(dir, false, undefined, "origin")).toThrow("Could not list release tags");
  });

  it("fails a release whose tree holds a gate's first half without the rest", () => {
    const dir = released({
      [GATES_FILE]: JSON.stringify({ gates: [{ id: "G-1", what: "Host with web.", when: { path: "apps/host/index.ts", contains: "SENDS" }, requires: [{ path: "apps/web/src/App.tsx", contains: "handles" }] }] }),
      "apps/host/index.ts": "SENDS",
    });
    releasePr(dir);
    expect(check(dir, false).problems.join("\n")).toContain("Release gate G-1");
  });

  it("fails a release while a pending gate's rest is missing", () => {
    // a date main's tree check accepts, so only the strict check can refuse the gate
    const until = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const dir = released({
      [GATES_FILE]: JSON.stringify({ gates: [{ id: "G-1", what: "Host with web.", when: { path: "apps/host/index.ts", contains: "SENDS" }, requires: [{ path: "apps/web/src/App.tsx", contains: "handles" }], pending: { issue: 1, until } }] }),
      "apps/host/index.ts": "SENDS",
    });
    releasePr(dir);
    const missing = 'Release gate G-1: Host with web. apps/host/index.ts holds "SENDS", but apps/web/src/App.tsx lacks "handles".';
    for (const publishing of [true, false]) expect([publishing, check(dir, publishing).problems.join("\n")]).toEqual([publishing, expect.stringContaining(missing)]);
  });

  it("fails a release for a gate whatever kinds it applies to: a release ships every kind", () => {
    for (const applies of [["relay"], ["site"], ["host", "mobile"]]) {
      const dir = released({
        [GATES_FILE]: JSON.stringify({ gates: [{ id: "G-1", what: "Host with web.", when: { path: "apps/host/index.ts", contains: "SENDS" }, requires: [{ path: "apps/web/src/App.tsx", contains: "handles" }], applies }] }),
        "apps/host/index.ts": "SENDS",
      });
      releasePr(dir);
      for (const publishing of [true, false]) expect([applies, publishing, check(dir, publishing).problems.join("\n")]).toEqual([applies, publishing, expect.stringContaining('apps/web/src/App.tsx lacks "handles"')]);
    }
  });

  it("fails a release candidate without the gate file, and checks a release's gates", async () => {
    const dir = released({ "apps/web/src/App.tsx": "b" });
    releasePr(dir);
    rmSync(join(dir, GATES_FILE));
    expect(() => check(dir, true)).toThrow(`${GATES_FILE} is missing`);
    expect(check(dir, false).problems.join("\n")).not.toContain("Release gate");
    writeFileSync(join(dir, GATES_FILE), JSON.stringify({ gates: [{ id: "G-2", what: "Host with web.", when: { path: "apps/web/src/App.tsx", contains: "b" }, requires: [{ path: "apps/host/index.ts", contains: "handles" }] }] }));
    run(dir, "add", "-A");
    run(dir, "commit", "-qm", "gates");
    expect(check(dir, true).problems.join("\n")).toContain("Release gate G-2");
  });

  it("passes a release PR that changed only the client", () => {
    const dir = released({ "apps/web/src/App.tsx": "b" });
    releasePr(dir);
    expect(check(dir, false)).toEqual({ version: "1.1.0", problems: [] });
  });

  it("passes a change merged after the release PR, which the Release run checks instead", () => {
    const dir = released({ "apps/host/index.ts": "b" });
    releasePr(dir);
    expect(check(dir, false, "HEAD^1").version).toBe("1.1.0");
    writeFileSync(join(dir, "apps/telemetry/worker.ts"), "worker with a new field");
    run(dir, "commit", "-qam", "feature");
    expect(check(dir, false, "HEAD^1")).toEqual({ version: null, problems: [] });
    const deploy = expect.stringContaining("apps/telemetry/worker.ts or packages/protocol/telemetry.ts or packages/protocol/telemetry-settings.ts changed");
    expect(check(dir, false, "0000000000000000000000000000000000000000").problems).toEqual([deploy]);
    expect(check(dir, true).problems).toEqual([deploy]);
  });

  it("fails a release whose Worker changed without a recorded deploy, and one without patch notes", () => {
    const dir = released({ "apps/telemetry/worker.ts": "worker with a new field" });
    releasePr(dir);
    const { problems } = check(dir, false);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toStartWith("apps/telemetry/worker.ts or packages/protocol/telemetry.ts or packages/protocol/telemetry-settings.ts changed");
    writeFileSync(join(dir, "release-summaries.json"), "{}");
    expect(check(dir, false).problems[0]).toContain("release-summaries.json must tell this version in: en, ko, ja, zh.");
  });
});
