import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { repo } from "../source-scan.ts";
import { exceptProject, type FlagRecord, isSolution, parseRecord, problems, RECORD, reached, recordText, WRITE, writeRecord } from "./tsconfig-flags.ts";

// The rule and its writer are in scripts/guards/tsconfig-flags.ts. This holds the record to what the writer writes, to
// the projects' flags, and to the base commit's exceptions, so a change cannot turn a flag off and list it in one go.

const readRecord = (root: string): FlagRecord => parseRecord(readFileSync(join(root, RECORD), "utf8"));

/** The record's exceptions, one `<project> <flag>` each, and one `<tsconfig> notRun` per tsconfig typecheck does not reach. */
const exceptions = (record: FlagRecord): string[] => [
  ...record.withoutExactOptionalPropertyTypes.map((project) => `${project} exactOptionalPropertyTypes`),
  // a lasting exception is the same exception with its reason: moving an entry here is no growth, a new one is
  ...Object.keys(record.exceptions ?? {}).map((project) => `${project} exactOptionalPropertyTypes`),
  ...Object.entries(record.withoutOtherFlags).flatMap(([project, { flags }]) => flags.map((flag) => `${project} ${flag}`)),
  ...Object.keys(record.notRun).map((file) => `${file} notRun`),
];

type Git = (...args: string[]) => { status: number | null; stdout: string; stderr: string };
const gitAt = (cwd: string): Git => (...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const realGit = gitAt(repo);

// The exceptions the record was introduced with; a base commit without the record holds it to these.
const INTRODUCED = [
  "apps/tui/tsconfig.json exactOptionalPropertyTypes",
  "apps/web/tsconfig.web.json exactOptionalPropertyTypes",
  "packages/crypto/vendor/paseo-e2ee/tsconfig.json exactOptionalPropertyTypes",
  "packages/tsconfig.bun.json exactOptionalPropertyTypes",
  "packages/tsconfig.web.json exactOptionalPropertyTypes",
  "tsconfig.json exactOptionalPropertyTypes",
  "tsconfig.server.json exactOptionalPropertyTypes",
  "tsconfig.tools.json exactOptionalPropertyTypes",
  "packages/crypto/vendor/paseo-e2ee/tsconfig.json noUncheckedIndexedAccess",
  "packages/crypto/vendor/paseo-e2ee/tsconfig.json verbatimModuleSyntax",
  "apps/desktop/tsconfig.json notRun",
];

/**
 * The exceptions of the base commit: RATCHET_BASE when set, else the merge base with origin/main. A RATCHET_BASE that is
 * not a commit here, or a base it cannot read, fails. With neither (a one-commit checkout, as release-validate.yml's),
 * there is none and the record compares with nothing, as the ratchets of scripts/conventions.test.ts do.
 */
function baseAccepted(env: Record<string, string | undefined> = process.env, git: Git = realGit): Set<string> | null {
  const found = base(env, git);
  if (found === null) return null;
  return found.record === null ? new Set(INTRODUCED) : new Set(exceptions(found.record));
}

/** The base commit as baseAccepted finds it, with its record (null when it has none); null with no base at all. */
function base(env: Record<string, string | undefined> = process.env, git: Git = realGit): { at: string; record: FlagRecord | null } | null {
  const named = env["RATCHET_BASE"];
  let at: string | null = null;
  if (named) {
    if (git("cat-file", "-e", `${named}^{commit}`).status !== 0) throw new Error(`RATCHET_BASE ${named} is not a commit in this checkout: fetch it first`);
    at = named;
  } else {
    const found = git("merge-base", "HEAD", "origin/main");
    if (found.status === 0) at = found.stdout.trim();
  }
  if (at === null) {
    if (env["CI"]) console.log("No base for the ratchets here (no RATCHET_BASE, no origin/main): they compare with nothing.");
    return null;
  }
  const listed = git("ls-tree", "--name-only", at, "--", RECORD);
  if (listed.status !== 0) throw new Error(`git ls-tree ${at} failed: ${listed.stderr}`);
  if (listed.stdout.trim() === "") return { at, record: null };
  const shown = git("show", `${at}:${RECORD}`);
  if (shown.status !== 0) throw new Error(`git show ${at}:${RECORD} failed: ${shown.stderr}`);
  return { at, record: parseRecord(shown.stdout) };
}

/** The files this checkout changes against `at`: committed since, staged, edited, and new ones git does not ignore. */
function changedSince(at: string, git: Git = realGit): Set<string> {
  const diffed = git("diff", "--name-only", at);
  const added = git("ls-files", "--others", "--exclude-standard");
  if (diffed.status !== 0 || added.status !== 0) throw new Error(`git could not list the files changed since ${at}: ${diffed.stderr}${added.stderr}`);
  return new Set([...diffed.stdout.split("\n"), ...added.stdout.split("\n")].filter((file) => file !== ""));
}

/**
 * The exceptions in `record` that are new against `before`'s, or whose reason or decision changed, while the change does
 * not add or edit the decision file they name: an exception is the decision's, so neither comes without the other.
 */
const unbacked = (record: FlagRecord, before: FlagRecord | null, changed: ReadonlySet<string>): string[] =>
  Object.entries(record.exceptions).filter(([project, { reason, decision }]) => {
    const was = before?.exceptions[project];
    return (was === undefined || was.reason !== reason || was.decision !== decision) && !changed.has(decision);
  }).map(([project, { decision }]) => `${project}'s exception in ${RECORD} is new or changed, but ${decision} is not added or edited in the same change: record the decision there (docs/decisions/README.md).`);

/** The exceptions `record` lists that the base did not. */
const grown = (record: FlagRecord, before: ReadonlySet<string>): string[] => exceptions(record).filter((entry) => !before.has(entry));

describe("the typecheck projects' compiler flags", () => {
  it(`are on in every project, but for what ${RECORD} lists`, () => {
    const projects = reached(repo).filter((file) => !isSolution(repo, file));
    // the read found the projects the build and the two checks name, the leaves' own included
    for (const project of ["tsconfig.json", "tsconfig.tools.json", "tsconfig.server.json", "packages/protocol/tsconfig.bun.json"]) expect(projects).toContain(project);
    expect(problems(repo, readFileSync(join(repo, RECORD), "utf8"))).toEqual([]);
  });

  it("list no exception the base commit did not, or the ones the record was introduced with", () => {
    const before = baseAccepted();
    if (before === null) return;
    expect(grown(readRecord(repo), before), `${RECORD} lists exceptions the base did not: turn the flag on, or check the tsconfig from scripts/typecheck.ts, instead; the list only shrinks`).toEqual([]);
  });

  it("back each new or changed lasting exception with its decision file, added or edited in the same change", () => {
    const found = base();
    if (found === null) return;
    expect(unbacked(readRecord(repo), found.record, changedSince(found.at))).toEqual([]);
  });

  it("refuse a lasting exception made or reworded without its decision file in the change", () => {
    const DECISION = "docs/decisions/0001-a-exception.md";
    const listed: FlagRecord = { withoutExactOptionalPropertyTypes: ["a/tsconfig.json"], exceptions: {}, withoutOtherFlags: {}, notRun: {} };
    const excepted: FlagRecord = { ...listed, withoutExactOptionalPropertyTypes: [], exceptions: { "a/tsconfig.json": { reason: "r", decision: DECISION } } };
    const refused = [`a/tsconfig.json's exception in ${RECORD} is new or changed, but ${DECISION} is not added or edited in the same change: record the decision there (docs/decisions/README.md).`];
    // a transitional entry moved into exceptions: only with its decision file
    expect(unbacked(excepted, listed, new Set())).toEqual(refused);
    expect(unbacked(excepted, listed, new Set([DECISION]))).toEqual([]);
    // a reason reworded by hand: only with its decision file edited too
    const reworded: FlagRecord = { ...excepted, exceptions: { "a/tsconfig.json": { reason: "r, reworded", decision: DECISION } } };
    expect(unbacked(reworded, excepted, new Set())).toEqual(refused);
    expect(unbacked(reworded, excepted, new Set([DECISION]))).toEqual([]);
    // the same exception, untouched, needs nothing
    expect(unbacked(excepted, excepted, new Set())).toEqual([]);
  });

  it("read a real base commit without the record as the introduction, and one with it as its exceptions", () => {
    // built in a repository of its own: CI's checkout is one commit deep, so no commit of this one is sure to predate the record
    const root = mkdtempSync(join(tmpdir(), "ovis-tsconfig-flags-base-"));
    try {
      const git = gitAt(root);
      const commit = (files: Record<string, string>): string => {
        for (const [file, text] of Object.entries(files)) {
          mkdirSync(dirname(join(root, file)), { recursive: true });
          writeFileSync(join(root, file), text);
        }
        git("add", "-A");
        git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "c");
        return git("rev-parse", "HEAD").stdout.trim();
      };
      expect(git("init", "-q").status).toBe(0);
      const before = commit({ "tsconfig.json": "{}\n" });
      const after = commit({ [RECORD]: JSON.stringify({ withoutExactOptionalPropertyTypes: ["tsconfig.json"], withoutOtherFlags: {}, notRun: {} }) });
      expect(baseAccepted({ RATCHET_BASE: before }, git)).toEqual(new Set(INTRODUCED));
      expect(baseAccepted({ RATCHET_BASE: after }, git)).toEqual(new Set(["tsconfig.json exactOptionalPropertyTypes"]));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("have no base with neither RATCHET_BASE nor origin/main, and fail a base they cannot read", () => {
    const answer = (over: Record<string, { status: number; stdout?: string }>): Git => (...args) => ({ stdout: "", stderr: "failed", ...over[args[0]!] ?? { status: 0 } });
    const base = { RATCHET_BASE: "abc" };
    const seen = { withoutExactOptionalPropertyTypes: ["a/tsconfig.json"], exceptions: {}, withoutOtherFlags: { "b/tsconfig.json": { flags: ["strict"], why: "r" } }, notRun: { "d/tsconfig.json": "r" } };
    expect(baseAccepted({}, answer({ "merge-base": { status: 1 } }))).toBeNull();
    expect(() => baseAccepted(base, answer({ "cat-file": { status: 1 } }))).toThrow("RATCHET_BASE abc is not a commit");
    expect(baseAccepted(base, answer({ "ls-tree": { status: 0, stdout: "" } }))).toEqual(new Set(INTRODUCED));
    expect(() => baseAccepted(base, answer({ "ls-tree": { status: 128 } }))).toThrow("git ls-tree abc failed");
    expect(() => baseAccepted(base, answer({ "ls-tree": { status: 0, stdout: RECORD }, show: { status: 128 } }))).toThrow(`git show abc:${RECORD} failed`);
    const readable = baseAccepted(base, answer({ "ls-tree": { status: 0, stdout: RECORD }, show: { status: 0, stdout: JSON.stringify(seen) } }));
    if (readable === null) throw new Error("a readable base has a record to compare with");
    expect(readable).toEqual(new Set(["a/tsconfig.json exactOptionalPropertyTypes", "b/tsconfig.json strict", "d/tsconfig.json notRun"]));
    expect(grown(seen, readable)).toEqual([]);
    // the round 1 hole: a flag turned off and listed in the same change
    expect(grown({ ...seen, withoutExactOptionalPropertyTypes: ["a/tsconfig.json", "c/tsconfig.json"] }, readable)).toEqual(["c/tsconfig.json exactOptionalPropertyTypes"]);
    expect(grown({ ...seen, withoutOtherFlags: { "b/tsconfig.json": { flags: ["strict", "verbatimModuleSyntax"], why: "r" } } }, readable)).toEqual(["b/tsconfig.json verbatimModuleSyntax"]);
    // the round 2 hole: a project dropped from typecheck and put under notRun
    expect(grown({ ...seen, notRun: { ...seen.notRun, "e/tsconfig.json": "" } }, readable)).toEqual(["e/tsconfig.json notRun"]);
    // a listed project made a lasting exception is no growth; a new exception is
    const backed = { reason: "r", decision: "docs/decisions/0001-r.md" };
    expect(grown({ ...seen, withoutExactOptionalPropertyTypes: [], exceptions: { "a/tsconfig.json": backed } }, readable)).toEqual([]);
    expect(grown({ ...seen, exceptions: { "c/tsconfig.json": backed } }, readable)).toEqual(["c/tsconfig.json exactOptionalPropertyTypes"]);
  });

  describe("on a planted checkout", () => {
    const FILES: Record<string, string> = {
      "scripts/declarations.ts": 'export const DECLARATION_BUILD = ["-b", "tsconfig.build.json"];\nexport const TYPECHECK_PROJECTS = [["tsconfig.json", "base"]];\n',
      "scripts/typecheck.ts": 'await run(DECLARATION_BUILD);\nfor (const [project] of TYPECHECK_PROJECTS) await run(["-p", project]);\n',
      // JSONC, as tsc reads it: a comment and a trailing comma
      "tsconfig.json": '// the base\n{ "compilerOptions": { "strict": true, "noUncheckedIndexedAccess": true, "verbatimModuleSyntax": true, }, "include": ["a", "b"] }\n',
      "tsconfig.build.json": '{ "files": [], "references": [{ "path": "./a" }, { "path": "./b/tsconfig.b.json" }] }\n',
      "a/tsconfig.json": '{ "extends": "../tsconfig.json", "compilerOptions": { "exactOptionalPropertyTypes": true }, "include": ["."] }\n',
      "b/tsconfig.b.json": '{ "extends": "../tsconfig", "include": ["."] }\n',
      "stray/tsconfig.json": "{}\n",
      // named like a tsconfig, but not one: this guard's own record
      [RECORD]: "{}\n",
      ".github/workflows/stray.yml": "jobs:\n  check:\n    steps:\n      - working-directory: stray\n        run: tsc -p .\n",
      ".github/workflows/other.yml": "jobs:\n  check:\n    steps:\n      - run: echo\n",
    };
    const CLEAN: FlagRecord = {
      withoutExactOptionalPropertyTypes: ["b/tsconfig.b.json", "tsconfig.json"],
      exceptions: {},
      withoutOtherFlags: {},
      notRun: { "stray/tsconfig.json": "Checked by its own job in .github/workflows/stray.yml." },
    };
    const MISMATCH = `${RECORD} is not what \`${WRITE}\` writes from it: run that and commit the result (it drops the entries that are no longer true and adds none).`;
    /** `files` with `record` written as the record, all in the Git index of a checkout of their own that `use` reads. */
    const inCheckout = <T>(files: Record<string, string>, record: FlagRecord, use: (root: string) => T): T => {
      const root = mkdtempSync(join(tmpdir(), "ovis-tsconfig-flags-"));
      try {
        for (const [file, text] of Object.entries({ ...files, [RECORD]: recordText(record) })) {
          mkdirSync(join(root, dirname(file)), { recursive: true });
          writeFileSync(join(root, file), text);
        }
        expect(spawnSync("git", ["init", "-q"], { cwd: root }).status).toBe(0);
        expect(spawnSync("git", ["add", "-A"], { cwd: root }).status).toBe(0);
        return use(root);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    };
    const planted = (files: Record<string, string>, record: FlagRecord): string[] => inCheckout(files, record, (root) => problems(root, readFileSync(join(root, RECORD), "utf8")));
    /** The record the writer leaves, whether it changed it, and what the guard then says. */
    const afterWrite = (files: Record<string, string>, record: FlagRecord): { changed: boolean; record: FlagRecord; problems: string[] } =>
      inCheckout(files, record, (root) => {
        const changed = writeRecord(root);
        return { changed, record: readRecord(root), problems: problems(root, readFileSync(join(root, RECORD), "utf8")) };
      });

    it("passes as recorded, its extends chains and references followed", () => {
      expect(planted(FILES, CLEAN)).toEqual([]);
    });

    it("refuses a hand-added entry, which the writer drops", () => {
      for (const added of ["a/tsconfig.json", "gone/tsconfig.json"]) {
        const record = { ...CLEAN, withoutExactOptionalPropertyTypes: [...CLEAN.withoutExactOptionalPropertyTypes, added] };
        expect(planted(FILES, record)).toEqual([MISMATCH]);
        expect(afterWrite(FILES, record)).toEqual({ changed: true, record: CLEAN, problems: [] });
      }
    });

    it("refuses a record not written as the writer writes it: unsorted, or formatted otherwise", () => {
      const unsorted = { ...CLEAN, withoutExactOptionalPropertyTypes: [...CLEAN.withoutExactOptionalPropertyTypes].reverse() };
      expect(planted(FILES, unsorted)).toEqual([MISMATCH]);
      expect(afterWrite(FILES, unsorted)).toEqual({ changed: true, record: CLEAN, problems: [] });
      const spaced = inCheckout(FILES, CLEAN, (root) => problems(root, JSON.stringify(CLEAN)));
      expect(spaced).toEqual([MISMATCH]);
    });

    it("drops a deleted project's entry when written, and then passes", () => {
      const deleted = { ...Object.fromEntries(Object.entries(FILES).filter(([file]) => file !== "b/tsconfig.b.json")), "tsconfig.build.json": '{ "files": [], "references": [{ "path": "./a" }] }\n' };
      expect(planted(deleted, CLEAN)).toEqual([MISMATCH]);
      expect(afterWrite(deleted, CLEAN)).toEqual({ changed: true, record: { ...CLEAN, withoutExactOptionalPropertyTypes: ["tsconfig.json"] }, problems: [] });
    });

    it("drops a project that gained the flag when written, and a notRun tsconfig typecheck now reaches", () => {
      const gained = { ...FILES, "b/tsconfig.b.json": '{ "extends": "../tsconfig", "compilerOptions": { "exactOptionalPropertyTypes": true }, "include": ["."] }\n' };
      expect(planted(gained, CLEAN)).toEqual([MISMATCH]);
      expect(afterWrite(gained, CLEAN)).toEqual({ changed: true, record: { ...CLEAN, withoutExactOptionalPropertyTypes: ["tsconfig.json"] }, problems: [] });
      const reachedNow = { ...FILES, "tsconfig.build.json": '{ "files": [], "references": [{ "path": "./a" }, { "path": "./b/tsconfig.b.json" }, { "path": "./stray" }] }\n', "stray/tsconfig.json": '{ "extends": "../a/tsconfig.json" }\n' };
      expect(afterWrite(reachedNow, CLEAN)).toEqual({ changed: true, record: { ...CLEAN, notRun: {} }, problems: [] });
    });

    it("writes nothing when run twice, or on a record already written", () => {
      const stale = { ...CLEAN, withoutExactOptionalPropertyTypes: ["a/tsconfig.json", ...CLEAN.withoutExactOptionalPropertyTypes] };
      inCheckout(FILES, stale, (root) => {
        expect(writeRecord(root)).toBe(true);
        const once = readFileSync(join(root, RECORD), "utf8");
        expect(writeRecord(root)).toBe(false);
        expect(readFileSync(join(root, RECORD), "utf8")).toBe(once);
      });
      expect(afterWrite(FILES, CLEAN)).toEqual({ changed: false, record: CLEAN, problems: [] });
    });

    it("reads the projects typecheck runs from its own lists, however they are quoted, and keeps their entries", () => {
      // the review's case: a text scan for double-quoted paths missed the root project and dropped its exception
      const quoted = { ...FILES, "scripts/declarations.ts": "export const DECLARATION_BUILD = ['-b', 'tsconfig.build.json'];\nexport const TYPECHECK_PROJECTS = [['tsconfig.json', 'base']];\n" };
      expect(planted(quoted, CLEAN)).toEqual([]);
      expect(afterWrite(quoted, CLEAN)).toEqual({ changed: false, record: CLEAN, problems: [] });
    });

    it("refuses to write while a listed project exists but typecheck does not check it, and leaves the record", () => {
      const unchecked = `stray/tsconfig.json is listed in ${RECORD} and exists, but bun run typecheck does not check it as a project: check it from scripts/declarations.ts or tsconfig.build.json, or delete it; the writer drops no entry it cannot see checked.`;
      const listed = { ...CLEAN, withoutExactOptionalPropertyTypes: [...CLEAN.withoutExactOptionalPropertyTypes, "stray/tsconfig.json"] };
      expect(planted(FILES, listed)).toEqual([unchecked]);
      inCheckout(FILES, listed, (root) => {
        expect(() => writeRecord(root)).toThrow(unchecked);
        expect(readFileSync(join(root, RECORD), "utf8")).toBe(recordText(listed));
      });
    });

    it("refuses to write when a config typecheck runs is missing or is not a tsconfig, and leaves a record it would prune", () => {
      // a/tsconfig.json has the flag on: a writer that read on would drop this entry
      const prunable = { ...CLEAN, withoutExactOptionalPropertyTypes: ["a/tsconfig.json", ...CLEAN.withoutExactOptionalPropertyTypes] };
      const reshaped = (lists: string): Record<string, string> => ({ ...FILES, "a/tsconfig.json": `{ "extends": "../tsconfig.json", "compilerOptions": { "exactOptionalPropertyTypes": true }, ${lists} }\n` });
      const named = (project: string): Record<string, string> => ({ ...FILES, "scripts/declarations.ts": `export const DECLARATION_BUILD = ["-b", "tsconfig.build.json"];\nexport const TYPECHECK_PROJECTS = [["tsconfig.json", "base"], ["${project}", "more"]];\n` });
      for (const [files, thrown] of [
        [named("missing/tsconfig.json"), "ENOENT"],
        [{ ...named("odd/tsconfig.json"), "odd/tsconfig.json": '{ "references": ["./a"] }\n' }, "odd/tsconfig.json: references is not a list of { path }"],
        [{ ...FILES, "scripts/declarations.ts": 'export const DECLARATION_BUILD = ["-b", "tsconfig.build.json"];\n' }, "exports no DECLARATION_BUILD and TYPECHECK_PROJECTS"],
        // the round 2 review's case: an include that is not a list made a/tsconfig.json a checked project, and its entry went
        [reshaped('"include": 42'), "a/tsconfig.json: include is not a list of paths"],
        [reshaped('"files": ["x.ts", 1]'), "a/tsconfig.json: files is not a list of paths"],
        [reshaped('"include": ["."], "exclude": "dist"'), "a/tsconfig.json: exclude is not a list of paths"],
      ] as const) {
        inCheckout(files, prunable, (root) => {
          expect(() => writeRecord(root)).toThrow(thrown);
          expect(readFileSync(join(root, RECORD), "utf8")).toBe(recordText(prunable));
        });
      }
    });

    it("drops a notRun entry whose file is on disk but not in the Git index, as a clean checkout would", () => {
      const unindex = (root: string, ignore: boolean): void => {
        if (ignore) writeFileSync(join(root, ".gitignore"), "stray/\n");
        expect(spawnSync("git", ["rm", "-q", "--cached", "stray/tsconfig.json"], { cwd: root }).status).toBe(0);
      };
      inCheckout(FILES, CLEAN, (root) => {
        unindex(root, true);
        expect(writeRecord(root)).toBe(true);
        expect(readRecord(root)).toEqual({ ...CLEAN, notRun: {} });
        expect(problems(root, readFileSync(join(root, RECORD), "utf8"))).toEqual([]);
      });
      // untracked but not ignored: dropped too, and the guard asks for it to be checked or listed once it is tracked
      inCheckout(FILES, CLEAN, (root) => {
        unindex(root, false);
        expect(writeRecord(root)).toBe(true);
        expect(readRecord(root)).toEqual({ ...CLEAN, notRun: {} });
      });
    });

    it("leaves the record's bytes and no temporary file when the write fails", () => {
      const prunable = { ...CLEAN, withoutExactOptionalPropertyTypes: ["a/tsconfig.json", ...CLEAN.withoutExactOptionalPropertyTypes] };
      inCheckout(FILES, prunable, (root) => {
        const failing = (): void => {
          throw Object.assign(new Error("planted rename failure"), { code: "EIO" });
        };
        expect(() => writeRecord(root, failing)).toThrow("planted rename failure");
        expect(readFileSync(join(root, RECORD), "utf8")).toBe(recordText(prunable));
        expect(readdirSync(dirname(join(root, RECORD)))).toEqual([basename(RECORD)]);
      });
    });

    it("refuses a hand-removed entry that still lacks the flag, which the writer does not add back", () => {
      expect(planted(FILES, { ...CLEAN, withoutExactOptionalPropertyTypes: ["tsconfig.json"] }))
        .toEqual([`b/tsconfig.b.json lacks exactOptionalPropertyTypes: turn it on and fix the errors it shows (the record in ${RECORD} takes no new entries).`]);
    });

    it("fails a project that turns another flag off unlisted, and a listed one that has it", () => {
      const off = { ...FILES, "b/tsconfig.b.json": '{ "extends": "../tsconfig.json", "compilerOptions": { "verbatimModuleSyntax": false }, "include": ["."] }\n' };
      expect(planted(off, CLEAN)).toEqual([`b/tsconfig.b.json lacks verbatimModuleSyntax: turn it on and fix the errors it shows (the record in ${RECORD} takes no new entries).`]);
      expect(planted(off, { ...CLEAN, withoutOtherFlags: { "b/tsconfig.b.json": { flags: ["verbatimModuleSyntax"], why: "planted" } } })).toEqual([]);
      const stale = { ...CLEAN, withoutOtherFlags: { "b/tsconfig.b.json": { flags: ["verbatimModuleSyntax"], why: "planted" } } };
      expect(planted(FILES, stale)).toEqual([MISMATCH]);
      expect(afterWrite(FILES, stale)).toEqual({ changed: true, record: CLEAN, problems: [] });
    });

    it("fails a tsconfig typecheck does not reach unless notRun says what checks it, and stale entries", () => {
      expect(planted(FILES, { ...CLEAN, notRun: {} }))
        .toEqual([`stray/tsconfig.json is a tsconfig bun run typecheck does not reach: check it from scripts/typecheck.ts, or say under notRun in ${RECORD} what checks it.`]);
      const stale = { ...CLEAN, withoutExactOptionalPropertyTypes: [...CLEAN.withoutExactOptionalPropertyTypes, "gone/tsconfig.json"], notRun: { ...CLEAN.notRun, "a/tsconfig.json": "planted" } };
      expect(planted(FILES, stale)).toEqual([MISMATCH]);
      expect(afterWrite(FILES, stale)).toEqual({ changed: true, record: CLEAN, problems: [] });
    });

    it("fails a notRun reason that names no workflow, a missing one, or one that does not check that tsconfig", () => {
      const unchecked = `stray/tsconfig.json is under notRun in ${RECORD} without the workflow that checks it: name that .github/workflows file in its reason; the workflow must name stray/tsconfig.json or its folder.`;
      for (const why of ["", "checked by its own job", "see .github/workflows/missing.yml", "see .github/workflows/other.yml"]) {
        expect(planted(FILES, { ...CLEAN, notRun: { "stray/tsconfig.json": why } })).toEqual([unchecked]);
      }
    });

    describe("a lasting exception", () => {
      const REASON = "Planted: a fork kept as its upstream writes it; not ours to change.";
      const DECISION = "docs/decisions/0001-b-exception.md";
      const DECIDED = { ...FILES, [DECISION]: "# D-0001: b stays without exactOptionalPropertyTypes\n\n- Link: tsconfig.json\n- FlagException: b/tsconfig.b.json\n" };
      const EXCEPTED: FlagRecord = { ...CLEAN, withoutExactOptionalPropertyTypes: ["tsconfig.json"], exceptions: { "b/tsconfig.b.json": { reason: REASON, decision: DECISION } } };
      const undecided = (decision: string): string =>
        `b/tsconfig.b.json's exception in ${RECORD} names ${decision}, which is not a decision file under docs/decisions/ whose FlagException field is b/tsconfig.b.json: record the decision there with that field (docs/decisions/README.md).`;

      it("lets its project stay without the flag and keeps its reason and decision as written", () => {
        expect(planted(DECIDED, EXCEPTED)).toEqual([]);
        expect(afterWrite(DECIDED, EXCEPTED)).toEqual({ changed: false, record: EXCEPTED, problems: [] });
      });

      it("fails a decision file that is missing, outside docs/decisions, or does not name the project", () => {
        expect(planted(FILES, EXCEPTED)).toEqual([undecided(DECISION)]);
        expect(planted({ ...FILES, [DECISION]: "# D-0001: another project\n" }, EXCEPTED)).toEqual([undecided(DECISION)]);
        // named only inside a longer path, as a decision about vendor/x/tsconfig.json names tsconfig.json
        expect(planted({ ...FILES, [DECISION]: "# D-0001: b\n\n- FlagException: vendor/b/tsconfig.b.json\n" }, EXCEPTED)).toEqual([undecided(DECISION)]);
        // the round 2 hole: a decision that only mentions the project, outside its FlagException field, grants nothing
        const mentioned = { ...FILES, [DECISION]: "# D-0001: b/tsconfig.b.json stays without exactOptionalPropertyTypes\n\n- Reason: b/tsconfig.b.json is a fork\n" };
        expect(planted(mentioned, EXCEPTED)).toEqual([undecided(DECISION)]);
        inCheckout(mentioned, CLEAN, (root) => {
          expect(() => exceptProject(root, "b/tsconfig.b.json", REASON, DECISION)).toThrow(undecided(DECISION));
          expect(readFileSync(join(root, RECORD), "utf8")).toBe(recordText(CLEAN));
        });
        const elsewhere = { ...EXCEPTED, exceptions: { "b/tsconfig.b.json": { reason: REASON, decision: "tsconfig.json" } } };
        expect(planted(DECIDED, elsewhere)).toEqual([undecided("tsconfig.json")]);
      });

      it("is made only from a listed project, with its decision, through the writer", () => {
        inCheckout(DECIDED, CLEAN, (root) => {
          expect(exceptProject(root, "b/tsconfig.b.json", REASON, DECISION)).toBe(true);
          expect(readRecord(root)).toEqual(EXCEPTED);
          expect(problems(root, readFileSync(join(root, RECORD), "utf8"))).toEqual([]);
        });
        for (const [project, reason, decision, thrown] of [
          ["a/tsconfig.json", REASON, DECISION, "a/tsconfig.json is not listed under withoutExactOptionalPropertyTypes"],
          ["b/tsconfig.b.json", "", DECISION, "b/tsconfig.b.json needs a one-line reason"],
          ["b/tsconfig.b.json", "first line\nsecond line", DECISION, "b/tsconfig.b.json needs a one-line reason"],
          ["b/tsconfig.b.json", REASON, "docs/decisions/0002-missing.md", undecided("docs/decisions/0002-missing.md")],
          // a path that is not the canonical one the record would keep, though it reaches the same file
          ["b/tsconfig.b.json", REASON, "docs/decisions/./0001-b-exception.md", undecided("docs/decisions/./0001-b-exception.md")],
          ["b/tsconfig.b.json", REASON, "docs//decisions/0001-b-exception.md", undecided("docs//decisions/0001-b-exception.md")],
          // a Windows path, which posix normalize leaves as it is, and a name docs/decisions/README.md does not allow
          ["b/tsconfig.b.json", REASON, "docs\\decisions\\0001-b-exception.md", undecided("docs\\decisions\\0001-b-exception.md")],
          ["b/tsconfig.b.json", REASON, "docs/decisions/sub\\0001-b-exception.md", undecided("docs/decisions/sub\\0001-b-exception.md")],
          ["b/tsconfig.b.json", REASON, "docs/decisions/B-exception.md", undecided("docs/decisions/B-exception.md")],
        ] as const) {
          // the odd names exist as files here (a backslash is a name character on Linux), so only the path check can refuse them
          const odd = { ...DECIDED, "docs/decisions/sub\\0001-b-exception.md": DECIDED[DECISION]!, "docs/decisions/B-exception.md": DECIDED[DECISION]! };
          inCheckout(odd, CLEAN, (root) => {
            expect(() => exceptProject(root, project, reason, decision)).toThrow(thrown);
            expect(readFileSync(join(root, RECORD), "utf8")).toBe(recordText(CLEAN));
          });
        }
      });

      it("goes when its project gains the flag or is deleted", () => {
        const gained = { ...FILES, "b/tsconfig.b.json": '{ "extends": "../tsconfig", "compilerOptions": { "exactOptionalPropertyTypes": true }, "include": ["."] }\n' };
        expect(planted({ ...gained, [DECISION]: DECIDED[DECISION]! }, EXCEPTED)).toEqual([MISMATCH]);
        expect(afterWrite({ ...gained, [DECISION]: DECIDED[DECISION]! }, EXCEPTED)).toEqual({ changed: true, record: { ...EXCEPTED, exceptions: {} }, problems: [] });
        // deleted: the exception goes, and its decision, which stays as it was, grants nothing any more
        const deleted = { ...Object.fromEntries(Object.entries(DECIDED).filter(([file]) => file !== "b/tsconfig.b.json")), "tsconfig.build.json": '{ "files": [], "references": [{ "path": "./a" }] }\n' };
        expect(afterWrite(deleted, EXCEPTED)).toEqual({ changed: true, record: { ...EXCEPTED, exceptions: {} }, problems: [] });
      });

      it("fails an exception whose decision path is not the canonical one", () => {
        const dotted = "docs/decisions/./0001-b-exception.md";
        expect(planted(DECIDED, { ...EXCEPTED, exceptions: { "b/tsconfig.b.json": { reason: REASON, decision: dotted } } })).toEqual([undecided(dotted)]);
      });

      it("fails a reason that is empty or not one line, and a project left without the flag that neither list names", () => {
        for (const reason of ["", " ", "two\nlines"]) {
          expect(planted(DECIDED, { ...EXCEPTED, exceptions: { "b/tsconfig.b.json": { reason, decision: DECISION } } }))
            .toEqual([`b/tsconfig.b.json is excepted in ${RECORD} without a one-line reason: say in one line why it stays without exactOptionalPropertyTypes.`]);
        }
        expect(planted(DECIDED, { ...EXCEPTED, exceptions: {} }))
          .toEqual([`b/tsconfig.b.json lacks exactOptionalPropertyTypes: turn it on and fix the errors it shows (the record in ${RECORD} takes no new entries).`]);
      });
    });

    it("fails a project dropped from typecheck that notRun takes with an empty reason", () => {
      const dropped = { ...FILES, "tsconfig.build.json": '{ "files": [], "references": [{ "path": "./a" }] }\n' };
      expect(planted(dropped, { ...CLEAN, withoutExactOptionalPropertyTypes: ["tsconfig.json"], notRun: { "b/tsconfig.b.json": "", ...CLEAN.notRun } }))
        .toEqual([`b/tsconfig.b.json is under notRun in ${RECORD} without the workflow that checks it: name that .github/workflows file in its reason; the workflow must name b/tsconfig.b.json or its folder.`]);
    });
  });
});
