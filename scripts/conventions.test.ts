import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, relative } from "node:path";
import ts from "typescript-api";
import { demoLaunchCounts, demoLaunches, directContextKeys, directContexts, directContextScopeOf } from "./direct-contexts.ts";
import { fixedSleeps, isTurnWaitFile, markedWaits, turnWaitCounts, turnWaitFiles, turnWaits } from "./fixed-sleeps.ts";
import { INSTEAD, pendingTable, say, scanImports, serverCode, unplaced, wrongWay } from "./layer-scan.ts";
import { pcRowOffenders, pcSurfaces } from "./pc-row-convention.ts";
import { type MovedInto, type MoveRule, atBase, claimedTwice, gitIn, raisedAbove, ratchetBase, renamesSince } from "./ratchets/count-moves.ts";
import { AGENT_FOLDERS, AGENTS, CYCLES, LONG_FILES, type LongFiles, VIOLATIONS, agentFolderCrossings, agentFolderImports, countByFile, cycleGraph, fileLengths, importCycles, specifiersIn, suppressionFiles, suppressions, valueImports } from "./ratchets/measure.ts";
import { DIRECT_CONTEXTS, FIXED_SLEEPS, FIXED_WAITS, type MovedCount, SUPPRESSION_COUNTS, countMoves } from "./ratchets/moves.ts";
import { FOLDERS, HOME, fail, files, folderOf, folders, importClosure, isTestCode, lineOf, named, read, repo, roleOf, staleEntries, stripComments, under, within } from "./source-scan.ts";

// The top-level folders, by role, each named by its home (ratchets/roots.json gives a role one folder or a list, its
// home first). Every path in this file is written from them (the last describe holds it to that), so a move of a
// folder changes its value in ratchets/roots.json and nothing here. A file is named in its role's home; a check reads
// every folder of a role through under(), folders() and roleOf(). shared's folders after its home are the packages it
// splits into, which stay on its side; hc leaves the server for the terminal screen too, so it is a role of its own,
// read beside host by every check but the server's layers and typecheck. A folder not there yet is passed over.
const { web, host, shared, site, tui, native, scripts, integrations, telemetry, relay, crates, docs, changelog, hc } = HOME;

/** A list's entries in order, so that two lists compare whatever order each is written in. */
const sorted = (list: unknown): unknown => Array.isArray(list) ? [...list as unknown[]].sort() : list;

const SOURCES = [...under([web, host, shared, scripts, site, telemetry, integrations, tui, hc], "**/*.{ts,tsx,mjs,js}"), `${posix.dirname(web)}/vite.config.ts`];

const specifiers = (file: string): { specifier: string; at: string }[] =>
  specifiersIn(stripComments(read(file))).map(({ specifier, line }) => ({ specifier, at: `${file}:${line}: ${specifier}` }));

it("checks the PC surfaces in every directory the PC row rule names", () => {
  // a glob that matches nothing makes the rule above pass on any code
  expect(pcSurfaces()).toEqual(expect.arrayContaining([`${web}/components/ShellPcs.tsx`, `${web}/lib/relay/shell.tsx`, `${web}/lib/account/desktopPcs.ts`]));
});

it("reports direct and computed MyPc.accountOpen reads but not a chosen Attempt key or row write", () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-pc-row-"));
  const file = join(dir, "PcRowFixture.tsx");
  const imported = (path: string): string => JSON.stringify(join(repo, path).replaceAll("\\", "/"));
  try {
    writeFileSync(file, [
      `import type { MyPc } from ${imported(`${web}/lib/account/myPcs.ts`)};`,
      `import type { Attempt } from ${imported(`${web}/lib/relay/shellState.ts`)};`,
      "export const bypass = (pc: MyPc) => pc.accountOpen === true;",
      "export const chosenKey = (attempt: Attempt) => attempt.accountOpen;",
      'const key: "accountOpen" = "accountOpen";',
      "export const computed = (pc: MyPc) => pc[key];",
      "export const computedChosenKey = (attempt: Attempt) => attempt[key];",
      "export const row = { accountOpen: true };",
    ].join("\n"));
    expect(pcRowOffenders([file])).toEqual([`${file}:3: pc.accountOpen`, `${file}:6: pc[key]`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

it("rejects a component wording a picked machine state while allowing an unrelated state", () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-pc-word-"));
  const file = `${web}/components/Screen.tsx`;
  try {
    mkdirSync(join(dir, `${web}/components`), { recursive: true });
    const machines = JSON.stringify(join(repo, within(shared, "machines.ts")).replaceAll("\\", "/"));
    writeFileSync(join(dir, file), `import type { Machine } from ${machines};
export const text = (pc: Pick<Machine, "state">) => pc.state === "connected" ? "Online" : "Offline";
export const other = (job: {state: string}) => job.state;`);
    expect(pcRowOffenders([file], dir)).toEqual([`${file}:2: pc.state`]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000);

const stateWordFixtures: [string, string, string][] = [
  ["session adapter", "const word = pcSession(m).state;", "pcSession(m).state"],
  ["machine-state table", "type Words = Record<State, string>;", "State"],
  ["const-key lookup", 'const k = "state"; const word = m[k];', "m[k]"],
  ["generic getter", 'const word = get(m, "state");', 'get(m, "state")'],
  ["translated comparison", 'const word = m.state === "connected" ? t("Online") : t("Offline");', "m.state"],
  ["indirect comparison", 'const up = m.state === "connected"; const word = up ? "Online" : "Offline";', "m.state"],
  ["rendered comparison", 'const badge = m.state === "connected" ? <b>On</b> : <i>Off</i>;', "m.state"],
];
it.each(stateWordFixtures)("rejects a %s wording fixture even in a behaviour reader", (_, body, read) => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-pc-rule-"));
  const file = `${web}/components/MachineSidebar.tsx`;
  try {
    mkdirSync(join(dir, `${web}/components`), { recursive: true });
    const from = (name: string) => JSON.stringify(join(repo, name).replaceAll("\\", "/"));
    const preamble = [
      `import type { Machine, MachineState as State } from ${from(within(shared, "machines.ts"))};`,
      `import { machineOnline, pcSession } from ${from(`${web}/lib/relay/pcSession.ts`)};`,
      "declare const m: Machine, t: (s: string) => string;",
      "const get = <T, K extends keyof T>(obj: T, k: K) => obj[k];",
      "const enabled = machineOnline(m);",
    ];
    writeFileSync(join(dir, file), [...preamble, body].join("\n"));
    expect(pcRowOffenders([file], dir)).toEqual([`${file}:${preamble.length + 1}: ${read}`]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000);

describe("imports", () => {
  // Vite resolves a root path such as "/shared/x.ts" in src/ and site/; the walks in this repository follow only relative ones.
  const badSpecifier = (file: string, specifier: string): boolean =>
    specifier.startsWith("@shared/") || (specifier.startsWith("/") && [web, site].includes(roleOf(file) ?? "")) || (specifier.startsWith(".") && !/\.(?:ts|tsx|mjs|js|css|json|md|svg|png|woff2|html|txt|wasm|sh)(?:\?[\w&=-]*)?$/.test(specifier));

  it("name relative modules with their extension and never use the @shared alias, nor a root path in browser code", () => {
    const offenders = SOURCES.flatMap((file) => specifiers(file).filter(({ specifier }) => badSpecifier(file, specifier)).map(({ at }) => at));
    fail(offenders, `Imports carry explicit .ts/.tsx extensions and relative paths: write "./x.ts" or "../${shared}/x.ts", never "./x", "@shared/x" or "/${shared}/x.ts".`);
  });

  it("finds the specifiers and the line each is on", () => {
    expect(specifiersIn("import { a } from \"./a.ts\";\nimport type {\n  B,\n} from '../b';\nimport \"./side.css\";\nconst c = await import(\"./c.tsx\");\nexport * from \"./d.ts\";"))
      .toEqual([{ specifier: "./a.ts", line: 1 }, { specifier: "../b", line: 4 }, { specifier: "./side.css", line: 5 }, { specifier: "./c.tsx", line: 6 }, { specifier: "./d.ts", line: 7 }]);
  });

  it("refuse an import without its extension, through the alias, or by a root path in browser code", () => {
    const file = `${web}/lib/x.ts`;
    expect(["./a", "@shared/protocol.ts", `/${shared}/protocol.ts`, "./a.ts", "node:path"].map((specifier) => badSpecifier(file, specifier))).toEqual([true, true, true, false, false]);
  });
});

describe("the frontend build", () => {
  const BUILD_SCRIPTS = [`${posix.dirname(web)}/vite.config.ts`, `${scripts}/compressed-assets.ts`, `${scripts}/service-worker-build.ts`, `${scripts}/theme-bootstrap-build.ts`, `${scripts}/shell-build.ts`, `${scripts}/build-cache.ts`];

  /** The folder of `among` an import in `file` reaches, the deepest: a relative one by the path it resolves to, so `../server` and `../packages/host/index.ts` count. */
  const reaches = (file: string, specifier: string, among: readonly string[]): string | undefined =>
    folderOf(specifier.startsWith(".") ? posix.normalize(posix.join(posix.dirname(file), specifier)) : specifier.replace(/^\/+/, ""), among);

  it(`imports nothing from ${named(host)}, ${named(hc)} or ${named(relay)}`, () => {
    const server = [host, hc, relay].flatMap((role) => folders(role));
    const offenders = BUILD_SCRIPTS.flatMap((file) => specifiers(file).filter(({ specifier }) => reaches(file, specifier, server) !== undefined).map(({ at }) => at));
    fail(offenders, `The frontend build scripts import nothing from ${named(host)}, ${named(hc)} or ${named(relay)} (they would load the server's environment): put what both need in ${shared}/ (${shared}/web-policy.ts) and import it from there.`);
  });

  it("tells an import that reaches a folder, however it is written, from one that does not", () => {
    // made-up folders: a directory import, a deeper root like a workspace package, and a name that only starts alike
    const folders = ["packages/back", "back", "wire"];
    expect([
      ["tools/a.ts", "../back"], ["tools/a.ts", "../back/http.ts"], ["build.config.ts", "./back/index.ts"],
      ["tools/a.ts", "../packages/back/index.ts"], ["apps/web/build.ts", "../../packages/back"], ["tools/a.ts", "../wire/core.ts"],
    ].map(([file, specifier]) => reaches(file!, specifier!, folders))).toEqual(["back", "back", "back", "packages/back", "packages/back", "wire"]);
    expect([
      ["tools/a.ts", "../common/policy.ts"], ["tools/a.ts", "../packages/backend/x.ts"], ["tools/a.ts", "../backless.ts"],
      ["tools/a.ts", "./back-build.ts"], ["tools/a.ts", "node:path"],
    ].map(([file, specifier]) => reaches(file!, specifier!, folders))).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});

describe("what the browser loads", () => {
  // The browser bundles the web client, site and shared code. An import from the host, relay,
  // scripts or native apps can pull in Bun or Node APIs that aren't available in the browser.
  const MAY_IMPORT: ReadonlyMap<string, readonly string[]> = new Map([[web, [shared]], [site, [web, shared]], [shared, []]]);
  /** The role (its home) a relative import of `file` leads into, by the deepest folder that holds it; the path itself when none does. */
  const leadsTo = (file: string, specifier: string): string => {
    const path = posix.normalize(posix.join(posix.dirname(file), specifier));
    return roleOf(path) ?? path;
  };
  const crossings = [...MAY_IMPORT.keys()].flatMap((own) =>
    under([own], "**/*.{ts,tsx,mjs,js}").filter((file) => !/\.test\./.test(file)).flatMap((file) =>
      specifiers(file).filter(({ specifier }) => specifier.startsWith(".")).map(({ specifier, at }) => ({ own, to: leadsTo(file, specifier), at })))
      .filter(({ to }) => to !== own));
  const refused = (own: string, to: string): boolean => !MAY_IMPORT.get(own)?.includes(to);
  /** The imports MAY_IMPORT allows that none of `made` makes. */
  const unmade = (made: readonly { own: string; to: string }[]): string[] => {
    const pairs = new Set(made.map(({ own, to }) => `${named(own)} from ${named(to)}`));
    return [...MAY_IMPORT].flatMap(([own, others]) => others.map((to) => `${named(own)} from ${named(to)}`)).filter((allowed) => !pairs.has(allowed));
  };

  it("imports only from its own directory and the ones it may", () => {
    fail(crossings.filter(({ own, to }) => refused(own, to)).map(({ at }) => at),
      `Code the browser loads imports only from the browser's side: ${named(web)} from ${named(web)} and ${named(shared)}, ${named(site)} from ${named(site)}, ${named(web)} and ${named(shared)}, and ${named(shared)} from ${named(shared)} alone, since the server loads it too. Move what both sides need into ${shared}/ (as ${shared}/web-policy.ts and ${shared}/markdown.ts were) and import it from there; a type that describes the wire goes in ${shared}/protocol.ts.`);
  });

  it("lists no import that nothing makes any more", () => {
    fail(unmade(crossings),
      `MAY_IMPORT in ${scripts}/conventions.test.ts allows these imports, and no code makes them any more: take them out.`);
  });

  it("knows the directory an import leads to", () => {
    expect(leadsTo(`${web}/lib/api.ts`, posix.relative(`${web}/lib`, `${shared}/protocol.ts`))).toBe(shared);
    expect(leadsTo(`${web}/${host}/list.ts`, `./${host}/row.ts`)).toBe(web);
    // a folder of a role after its home leads to the role
    expect(leadsTo(`${web}/lib/api.ts`, posix.relative(`${web}/lib`, `${folders(shared).at(-1)}/engine.ts`))).toBe(shared);
    expect(leadsTo(`${web}/lib/api.ts`, posix.relative(`${web}/lib`, `${hc}/snapshot.ts`))).toBe(hc);
  });

  it("refuses an import into the server from browser code, and one into the browser from shared code", () => {
    expect(refused(web, leadsTo(`${web}/lib/api.ts`, posix.relative(`${web}/lib`, `${host}/index.ts`)))).toBe(true);
    expect(refused(shared, leadsTo(`${shared}/x.ts`, posix.relative(shared, `${web}/lib/api.ts`)))).toBe(true);
    expect(refused(site, leadsTo(`${site}/x.ts`, posix.relative(site, `${web}/lib/api.ts`)))).toBe(false);
    expect(unmade([{ own: web, to: shared }])).toEqual([`${named(site)} from ${named(web)}`, `${named(site)} from ${named(shared)}`]);
  });

  // protocol.ts, in whichever folder of the shared role holds it (shared/, then packages/protocol/)
  const PROTOCOL = within(shared, "protocol.ts");
  /** Each value import of `protocol` that `entries` load, directly or through other modules; type-only imports load nothing. */
  const protocolValueLoads = (entries: string | readonly string[], source: (path: string) => string | undefined, protocol: string = PROTOCOL): string[] =>
    importClosure(entries, source, (path) => path !== protocol, () => true).offenders;

  it(`imports only types from ${PROTOCOL}`, () => {
    const browserEntries = under([web, site], "**/*.{mjs,js,ts,tsx}").filter((file) => !/\.test\./.test(file));
    const repoSource = (path: string) => (existsSync(join(repo, path)) ? read(path) : undefined);
    fail(protocolValueLoads(browserEntries, repoSource),
      `Browser code imports only types from ${PROTOCOL}, which reads process.env at module load: write \`import type { … } from "…/${PROTOCOL}"\`, and put runtime constants the browser also needs in another ${shared}/ module (such as ${shared}/web-policy.ts).`);
  });

  it("tells a type-only import of protocol.ts from a transitive value load", () => {
    const toShared = posix.relative(web, shared);
    const graph: Record<string, string> = {
      [`${web}/types.ts`]: `import type { SessionSnapshot } from "${toShared}/protocol.ts";`,
      [`${web}/browser.ts`]: `import { port } from "${toShared}/default-port.ts";`,
      [`${shared}/default-port.ts`]: "export { DEFAULT_PORT as port } from \"./protocol.ts\";",
    };
    const source = (path: string) => graph[path];
    expect(protocolValueLoads(`${web}/types.ts`, source, `${shared}/protocol.ts`)).toEqual([]);
    expect(protocolValueLoads(`${web}/browser.ts`, source, `${shared}/protocol.ts`)).toEqual([
      `${shared}/default-port.ts:1: ./protocol.ts (${shared}/protocol.ts)`,
    ]);
  });
});

describe("the ratchets' base", () => {
  it("follows a file renamed, or moved with a stub left at its old path that loads it, and nothing copied", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-ratchet-moves-"));
    try {
      const git = (...args: string[]) => gitIn(root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args);
      const write = (file: string, text: string) => {
        mkdirSync(join(root, posix.dirname(file)), { recursive: true });
        writeFileSync(join(root, file), text);
      };
      const body = (name: string) => Array.from({ length: 12 }, (_, at) => `export const ${name}${at} = ${at};`).join("\n") + "\nawait Bun.sleep(2000);\n";
      git("init", "-q", "-b", "work");
      for (const name of ["entry", "moved", "kept", "typed", "named"]) write(`old/${name}.ts`, body(name));
      git("add", "-A");
      git("commit", "-q", "-m", "base");
      const base = git("rev-parse", "HEAD").stdout.trim();
      for (const name of ["entry", "moved"]) {
        mkdirSync(join(root, "new"), { recursive: true });
        git("mv", `old/${name}.ts`, `new/${name}.ts`);
      }
      write("old/entry.ts", 'import "../new/entry.ts";\n');
      // a copy whose old path does not load it is no move: the file it came from goes on as it was
      write("new/kept.ts", body("kept"));
      write("old/kept.ts", `${body("kept")}export const more = 1;\n`);
      // nor is one whose old path only names it in a type, which loads nothing when it runs
      write("new/typed.ts", body("typed"));
      write("old/typed.ts", `import type { typed0 as Copied } from "../new/typed.ts";\n${body("typed")}export type Kept = typeof Copied;\n`);
      write("new/named.ts", body("named"));
      write("old/named.ts", `import type Named from "../new/named.ts";\n${body("named")}export type Kept = Named;\n`);
      git("add", "-A");
      git("commit", "-q", "-m", "move");
      expect(gitIn(root, "diff", "--name-status", "-M", base).stdout.split("\n").filter(Boolean).sort())
        .toEqual(["A\tnew/entry.ts", "A\tnew/kept.ts", "A\tnew/named.ts", "A\tnew/typed.ts", "M\told/entry.ts", "M\told/kept.ts", "M\told/named.ts", "M\told/typed.ts", "R100\told/moved.ts\tnew/moved.ts"]);
      expect(renamesSince(base, root)).toEqual(new Map([["new/moved.ts", "old/moved.ts"], ["new/entry.ts", "old/entry.ts"]]));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("follows a rename between paths that are not ASCII, by their own names", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-ratchet-names-"));
    try {
      const git = (...args: string[]) => gitIn(root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args);
      git("init", "-q", "-b", "work");
      mkdirSync(join(root, "old"));
      mkdirSync(join(root, "new"));
      writeFileSync(join(root, "old/café.ts"), Array.from({ length: 12 }, (_, at) => `export const café${at} = ${at};`).join("\n"));
      git("add", "-A");
      git("commit", "-q", "-m", "base");
      const base = git("rev-parse", "HEAD").stdout.trim();
      git("mv", "old/café.ts", "new/naïve.ts");
      git("commit", "-q", "-m", "move");
      expect(renamesSince(base, root)).toEqual(new Map([["new/naïve.ts", "old/café.ts"]]));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("is the commit CI names, fails when that commit is not in the checkout, and is else where the branch left origin/main", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-ratchet-base-"));
    try {
      const git = (...args: string[]) => gitIn(root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args);
      git("init", "-q", "-b", "work");
      git("commit", "-q", "--allow-empty", "-m", "base");
      const first = git("rev-parse", "HEAD").stdout.trim();
      expect(ratchetBase({}, root)).toBeNull();
      git("update-ref", "refs/remotes/origin/main", first);
      git("commit", "-q", "--allow-empty", "-m", "change");
      expect(ratchetBase({}, root)).toBe(first);
      expect(ratchetBase({ RATCHET_BASE: first }, root)).toBe(first);
      expect(() => ratchetBase({ RATCHET_BASE: `${"0".repeat(39)}1` }, root)).toThrow("is not in this checkout");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * Holds every file to its ceiling in `json`, which may not rise above the one at the ratchets' base.
 * `instead` says what to do in place of raising it. `moved`, given, lets the record raise a file's entry by what moved
 * into it from other files since `base`, as `countMoves` tells it by the rule's keys and scope (and as
 * ratchets/moves.ts writes it); the file's count is still held to the record, so a move takes its entry along.
 */
function countRatchet({ json, what, counts, list, instead, moved, oneTaker }: {
  json: string; what: string; counts: (root: string) => Record<string, number>; list: (file: string) => string[]; instead: string; moved?: MoveRule; oneTaker?: boolean;
}): void {
  const baseline = JSON.parse(read(json)) as Record<string, number>;
  if (oneTaker) noCopiedEntries(json);

  const movedSince = (base: string, before: Readonly<Record<string, number>>): MovedInto | undefined => {
    if (moved === undefined) return undefined;
    const into = countMoves(base, moved, before);
    return (files) => into(files, baseline);
  };

  const committed = (): { base: string; counts: Record<string, number>; renames: Map<string, string> } | null => {
    const base = ratchetBase();
    const text = base === null ? null : atBase(base, json);
    return base === null || text === null ? null : { base, counts: JSON.parse(text) as Record<string, number>, renames: renamesSince(base) };
  };

  it(`never raises ${json} above the one at the ratchets' base`, () => {
    const at = committed();
    if (at === null) return;
    fail(raisedAbove(baseline, at.counts, at.renames, movedSince(at.base, at.counts)),
      `${json} may only shrink: ${instead} A renamed file takes its entry along with the same count, which keeps the total.`);
  });

  it(`allows no file to exceed its ${what} baseline`, () => {
    fail(overCeiling(counts(repo), baseline).flatMap(([file, count]) => [`${file}: ${count} ${what}s, baseline ${baseline[file] ?? 0}`, ...list(file).map((line) => `  ${line}`)]),
      `${instead} Never raise ${json}; when a file was renamed, move its entry to the new path with the same count.`);
  });
}

/** The files of `now` above their ceiling in `baseline` (none for a file it leaves out), with their counts. */
function overCeiling(now: Readonly<Record<string, number>>, baseline: Readonly<Record<string, number>>): [string, number][] {
  return Object.entries(now).filter(([file, count]) => count > (baseline[file] ?? 0));
}

/** Fails when two entries of `json` both take one entry of the base's: a ceiling no exact check holds may not be copied by a rename. */
function noCopiedEntries(json: string): void {
  it(`lets no two entries of ${json} take one entry of the base's`, () => {
    const base = ratchetBase();
    const text = base === null ? null : atBase(base, json);
    if (base === null || text === null) return;
    fail(claimedTwice(JSON.parse(read(json)) as Record<string, number>, JSON.parse(text) as Record<string, number>, renamesSince(base)),
      `A file renamed with git mv takes its entry in ${json} along, and leaves its old path: take the old entry out.`);
  });
}

const WAIT_FOR_THE_CONDITION = "Wait for the condition, not for a set time: poll in a loop bounded by a deadline (`const deadline = Date.now() + 10_000; while (!done()) { if (Date.now() > deadline) throw new Error(\"…\"); await Bun.sleep(25); }`), or race a timeout against the event (`Promise.race`).";

/** The command that writes into a count record the items moved byte for byte since the ratchets' base. */
const WRITE_MOVES = `\`bun ${scripts}/ratchets/moves.ts\` writes that, never an edit by hand.`;

/** The two ratchets as registered (ratchets/moves.ts): the move tests judge with these same values, so a registration that loses its rule fails there too. */
const SLEEP_RATCHET = {
  ...FIXED_SLEEPS, what: "fixed sleep", list: fixedSleeps,
  instead: `${WAIT_FOR_THE_CONDITION} A wait that must be fixed (proving that nothing arrives, a settle gap herdr needs) says so with \`// fixed wait: <why>\` on its line or the line above, and counts in ${scripts}/fixed-waits.json instead. A sleep that moves byte for byte, with its whole call and the line above it, from a file that drops it in the same change moves its entry along: ${WRITE_MOVES}`,
};
const WAIT_RATCHET = {
  ...FIXED_WAITS, what: "marked fixed wait", list: markedWaits,
  instead: `A \`// fixed wait:\` takes a wait out of ${scripts}/fixed-sleeps.json, not out of this count. ${WAIT_FOR_THE_CONDITION} To keep a new wait that must be fixed, take out one that no longer has to be. A wait that moves byte for byte, with its whole call and the line above it (its marker's), from a file that drops it in the same change moves its entry along: the old file's entry falls and the new file's takes the moved count. ${WRITE_MOVES}`,
};

describe("fixed sleeps", () => {
  countRatchet(SLEEP_RATCHET);

  it("tells a fixed sleep from a bounded poll", () => {
    const found = (code: string) => fixedSleeps("example.ts", code).length;
    expect(found("await Bun.sleep(300);")).toBe(1);
    expect(found("while (!done() && Date.now() < deadline) await Bun.sleep(25);")).toBe(0);
  });
});

/**
 * Finding or ending processes by name (pkill, killall, pgrep -f) reaches every process on the PC, the user's own session
 * and test app included: a lane once ended the maintainer's test app with `pkill -f server/index.ts`. The name must hold
 * something the run made (a mkdtemp directory, a randomUUID tag, its own pid), not a fixed string or an id herdr gave
 * out, which another session's pane has too.
 */
const KILLS_BY_NAME = /\b(pkill|killall|pgrep)\b/g;
/** They run these commands only inside a container they start. */
const IN_A_CONTAINER = [`${scripts}/fresh-install-docker.ts`];

/** One argument of the command, quoted or bare, or what ends the command (`]`, `)`, `;`, `||`, a redirection …). */
const ARGUMENT = /`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\|\||&&|[)\];|<>]|(?:\$\{[^}]*\}|[^\s"'`,[\]();|&<>])+(?:\([^()]*\))?/g;
const unquoted = (argument: string): string => argument.replace(/^["'`]|["'`]$/g, "");

/** What an argument takes from the run: the values it interpolates, or a whole JavaScript expression. None for a fixed string. */
function namesIn(argument: string, shell: boolean): string[] {
  if (shell || argument.startsWith("`")) return [...argument.matchAll(/\$\{([^}]+)\}|\$([A-Za-z_]\w*)/g)].map((match) => match[1] ?? match[2]!);
  return /^["']/.test(argument) ? [] : [argument];
}

/**
 * The lines that find or end processes by a name the run did not make (`pgrep` only with `-f`). The name is the command's
 * last argument that is no option (`-f`, `-KILL`, `-${signal}`); a command scoped to a parent the run names
 * (`pgrep -P <pid>`) passes too.
 */
function killsByName(file: string, text: string): string[] {
  const code = file.endsWith(".sh") ? text.replace(/(^|\s)#.*$/gm, "$1") : stripComments(text);
  return [...code.matchAll(KILLS_BY_NAME)].flatMap(({ index: at, 1: command }) => {
    const after = code.slice(at + command!.length);
    // `["pkill", "-f", tag]` is an argument list, which may go on over lines; anything else (a .sh line, a command in a
    // string) is a shell's, which ends with its line
    const list = /["']$/.test(code.slice(0, at)) && /^["']/.test(after);
    const shell = !list;
    const args: string[] = [];
    for (const [token] of (list ? after.slice(1) : after.slice(0, (after + "\n").indexOf("\n"))).matchAll(ARGUMENT)) {
      if (/^(?:\|\||&&|[)\];|<>])$/.test(token)) {
        if (token === ">" && /^\d$/.test(args.at(-1) ?? "")) args.pop();
        break;
      }
      args.push(token);
    }
    if (command === "pgrep" && !args.some((arg) => /^-[a-zA-Z]*f[a-zA-Z]*$/.test(unquoted(arg)))) return [];
    const scoped = args.some((arg, i) => unquoted(arg) === "-P" && namesIn(args[i + 1] ?? "", shell).length > 0);
    const names = namesIn(args.filter((arg) => !unquoted(arg).startsWith("-")).at(-1) ?? "", shell);
    if (scoped || (names.length > 0 && !names.some((name) => /terminal|pane/i.test(name)))) return [];
    const line = lineOf(code, at);
    return [`${file}:${line}: ${text.split("\n")[line - 1]!.trim()}`];
  }).filter((offender, at, all) => all.indexOf(offender) === at);
}

describe("killing by name", () => {
  const KILL_FILES = under([host, web, shared, scripts, site, telemetry, integrations, tui, native, hc], "**/*.{ts,tsx,mjs,js,sh}")
    .filter((file) => file !== `${scripts}/conventions.test.ts`);

  it("names only what the run made", () => {
    fail(KILL_FILES.filter((file) => !IN_A_CONTAINER.includes(file)).flatMap((file) => killsByName(file, read(file))),
      `pkill, killall and pgrep -f reach every process on the PC, the user's own session and test app included. Name what this run made: a mkdtemp directory or a randomUUID tag in the command line (\`pgrep -f \${tag}\`), or the pids it started (${scripts}/own-processes.ts: \`ownProcesses(/terminal attach t1$/)\` lists the matching processes under this one). A herdr terminal or pane id is no such name: another session has the same ids.`);
  });

  /** The files of `listed` that no longer kill by name: gone (`source` gives undefined) or killing by what the run made. */
  const noLongerKilling = (listed: readonly string[], source: (file: string) => string | undefined): string[] =>
    listed.filter((file) => { const text = source(file); return text === undefined || killsByName(file, text).length === 0; });

  it("lists only files that still kill by name inside their container", () => {
    fail(noLongerKilling(IN_A_CONTAINER, (file) => existsSync(join(repo, file)) ? read(file) : undefined),
      `IN_A_CONTAINER in ${scripts}/conventions.test.ts lets these files kill by name, and they no longer do: take them out.`);
  });

  it("tells a name the run made from one any process can have", () => {
    const found = (code: string, file = "example.ts") => killsByName(file, code).length;
    expect(found(`Bun.spawnSync(["pkill", "-f", "${host}/index.ts"]);`)).toBe(1);
    expect(found("Bun.spawnSync([\"pgrep\", \"-f\", tag]);")).toBe(0);
  });

  it("takes a container file out once it is gone or kills only what it made", () => {
    const kills = `Bun.spawnSync(["pkill", "-f", "${host}/index.ts"]);`;
    expect(noLongerKilling(["gone.ts", "kept.ts", "tagged.ts"], (file) => ({ "kept.ts": kills, "tagged.ts": "Bun.spawnSync([\"pkill\", \"-f\", tag]);" } as Record<string, string>)[file])).toEqual(["gone.ts", "tagged.ts"]);
  });
});

describe("waits marked fixed", () => {
  countRatchet(WAIT_RATCHET);

  describe("a marked wait moved to another file", () => {
    const roots = `${scripts}/ratchets/roots.json`;
    const judge = moveJudge(WAIT_RATCHET, { [roots]: [read(roots)] });
    const plain = (name: string) => Array.from({ length: 12 }, (_, at) => `export const ${name}${at} = "${name} ${at}";`);
    const settle = (at: number, why = `a settle gap herdr needs, ${at}`) =>
      [`export async function settle${at}(): Promise<void> {`, `  // fixed wait: ${why}`, `  await Bun.sleep(${at + 1}0);`, "}"];
    const [a, b] = [`${host}/core/a.ts`, `${host}/core/b.ts`];
    const four = { start: { [a]: [0, 1, 2, 3].flatMap((at) => settle(at)) }, before: { [a]: 4 } };

    it("passes a split: two waits move byte for byte with their markers, the old file drops two and the record moves two", () => {
      expect(judge({ ...four, change: { [a]: [0, 1].flatMap((at) => settle(at)), [b]: [2, 3].flatMap((at) => settle(at)) }, record: { [a]: 2, [b]: 2 } }))
        .toEqual({ grown: [], raised: [] });
    });

    it("fails a split that moves the waits but not the record", () => {
      expect(judge({ ...four, change: { [a]: [0, 1].flatMap((at) => settle(at)), [b]: [2, 3].flatMap((at) => settle(at)) }, record: { [a]: 4 } }))
        .toEqual({ grown: [[b, 2]], raised: [] });
    });

    it("fails a fresh wait planted in a new file, with the record raised for it and the total kept flat", () => {
      expect(judge({ ...four, change: { [b]: settle(9) }, record: { [a]: 4 } }).grown).toEqual([[b, 1]]);
      expect(judge({ ...four, change: { [b]: settle(9) }, record: { [a]: 3, [b]: 1 } }))
        .toEqual({ grown: [[a, 4]], raised: [`${b}: 1, the base has 0`] });
      // a wait taken out of the old file makes room in its count, so only the record check is left to refuse the fresh one
      expect(judge({ ...four, change: { [a]: [0, 1, 2].flatMap((at) => settle(at)), [b]: settle(9) }, record: { [a]: 3, [b]: 1 } }))
        .toEqual({ grown: [], raised: [`${b}: 1, the base has 0`] });
    });

    it("fails a moved wait whose call goes on over lines and changed after its first line", () => {
      const long = (ms: number) => ["export async function settleLong(): Promise<void> {", "  // fixed wait: a settle gap herdr needs", "  await Bun.sleep(", `    ${ms},`, "  );", "}"];
      const start = { [a]: [...settle(0), ...long(10)] }, before = { [a]: 2 };
      expect(judge({ start, before, change: { [a]: settle(0), [b]: long(10) }, record: { [a]: 1, [b]: 1 } })).toEqual({ grown: [], raised: [] });
      expect(judge({ start, before, change: { [a]: settle(0), [b]: long(900) }, record: { [a]: 1, [b]: 1 } })).toEqual({ grown: [], raised: [`${b}: 1, the base has 0`] });
    });

    it("fails a moved wait whose typed new Promise changed after its first line, though its type argument holds parentheses", () => {
      const typed = (ms: number) => ["export async function typed(): Promise<void> {", "  // fixed wait: a settle gap herdr needs", "  await new Promise<void | { run(): void }>((resolve) => setTimeout(resolve,", `    ${ms},`, "  ));", "}"];
      const start = { [a]: [...settle(0), ...typed(10)] }, before = { [a]: 2 };
      expect(judge({ start, before, change: { [a]: settle(0), [b]: typed(10) }, record: { [a]: 1, [b]: 1 } })).toEqual({ grown: [], raised: [] });
      expect(judge({ start, before, change: { [a]: settle(0), [b]: typed(900) }, record: { [a]: 1, [b]: 1 } })).toEqual({ grown: [], raised: [`${b}: 1, the base has 0`] });
    });

    it("gives no move to a wait whose call holds a template, whose brackets the masking cannot always tell", () => {
      const nested = (ms: number) => ["export async function nested(): Promise<void> {", "  // fixed wait: a settle gap herdr needs", "  await new Promise<void | `outer${`(`}`>((resolve) => setTimeout(resolve,", "    (`outer${`)))`}`.length +", `      ${ms}),`, "  ));", "}"];
      const start = { [a]: [...settle(0), ...nested(10)] }, before = { [a]: 2 };
      for (const ms of [10, 900]) {
        expect(judge({ start, before, change: { [a]: settle(0), [b]: [...nested(ms), ...plain("b")] }, record: { [a]: 1, [b]: 1 } }))
          .toEqual({ grown: [], raised: [`${b}: 1, the base has 0`] });
      }
    });

    it("passes a move into a file whose own unchanged template wait cannot move", () => {
      const nested = ["export async function nested(): Promise<void> {", "  // fixed wait: a settle gap herdr needs", "  await new Promise<void>((resolve) => setTimeout(resolve, `${10}`.length * 10));", "}"];
      expect(judge({
        start: { [a]: [...settle(0), ...settle(1)], [b]: [...nested, ...plain("b")] }, before: { [a]: 2, [b]: 1 },
        change: { [a]: settle(0), [b]: [...nested, ...plain("b"), ...settle(1)] }, record: { [a]: 1, [b]: 2 },
      })).toEqual({ grown: [], raised: [] });
    });

    it("fails a move that counts another call of the same line than the one the old file counted", () => {
      const line = "  await first(10); await second(20); // fixed wait: a settle gap herdr needs";
      const binding = (sleeps: string, none: string) => [`const ${sleeps} = Bun.sleep;`, `const ${none} = async (_ms: number): Promise<void> => {};`];
      const body = ["export async function both(): Promise<void> {", line, "}"];
      expect(judge({
        start: { [a]: [...binding("first", "second"), ...body, ...settle(0)] }, before: { [a]: 2 },
        change: { [a]: [...binding("first", "second"), ...settle(0)], [b]: [...binding("second", "first"), ...body] }, record: { [a]: 1, [b]: 1 },
      })).toEqual({ grown: [], raised: [`${b}: 1, the base has 0`] });
    });

    it("fails a moved wait whose marker above changed, though a string on its line looks like a marker", () => {
      const shaped = (why: string) => ["export async function shaped(): Promise<void> {", `  // fixed wait: ${why}`, '  await Bun.sleep(30); console.log("// fixed wait: example");', "}"];
      expect(judge({
        start: { [a]: [...settle(0), ...shaped("gap A")] }, before: { [a]: 2 },
        change: { [a]: settle(0), [b]: shaped("gap B") }, record: { [a]: 1, [b]: 1 },
      })).toEqual({ grown: [], raised: [`${b}: 1, the base has 0`] });
    });

    it("fails a moved wait whose reason changed, though its sleep is the same", () => {
      expect(judge({ ...four, change: { [a]: [0, 1, 2].flatMap((at) => settle(at)), [b]: settle(3, "another reason") }, record: { [a]: 3, [b]: 1 } }))
        .toEqual({ grown: [], raised: [`${b}: 1, the base has 0`] });
    });

    it("fails a wait moved from a file the count does not read, though the base's record has an entry for it", () => {
      const outside = "notes/x.ts";
      // the new file holds more than the moved wait, so git reads no rename of the file taken out
      expect(judge({
        start: { [a]: settle(0), [outside]: settle(1) }, before: { [a]: 1, [outside]: 1 },
        change: { [outside]: null, [b]: [...settle(1), ...plain("b")] }, record: { [a]: 1, [b]: 1 },
      })).toEqual({ grown: [], raised: [`${b}: 1, the base has 0`] });
    });

    it("passes a split of unmarked fixed sleeps in fixed-sleeps.json the same way", () => {
      const sleeps = moveJudge(SLEEP_RATCHET, { [roots]: [read(roots)] });
      const bare = (at: number) => [`export async function pause${at}(): Promise<void> {`, `  await Bun.sleep(${at + 1}0);`, "}"];
      const start = { [a]: [0, 1, 2].flatMap(bare) };
      expect(sleeps({ start, before: { [a]: 3 }, change: { [a]: bare(0), [b]: [1, 2].flatMap(bare) }, record: { [a]: 1, [b]: 2 } }))
        .toEqual({ grown: [], raised: [] });
      expect(sleeps({ start, before: { [a]: 3 }, change: { [b]: bare(7) }, record: { [a]: 2, [b]: 1 } }).raised)
        .toEqual([`${b}: 1, the base has 0`]);
    });
  });

  it("counts the set-time waits a marker excuses, and nothing else", () => {
    const found = (code: string) => markedWaits("example.ts", code).length;
    expect(found("await Bun.sleep(300); // fixed wait: a settle gap herdr needs")).toBe(1);
    expect(found("await Bun.sleep(300);")).toBe(0);
  });
});

describe("turn waits", () => {
  countRatchet({
    json: `${scripts}/turn-waits.json`, what: "turn wait", counts: turnWaitCounts, list: turnWaits,
    instead: "Wait for the work itself, not for a turn of the event loop: a turn ends before work that waits on a file, a timer or a socket, so an assertion that something did not happen passes before it could. Await the work's own promise (the status hub's `codexLooks()`, a spy's result, an event you subscribed to before acting), or poll its condition in a loop bounded by a deadline.",
  });

  it("tells a turn wait from a wait for the event", () => {
    const found = (code: string, file = "example.test.ts") => turnWaits(file, code).length;
    expect(found("await new Promise(setImmediate);")).toBe(1);
    expect(found("await h.status.codexLooks();")).toBe(0);
    // a backtick inside a regex literal opens no template string that would hide the code after it
    expect(found("const row = /^\\| `([^`]+)` \\|/;\nawait new Promise(setImmediate);")).toBe(1);
  });

  it("reads a regression script in every folder of the scripts role", () => {
    // made-up folders: a role spread over two folders, as during a move
    expect(["tools/ui-regression.ts", "cli/check-qa.ts", "tools/helper.ts", "other/ui-regression.ts", "other/a.test.ts"].map((file) => isTurnWaitFile(file, ["tools", "cli"])))
      .toEqual([true, true, false, false, true]);
  });

  it("counts in tests and browser scripts only", () => {
    const covered = turnWaitFiles();
    expect(covered).toContain(`${host}/core/codex-status-hub.test.ts`);
    expect(covered).toContain(`${scripts}/ui-regression.ts`);
    expect(covered).not.toContain(`${host}/core/status.ts`);
  });
});

describe("browser contexts", () => {
  countRatchet({
    ...DIRECT_CONTEXTS, what: "direct context", list: directContexts,
    instead: `Open a context through the shared factory, not with Playwright's own call: \`newContext(overrides)\` of withDemoBrowser's session (${scripts}/demo-browser.ts), taken from the session by name, or \`appContext(browser, overrides)\` from ${scripts}/app-context.ts, and a page with that context's newPage(), not the browser's. Both start from the same context (no service worker, English); what a script needs different goes in \`overrides\`. A context that moves byte for byte, with its whole call, from a file that drops it in the same change moves its entry along: ${WRITE_MOVES}`,
  });
  const found = (text: string) => directContexts(`${scripts}/x-regression.ts`, text).length;

  it("counts a direct browser context, not the shared factory", () => {
    expect(found("const context = await browser.newContext();")).toBe(1);
    expect(found("const context = await appContext(browser, { viewport });")).toBe(0);
  });

  it("keys a direct context by its whole call, so that one cut into another file and indented anew keeps its key and a changed one does not", () => {
    const call = (options: string) => `async function f() {\n    const context = await browser.newContext({\n      viewport,\n      ${options}\n    });\n}\n`;
    const moved = call("serviceWorkers: \"block\",").replace(/\n {4}/g, "\n  ").replace(/\n {6}/g, "\n    ");
    const [key] = directContextKeys(call("serviceWorkers: \"block\","), `${scripts}/a-regression.ts`);
    expect(directContextKeys(moved, `${scripts}/b-harness.ts`)).toEqual([key!]);
    // an argument changed on a continuation line, or past where a listed line is cut, makes another call
    expect(directContextKeys(call("serviceWorkers: \"allow\","), `${scripts}/b-harness.ts`)).not.toEqual([key!]);
    const long = `const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark", deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: "en-US", serviceWorkers: `;
    expect(directContextKeys(`${long}"block" });`, `${scripts}/a.ts`)).not.toEqual(directContextKeys(`${long}"allow" });`, `${scripts}/a.ts`));
    // the text of a multi-line literal argument is the argument: its own lines keep their spaces
    const literal = (inner: string) => `const context = await browser.newContext({ storageState: \`{\n${inner}"a": 1\n}\` });`;
    expect(directContextKeys(literal("  "), `${scripts}/a.ts`)).not.toEqual(directContextKeys(literal(" "), `${scripts}/a.ts`));
  });

  it("reads every folder of the scripts role in the tree it is given, less the shared factory, for a move", () => {
    const roles = JSON.parse(read(`${scripts}/ratchets/roots.json`)) as Record<string, string | string[]>;
    const tree = (file: string) => file === `${scripts}/ratchets/roots.json` ? JSON.stringify(roles) : null;
    const reads = directContextScopeOf(tree)!;
    for (const folder of folders(scripts)) expect(reads(`${folder}/x-regression.ts`)).toBe(true);
    expect(reads(`${scripts}/app-context.ts`)).toBe(false);
    expect(reads(`${scripts}/node_modules/x/a.ts`)).toBe(false);
    expect(directContextScopeOf(() => null)).toBeNull();
  });
});

describe("demo launches", () => {
  countRatchet({
    json: `${scripts}/demo-launches.json`, what: "demo launch", counts: demoLaunchCounts, list: demoLaunches,
    instead: `Run a script that checks the demo inside withDemoBrowser (${scripts}/demo-browser.ts), which builds the demo app, serves it and launches Chromium the same way for every script, in place of buildDemoApp and chromium.launch of its own. A snippet for the page goes in \`beforeTransport\` or \`afterTransport\`.`,
  });
  const found = (text: string) => demoLaunches(`${scripts}/x-demo-regression.ts`, text).length;

  it("counts a direct launch when a script builds the demo", () => {
    expect(found("import { buildDemoApp } from \"./demo-build.ts\";\nawait buildDemoApp(app);\nconst browser = await chromium.launch({ headless: true });")).toBe(1);
  });

  it("does not count a launch left to the demo harness", () => {
    expect(found("import { withDemoBrowser } from \"./demo-browser.ts\";\nawait withDemoBrowser({ tempPrefix: \"x-\" }, async ({ newContext }) => { await newContext(); });")).toBe(0);
  });
});

describe("long files", () => {
  // A file has its entry as its ceiling, or the limit when it has none. The limit sits in the JSON so that the
  // check against the base reads the base's limit: a file the next lower limit takes in may be listed. So do the
  // roles whose folders the check reads, so that the base says which files its own check held. An entry above what its
  // file has now is no failure: ratchets/tighten.ts lowers the records, in a pull request of their own.
  const record = JSON.parse(read(LONG_FILES)) as LongFiles;
  const ceiling = (at: LongFiles, file: string): number => at.files[file] ?? at.limit;
  /** Each role's folders, as a revision's ratchets/roots.json writes them. */
  type Roots = Readonly<Record<string, string | readonly string[]>>;
  const ROOTS = `${scripts}/ratchets/roots.json`;
  const roots: Roots = Object.fromEntries(Object.entries(HOME).map(([role, home]) => [role, folders(home)]));
  /**
   * Whether the check of `at` read `file`, through the folders `table` gave its roles in that revision (a role's folder
   * may move since): one in a folder of a role it did not name enters at its size when that role is added.
   */
  const readBy = (at: LongFiles, table: Roots, file: string): boolean =>
    at.roles.some((role) => [table[role] ?? []].flat().some((folder) => file.startsWith(`${folder}/`)));
  /** The base entries two files of `now` both take, a renamed file's under its old path: a rename moves an entry, it never copies one. */
  const claimedTwice = (now: LongFiles, base: LongFiles, renames: ReadonlyMap<string, string>): string[] => {
    const takers = new Map<string, string[]>();
    for (const file of Object.keys(now.files)) {
      const from = renames.get(file) ?? file;
      if (from in base.files) takers.set(from, [...takers.get(from) ?? [], file]);
    }
    return [...takers].filter(([, files]) => files.length > 1).map(([from, files]) => `${files.join(" and ")}: both take the base's entry for ${from}`);
  };
  /** The entries, limit and roles of `now` that loosen those of `base`, a renamed file's entry taken from its old path in the base's folders. */
  const raised = (now: LongFiles, base: LongFiles, renames: ReadonlyMap<string, string>, baseRoots: Roots = roots): string[] => [
    ...claimedTwice(now, base, renames),
    ...Object.entries(base.files).filter(([from, lines]) => lines < now.limit && !Object.keys(now.files).some((file) => (renames.get(file) ?? file) === from))
      .map(([from, lines]) => `${from}: its entry of ${lines}, under the limit, is gone, and the limit of ${now.limit} would hold it`),
    ...now.limit > base.limit ? [`limit: ${now.limit}, the base has ${base.limit}`] : [],
    ...base.roles.filter((role) => !now.roles.includes(role)).map((role) => `roles: ${role} is no longer read, the base reads it`),
    ...Object.entries(now.files).filter(([file, lines]) => readBy(base, baseRoots, renames.get(file) ?? file) && lines > ceiling(base, renames.get(file) ?? file))
      .map(([file, lines]) => `${file}: ${lines}, the base allows ${ceiling(base, renames.get(file) ?? file)}`),
  ];

  const unknownRoles = (roles: readonly string[]): string[] => roles.filter((role) => !(role in HOME));
  /** The files of `lengths` longer than their ceiling in `at`, each with its length and ceiling. */
  const tooLong = (lengths: ReadonlyMap<string, number>, at: LongFiles): string[] =>
    [...lengths].filter(([file, lines]) => lines > ceiling(at, file)).map(([file, lines]) => `${file}: ${lines} lines, ${file in at.files ? "its entry" : "the limit"} ${ceiling(at, file)}`);

  it(`reads only roles that ratchets/roots.json names, from ${LONG_FILES}`, () => {
    fail(unknownRoles(record.roles), `Name a role of ${scripts}/ratchets/roots.json in the "roles" of ${LONG_FILES}: an unknown one would leave its files unread.`);
  });

  it(`holds every file to its entry in ${LONG_FILES} or the limit`, () => {
    fail(tooLong(fileLengths(record.roles), record),
      `Split these files: move a part that does one job into a module of its own, in a subfolder, until the file is back within its entry in ${LONG_FILES}, or within the limit of ${record.limit} lines for a file with none. Never raise an entry or add one; a file renamed with git mv takes its entry along.`);
  });

  it(`never raises ${LONG_FILES} above the one at the ratchets' base`, () => {
    const base = ratchetBase();
    const text = base === null ? null : atBase(base, LONG_FILES);
    if (base === null || text === null) return;
    const baseRoots = atBase(base, ROOTS);
    fail(raised(record, JSON.parse(text) as LongFiles, renamesSince(base), baseRoots === null ? roots : JSON.parse(baseRoots) as Roots),
      `${LONG_FILES} may only shrink: split the file instead of raising its entry, and keep every role the base reads. A file renamed with git mv takes its entry along with the same count; a role added to "roles" lists its files at their sizes.`);
  });

  it("refuses a role roots.json does not name, and a file past its entry or the limit", () => {
    expect(unknownRoles(["host", "nowhere"])).toEqual(["nowhere"]);
    const at: LongFiles = { limit: 1500, roles: ["host"], files: { [`${host}/big.ts`]: 2000 } };
    expect(tooLong(new Map([[`${host}/big.ts`, 2001], [`${host}/new.ts`, 1501], [`${host}/ok.ts`, 1500]]), at))
      .toEqual([`${host}/big.ts: 2001 lines, its entry 2000`, `${host}/new.ts: 1501 lines, the limit 1500`]);
  });

  it("lets a lower limit list the files it takes in, and nothing past the base's ceilings", () => {
    const base: LongFiles = { limit: 1500, roles: ["host"], files: { [`${host}/a.ts`]: 2000 } };
    expect(raised({ limit: 1000, roles: ["host"], files: { [`${host}/moved.ts`]: 2000, [`${host}/b.ts`]: 1200 } }, base, new Map([[`${host}/moved.ts`, `${host}/a.ts`]]))).toEqual([]);
    expect(raised({ limit: 1500, roles: ["host"], files: { [`${host}/a.ts`]: 2001, [`${host}/b.ts`]: 1600 } }, base, new Map())).toEqual([`${host}/a.ts: 2001, the base allows 2000`, `${host}/b.ts: 1600, the base allows 1500`]);
  });

  it("lets a renamed file take its entry, and no file keep a copy of it", () => {
    const base: LongFiles = { limit: 1500, roles: ["host"], files: { [`${host}/a.ts`]: 2000 } };
    const moved = new Map([[`${host}/b.ts`, `${host}/a.ts`]]);
    expect(raised({ limit: 1500, roles: ["host"], files: { [`${host}/b.ts`]: 2000 } }, base, moved)).toEqual([]);
    expect(raised({ limit: 1500, roles: ["host"], files: { [`${host}/a.ts`]: 2000, [`${host}/b.ts`]: 2000 } }, base, moved))
      .toEqual([`${host}/a.ts and ${host}/b.ts: both take the base's entry for ${host}/a.ts`]);
  });

  it("keeps an entry under the limit, which the limit would loosen, under its own or a renamed path", () => {
    const base: LongFiles = { limit: 1500, roles: ["host"], files: { [`${host}/strict.ts`]: 1200 } };
    expect(raised({ limit: 1500, roles: ["host"], files: {} }, base, new Map())).toEqual([`${host}/strict.ts: its entry of 1200, under the limit, is gone, and the limit of 1500 would hold it`]);
    expect(raised({ limit: 1500, roles: ["host"], files: { [`${host}/kept.ts`]: 1200 } }, base, new Map([[`${host}/kept.ts`, `${host}/strict.ts`]]))).toEqual([]);
  });

  it("lets a role the base did not read list its files at their sizes, and no role the base reads go", () => {
    const base: LongFiles = { limit: 1500, roles: ["host"], files: {} };
    expect(raised({ limit: 1500, roles: ["host", "site"], files: { [`${site}/big.ts`]: 2983, [`${host}/new.ts`]: 1600 } }, base, new Map()))
      .toEqual([`${host}/new.ts: 1600, the base allows 1500`]);
    expect(raised({ limit: 1500, roles: ["site"], files: {} }, base, new Map())).toEqual(["roles: host is no longer read, the base reads it"]);
    expect(raised({ limit: 1500, roles: ["host"], files: { [`${integrations}/big.ts`]: 1600 } }, base, new Map())).toEqual([`${integrations}/big.ts: 1600, the base allows 1500`]);
  });

  it("holds a file whose role's folder moved to the entry it had in the base's folder", () => {
    // made-up folders: the role's folder moves from before/ to after/, and its file with it
    const base: LongFiles = { limit: 1500, roles: ["host"], files: { "before/host/store.ts": 1675 } };
    const moved = new Map([["after/host/store.ts", "before/host/store.ts"]]);
    expect(raised({ limit: 1500, roles: ["host"], files: { "after/host/store.ts": 1676 } }, base, moved, { host: "before/host" }))
      .toEqual(["after/host/store.ts: 1676, the base allows 1675"]);
    expect(raised({ limit: 1500, roles: ["host"], files: { "after/host/store.ts": 1675 } }, base, moved, { host: "before/host" })).toEqual([]);
  });
});

describe("server layers", () => {
  let scanned: ReturnType<typeof scanImports> | undefined;
  const edges = () => (scanned ??= scanImports()).wrongWay;
  const counts = (): Record<string, number> => countByFile(edges());

  it("gives every server file a layer, and keeps the top level for entries", () => {
    fail(unplaced(), `Every file of the server's own code has a layer, by its folder (${host}/layers.ts):`);
  });

  it("keeps test code out of the server's own code", () => {
    fail((scanned ??= scanImports()).testCode.map(({ from, line, to }) => `${from}:${line} imports ${to}`),
      "The server's own code never imports test code (a test, a fake, a fixture, a test helper, or a file under testing/ or fixtures/): move what it needs into a file of the server's own, in its layer, and let the test code import that.");
  });

  countRatchet({
    json: VIOLATIONS, what: "wrong-way import", counts,
    list: (file) => edges().filter((edge) => edge.from === file).map(say),
    instead: `These files import a higher layer.\n${INSTEAD}`,
  });
  noCopiedEntries(VIOLATIONS);

  it("finds two entries that take one base entry, and lets a renamed file take it alone", () => {
    const moved = new Map([["c.ts", "a.ts"]]);
    expect(claimedTwice({ "c.ts": 2 }, { "a.ts": 2, "b.ts": 2 }, moved)).toEqual([]);
    expect(claimedTwice({ "a.ts": 2, "c.ts": 2 }, { "a.ts": 2, "b.ts": 2 }, moved)).toEqual(["a.ts and c.ts: both take the base's entry for a.ts"]);
  });

  /** The rows of PENDING in `now` that `base` lacks or sends to another folder: the mover moves a file where its row says. */
  const pendingGrowth = (base: string, now: string): string[] => {
    const before = new Map(pendingTable(base).rows.map((row) => [row.path, row.folder]));
    return pendingTable(now).rows.filter((row) => before.get(row.path) !== row.folder).map((row) => before.has(row.path)
      ? `${row.path}: its row sent it to "${before.get(row.path)}", and now to "${row.folder}"`
      : `${row.path}: a new row, to "${row.folder}"`);
  };

  it(`only lets rows leave PENDING in ${host}/layers.ts`, () => {
    const now = read(`${host}/layers.ts`);
    fail(pendingTable(now).unread, `PENDING in ${host}/layers.ts holds what is no row: write each row as "file": "folder".`);
    const base = ratchetBase();
    const text = base === null ? null : atBase(base, `${host}/layers.ts`);
    if (text === null) return;
    fail(pendingGrowth(text, now),
      `PENDING in ${host}/layers.ts lists files still to move, and rows only leave it: no new row, and no row sent to another folder. Put a new file straight into the folder of its layer, and move a listed one there instead of renaming it at the top level. To send a listed file to another folder, move it there by hand (git mv, then the imports that name it) and delete its row. These rows changed:`);
  });

  it("refuses a new PENDING row and a row sent to another folder, and lets a row leave", () => {
    const table = (...rows: string[]): string => `export const PENDING: Record<string, string> = {\n${rows.map((row) => `  ${row},\n`).join("")}};\n`;
    const base = table('"claude-store.ts": "agents/claude"', '"gone.ts": "platform"');
    expect(pendingGrowth(base, table('"claude-store.ts": "agents/claude"'))).toEqual([]);
    expect(pendingGrowth(base, table('"claude-store.ts": "agents/copilot"', '"new.ts": "panes"'))).toEqual([
      'claude-store.ts: its row sent it to "agents/claude", and now to "agents/copilot"',
      'new.ts: a new row, to "panes"',
    ]);
  });

  it("tells a wrong-way import from a right one, a type from a value, and a test from the server's code", () => {
    const sample: Record<string, string> = {
      [`${host}/platform/low.ts`]: 'import { high } from "../panes/high.ts";\nimport type { High } from "../panes/high.ts";\nexport const low = 1;',
      [`${host}/panes/high.ts`]: 'import { low } from "../platform/low.ts";\nexport const high = low; export type High = number;',
    };
    expect(wrongWay(Object.keys(sample), (file) => sample[file]!).map(say)).toEqual([
      `${host}/platform/low.ts:1 (platform) imports ${host}/panes/high.ts (panes)`,
      `${host}/platform/low.ts:2 (platform) imports ${host}/panes/high.ts (panes), a type`,
    ]);
    expect(serverCode().some((file) => file.endsWith(".test.ts"))).toBe(false);
  });

  it("sends a file that needs a higher layer to a move by hand, since the mover leaves every file in the layer it is checked as", () => {
    const moveUp = INSTEAD.split("\n").find((line) => line.includes("wrong folder"))!;
    expect(moveUp).toContain("by hand (git mv");
    expect(moveUp).not.toContain(`move it up with \`bun ${scripts}/server-move.ts\``);
  });

  it("reads an import as Bun loads it, and finds one of test code", () => {
    const sample: Record<string, string> = {
      [`${host}/platform/low.ts`]: 'import { high } from "../panes/high.js";\nimport { fake } from "./low.fake.ts";\nimport { door } from "../core";\nexport const low = [high, fake, door];',
      [`${host}/platform/low.fake.ts`]: 'export { high as fake } from "../panes/high";',
      [`${host}/panes/high.tsx`]: "export const high = 1;",
      [`${host}/core/index.ts`]: "export const door = 1;",
    };
    const code = [`${host}/platform/low.ts`, `${host}/panes/high.tsx`, `${host}/core/index.ts`];
    const found = scanImports(code, (file) => sample[file]!, Object.keys(sample));
    expect(found.wrongWay.map(say)).toEqual([
      `${host}/platform/low.ts:1 (platform) imports ${host}/panes/high.tsx (panes)`,
      `${host}/platform/low.ts:3 (platform) imports ${host}/core/index.ts (core)`,
    ]);
    expect(found.testCode).toEqual([{ from: `${host}/platform/low.ts`, to: `${host}/platform/low.fake.ts`, line: 2 }]);
  });

  it("keeps any file but a test off the top level unless a table names it", () => {
    const top = [`${host}/index.ts`, `${host}/index.test.ts`, `${host}/stray-fake.ts`, `${host}/stray.mts`, `${host}/notes.md`];
    expect(unplaced([], () => true, top).filter((problem) => problem.startsWith(`${host}/`) && !problem.startsWith(`${host}/layers.ts`)).map((problem) => problem.split(":")[0]))
      .toEqual([`${host}/stray-fake.ts`, `${host}/stray.mts`, `${host}/notes.md`]);
  });

  it("places a file by the tables' own rows, never by a name every object has", () => {
    const problems = unplaced([`${host}/constructor/job.ts`], () => true, [`${host}/constructor`, `${host}/__proto__`]);
    expect(problems.filter((problem) => !problem.startsWith(`${host}/layers.ts`)).map((problem) => problem.split(":")[0]))
      .toEqual([`${host}/constructor/job.ts`, `${host}/constructor`, `${host}/__proto__`]);
  });

  it("reads every PENDING row however it is written, and names what is no row", () => {
    const table = pendingTable([
      "export const PENDING: Record<string, string> = {",
      '  "a.ts": "platform",',
      "  'b.ts': 'panes', // on its way",
      '  "c.ts":"routes", "d.ts": "core",',
      "  ...OTHER,",
      "};",
    ].join("\n"));
    expect(table.rows.map((row) => `${row.path} ${row.folder}`)).toEqual(["a.ts platform", "b.ts panes", "c.ts routes", "d.ts core"]);
    expect(table.unread).toEqual(["line 5: ...OTHER"]);
  });
});

/** A tree of files by path, each its lines; null takes the path out. */
type Tree = Record<string, string[] | null>;

/**
 * A judge of changes to what the count ratchet `json` counts, as countRatchet runs it with the real `counts` and `rule`.
 * The judge commits `start` with the `scope` files and `before` as `json` for the base, then makes the change: each of
 * `moves` with git mv, then `change` and `record` as `json`, committed unless `commit` is false. It returns what
 * exceeds its ceiling, and what the record raises above the base's.
 */
function moveJudge({ json, counts, moved: rule }: MovedCount, scope: Tree) {
  return ({ start, before, change, record, moves = [], commit = true }: {
    start: Tree; before: Record<string, number>; change: Tree; record: Record<string, number>; moves?: [string, string][]; commit?: boolean;
  }) => {
    const root = mkdtempSync(join(tmpdir(), "ovis-count-moves-"));
    try {
      const git = (...args: string[]) => gitIn(root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args);
      const put = (tree: Tree) => {
        for (const [file, text] of Object.entries(tree)) if (text === null) rmSync(join(root, file), { recursive: true, force: true });
        for (const [file, text] of Object.entries(tree)) {
          if (text === null) continue;
          mkdirSync(join(root, posix.dirname(file)), { recursive: true });
          // a file written where a folder was replaces the folder
          rmSync(join(root, file), { recursive: true, force: true });
          writeFileSync(join(root, file), `${text.join("\n")}\n`);
        }
      };
      git("init", "-q", "-b", "work");
      put({ ...scope, ...start, [json]: [JSON.stringify(before)] });
      git("add", "-A");
      git("commit", "-q", "-m", "base");
      const base = git("rev-parse", "HEAD").stdout.trim();
      for (const [from, to] of moves) {
        mkdirSync(join(root, posix.dirname(to)), { recursive: true });
        git("mv", from, to);
      }
      put({ ...change, [json]: [JSON.stringify(record)] });
      if (commit) {
        git("add", "-A");
        git("commit", "-q", "-m", "change");
      }
      return {
        grown: overCeiling(counts(root), record),
        raised: raisedAbove(record, before, renamesSince(base, root), (files) => countMoves(base, rule, before, root)(files, record)),
      };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
}

describe("suppression comments", () => {
  countRatchet({
    ...SUPPRESSION_COUNTS, what: "suppression comment",
    list: (file) => suppressions(read(file), file).map(({ line, kind }) => `${file}:${line} ${kind}`),
    instead: `Fix what the comment silences instead of turning the check off: type the value, narrow it, or handle the case the rule names. A suppression that must stay takes the place of one taken out of the same file, or moves byte for byte, with the code on its line, from a file that drops it in the same change: the old file's entry falls and the new file's takes the moved count. ${WRITE_MOVES}`,
  });

  it("counts the comments that turn a lint or type check off, whatever follows them", () => {
    const kinds = (code: string, file = "example.tsx") => suppressions(code, file).map(({ line, kind }) => `${line} ${kind}`);
    expect(kinds([
      "// @ts-ignore",
      "const a = 1; // @ts-expect-error: a wrong type on purpose",
      "/* eslint-disable no-console */",
      "// oxlint-disable-next-line no-explicit-any",
      "const view = <div>{/* biome-ignore lint/a11y: a label above */}</div>;",
      "// eslint-disable-line",
      "/**",
      " * a block whose last line turns the check off",
      " * @ts-ignore",
      " */",
      "// @ts-nocheck",
    ].join("\n"))).toEqual(["1 @ts-ignore", "2 @ts-expect-error", "3 eslint-disable", "4 oxlint-disable-next-line", "5 biome-ignore", "6 eslint-disable-line", "7 @ts-ignore", "11 @ts-nocheck"]);
  });

  it("counts no directive written in a string, a template, a regular expression or the text of another comment", () => {
    expect(suppressions([
      'const fixture = "// @ts-ignore";',
      "const template = `${fixture} // eslint-disable`;",
      "const pattern = /\\/\\/ @ts-ignore/;",
      "// Example: /* eslint-disable */ turns the check off",
      "// eslint-disabled is not a directive",
    ].join("\n"), "example.ts")).toEqual([]);
  });

  it("counts TypeScript's own spellings: a third slash and a pragma in any case", () => {
    expect(suppressions("/// @ts-ignore\n// @TS-NOCHECK\nconst a = 1;\n", "example.ts").map(({ line }) => line)).toEqual([1, 2]);
  });

  it("counts no JSX text that reads like a comment, and reads JavaScript as JavaScript", () => {
    expect(suppressions("const view = <div>// eslint-disable\n</div>;\n", "example.tsx")).toEqual([]);
    expect(suppressions("const view = <p>a</p>; // eslint-disable-line\n", "example.jsx").map(({ kind }) => kind)).toEqual(["eslint-disable-line"]);
    expect(suppressions("// @ts-ignore\nmodule.exports = 1;\n", "example.cjs").map(({ kind }) => kind)).toEqual(["@ts-ignore"]);
  });

  it("reads every file oxlint reads and every role's folder (the relay's included), less oxlint's ignore patterns", () => {
    const scanned = new Set(suppressionFiles());
    expect(scanned.has(`${posix.dirname(web)}/vite.config.ts`)).toBe(true);
    expect(scanned.has(`${scripts}/ratchets/measure.ts`)).toBe(true);
    expect([...scanned].some((file) => file.startsWith(`${relay}/`))).toBe(true);
    expect([...scanned].some((file) => file.split("/").some((part) => part === "vendor" || part === "dist"))).toBe(false);
  });

  describe("a suppression moved to another file", () => {
    const silenced = (at: number) => `export const value${at} = ${at} as number; // eslint-disable-line`;
    const kept = Array.from({ length: 10 }, (_, at) => silenced(at));
    const other = Array.from({ length: 10 }, (_, at) => `export const other${at} = "${at}" as string; // eslint-disable-line`);
    const fresh = "export const fresh = 1 as number; // eslint-disable-line";
    const plain = (name: string) => Array.from({ length: 8 }, (_, at) => `export const ${name}${at} = "${name} ${at}";`);
    const block = (rule: string) => ["/*", ` * eslint-disable ${rule}`, " */"];
    const [x, y] = [silenced(0), silenced(1)];
    const lint = (folders: string) => [JSON.stringify({ scripts: { lint: `oxlint ${folders}` } })];
    const scope: Tree = { "package.json": lint("src"), ".oxlintrc.json": ["{}"], [`${scripts}/ratchets/roots.json`]: [JSON.stringify({ tools: "tools" })] };
    const ten = { start: { "src/a.ts": kept }, before: { "src/a.ts": 10 } };
    const judge = moveJudge(SUPPRESSION_COUNTS, scope);

    it("passes a split: six lines move byte for byte to a new file, the old one drops six and the record moves six", () => {
      expect(judge({ ...ten, change: { "src/a.ts": kept.slice(0, 4), "src/b.ts": kept.slice(4) }, record: { "src/a.ts": 4, "src/b.ts": 6 } }))
        .toEqual({ grown: [], raised: [] });
    });

    it("fails a split that moves the lines but not the record", () => {
      expect(judge({ ...ten, change: { "src/a.ts": kept.slice(0, 4), "src/b.ts": kept.slice(4) }, record: { "src/a.ts": 10 } }))
        .toEqual({ grown: [["src/b.ts", 6]], raised: [] });
    });

    it("passes a move from two files at once that is not committed yet, and fails it when one line is unmatched", () => {
      const twoFiles = { start: { "src/a.ts": kept.slice(0, 5), "src/c.ts": kept.slice(5) }, before: { "src/a.ts": 5, "src/c.ts": 5 }, commit: false };
      expect(judge({ ...twoFiles, change: { "src/a.ts": kept.slice(0, 3), "src/c.ts": kept.slice(5, 8), "src/b.ts": [...kept.slice(3, 5), ...kept.slice(8)] }, record: { "src/a.ts": 3, "src/c.ts": 3, "src/b.ts": 4 } }))
        .toEqual({ grown: [], raised: [] });
      expect(judge({ ...twoFiles, change: { "src/a.ts": kept.slice(0, 3), "src/c.ts": kept.slice(5, 9), "src/b.ts": [...kept.slice(3, 5), kept[8]!, fresh] }, record: { "src/a.ts": 3, "src/c.ts": 4, "src/b.ts": 3 } }).grown)
        .toEqual([["src/b.ts", 4]]);
    });

    it("fails a fresh suppression planted in a new file", () => {
      expect(judge({ ...ten, change: { "src/b.ts": [fresh] }, record: { "src/a.ts": 10 } }).grown).toEqual([["src/b.ts", 1]]);
    });

    it("fails a split that moves five lines and adds one fresh, in the count and in the record", () => {
      const change = { "src/a.ts": kept.slice(0, 5), "src/b.ts": [...kept.slice(5), fresh] };
      expect(judge({ ...ten, change, record: { "src/a.ts": 10 } }).grown).toEqual([["src/b.ts", 6]]);
      expect(judge({ ...ten, change, record: { "src/a.ts": 4, "src/b.ts": 6 } }).raised).toEqual(["src/b.ts: 6, the base has 0"]);
    });

    it("fails a copy: the lines appear in the new file and the old one keeps them", () => {
      expect(judge({ ...ten, change: { "src/b.ts": kept.slice(4) }, record: { "src/a.ts": 10 } }).grown).toEqual([["src/b.ts", 6]]);
    });

    it("fails a moved line whose code changed, though its comment is the same", () => {
      const change = { "src/a.ts": kept.slice(0, 9), "src/b.ts": [kept[9]!.replace("as number", "as never")] };
      expect(judge({ ...ten, change, record: { "src/a.ts": 10 } }).grown).toEqual([["src/b.ts", 1]]);
      expect(judge({ ...ten, change, record: { "src/a.ts": 9, "src/b.ts": 1 } }).raised).toEqual(["src/b.ts: 1, the base has 0"]);
    });

    it("fails a move from a file whose count did not drop by the lines it gave", () => {
      const refilled = [...kept.slice(0, 4), ...Array.from({ length: 6 }, (_, at) => silenced(at + 10))];
      expect(judge({ ...ten, change: { "src/a.ts": refilled, "src/b.ts": kept.slice(4) }, record: { "src/a.ts": 10 } }).grown).toEqual([["src/b.ts", 6]]);
    });

    it("fails a record that raises a file no move went into", () => {
      expect(judge({ ...ten, change: { "src/b.ts": [fresh] }, record: { "src/a.ts": 9, "src/b.ts": 1 } }).raised).toEqual(["src/b.ts: 1, the base has 0"]);
    });

    describe("in the record check, with the destination's ceiling raised and the total kept flat by another file", () => {
      const flat = { start: { "src/a.ts": kept, "src/e.ts": other }, before: { "src/a.ts": 10, "src/e.ts": 10 }, record: { "src/a.ts": 10, "src/e.ts": 4, "src/b.ts": 6 } };

      it("fails a copy", () => {
        expect(judge({ ...flat, change: { "src/b.ts": kept.slice(4), "src/e.ts": other.slice(0, 4) } })).toEqual({ grown: [], raised: ["src/b.ts: 6, the base has 0"] });
      });

      it("fails a donor refilled with fresh lines, whose count did not drop", () => {
        const refilled = [...kept.slice(0, 4), ...Array.from({ length: 6 }, (_, at) => silenced(at + 10))];
        expect(judge({ ...flat, change: { "src/a.ts": refilled, "src/b.ts": kept.slice(4), "src/e.ts": other.slice(0, 4) } })).toEqual({ grown: [], raised: ["src/b.ts: 6, the base has 0"] });
      });

      it("fails a donor whose count dropped but whose record entry did not", () => {
        expect(judge({ ...flat, change: { "src/a.ts": kept.slice(0, 4), "src/b.ts": kept.slice(4), "src/e.ts": other.slice(0, 4) } })).toEqual({ grown: [], raised: ["src/b.ts: 6, the base has 0"] });
      });

      it("fails one line claimed by two new files, crediting neither", () => {
        expect(judge({ ...flat, change: { "src/a.ts": kept.slice(0, 9), "src/b.ts": [kept[9]!], "src/c.ts": [kept[9]!], "src/e.ts": other.slice(0, 9) }, record: { "src/a.ts": 9, "src/e.ts": 9, "src/b.ts": 1, "src/c.ts": 1 } }))
          .toEqual({ grown: [], raised: ["src/b.ts: 1, the base has 0", "src/c.ts: 1, the base has 0"] });
      });

      describe("from a file left as a stub that loads two copies of it", () => {
        const stub = {
          start: { "src/a.ts": [...plain("a"), x], "src/e.ts": [y, ...plain("e")] }, before: { "src/a.ts": 1, "src/e.ts": 1 },
          copies: { "src/a.ts": ['import "./b.ts";', 'import "./c.ts";'], "src/b.ts": plain("a"), "src/c.ts": plain("a"), "src/e.ts": plain("e") },
        };

        it("fails one base suppression given twice, once through each copy", () => {
          expect(judge({ ...stub, change: { ...stub.copies, "src/d.ts": [x], "src/f.ts": [x] }, record: { "src/d.ts": 1, "src/f.ts": 1 } }))
            .toEqual({ grown: [], raised: ["src/d.ts: 1, the base has 0", "src/f.ts: 1, the base has 0"] });
        });

        it("passes the base suppression moved once", () => {
          expect(judge({ ...stub, change: { ...stub.copies, "src/d.ts": [x] }, record: { "src/d.ts": 1 } })).toEqual({ grown: [], raised: [] });
        });
      });
    });

    it("fails a renamed file whose suppression is copied to a new file while an unrelated one is taken out", () => {
      const renamed = { start: { "src/a.ts": [...plain("a"), x], "src/d.ts": [y, ...plain("d")] }, before: { "src/a.ts": 1, "src/d.ts": 1 }, moves: [["src/a.ts", "src/b.ts"]] as [string, string][], record: { "src/b.ts": 1, "src/c.ts": 1 } };
      expect(judge({ ...renamed, change: { "src/c.ts": [x], "src/d.ts": plain("d") } })).toEqual({ grown: [], raised: ["src/c.ts: 1, the base has 0"] });
      // the renamed file swaps its line for a fresh one: the line it gave away was never a drop
      expect(judge({ ...renamed, change: { "src/b.ts": [...plain("a"), fresh], "src/c.ts": [x], "src/d.ts": plain("d") } })).toEqual({ grown: [], raised: ["src/c.ts: 1, the base has 0"] });
    });

    it("fails a copy that the old file loads and keeps, given the old file's entry while another file drops as many", () => {
      const body = [x, y, ...plain("a")];
      const copied = { start: { "src/a.ts": body, "src/d.ts": [...other.slice(0, 2), ...plain("d")] }, before: { "src/a.ts": 2, "src/d.ts": 2 }, record: { "src/a.ts": 2, "src/b.ts": 2 } };
      expect(judge({ ...copied, change: { "src/a.ts": ['import "./b.ts";', ...body], "src/b.ts": body, "src/d.ts": plain("d") } }))
        .toEqual({ grown: [], raised: ["src/a.ts and src/b.ts: 4 together, the base has 2 for src/a.ts"] });
    });

    it("matches a block comment by every line it spans, so one whose directive changed fails and one moved whole passes", () => {
      const multiline = { start: { "src/a.ts": [...block("no-console"), ...plain("a")] }, before: { "src/a.ts": 1 }, record: { "src/b.ts": 1 } };
      expect(judge({ ...multiline, change: { "src/a.ts": plain("a"), "src/b.ts": [...block("no-debugger"), ...plain("b")] } })).toEqual({ grown: [], raised: ["src/b.ts: 1, the base has 0"] });
      expect(judge({ ...multiline, change: { "src/a.ts": plain("a"), "src/b.ts": [...block("no-console"), ...plain("b")] } })).toEqual({ grown: [], raised: [] });
    });

    it("passes a move whose lines must be assigned to their donors in another order than the files are read, within and across new files", () => {
      const twoDonors = { start: { "src/a.ts": [x, y, ...plain("a")], "src/b.ts": [x, ...plain("b")] }, before: { "src/a.ts": 2, "src/b.ts": 1 } };
      expect(judge({ ...twoDonors, change: { "src/a.ts": [...plain("a"), fresh], "src/b.ts": plain("b"), "src/c.ts": [x, y] }, record: { "src/a.ts": 1, "src/c.ts": 2 } }))
        .toEqual({ grown: [], raised: [] });
      expect(judge({ ...twoDonors, change: { "src/a.ts": [...plain("a"), fresh], "src/b.ts": plain("b"), "src/c.ts": [x], "src/d.ts": [y] }, record: { "src/a.ts": 1, "src/c.ts": 1, "src/d.ts": 1 } }))
        .toEqual({ grown: [], raised: [] });
    });

    it("fails a move from a file the count did not read at the base, though a change of scope reads it now", () => {
      expect(judge({
        start: { "lib/x.ts": [x, ...plain("x")], "src/k.ts": [y, ...plain("k")] }, before: { "src/k.ts": 1 },
        change: { "package.json": lint("src lib"), "lib/x.ts": plain("x"), "src/k.ts": plain("k"), "src/c.ts": [x] }, record: { "src/c.ts": 1 },
      })).toEqual({ grown: [], raised: ["src/c.ts: 1, the base has 0"] });
    });

    it("reads a source path that is a folder now as taken out", () => {
      expect(judge({
        start: { "src/a.ts": [x, ...plain("a")] }, before: { "src/a.ts": 1 },
        change: { "src/a.ts": null, "src/a.ts/index.ts": [x, ...plain("index")] }, record: { "src/a.ts/index.ts": 1 },
      })).toEqual({ grown: [], raised: [] });
    });

    it("reads a source whose folder is a file now as taken out", () => {
      expect(judge({
        start: { "src/old/a.ts": [x, ...plain("a")] }, before: { "src/old/a.ts": 1 },
        change: { "src/old": ["the folder is a file now"], "src/b.ts": [x, ...plain("b")] }, record: { "src/b.ts": 1 },
      })).toEqual({ grown: [], raised: [] });
    });
  });
});

describe("agent folders", () => {
  let found: ReturnType<typeof agentFolderImports> | undefined;
  const crossings = () => (found ??= agentFolderCrossings());
  const counts = (): Record<string, number> => countByFile(crossings());
  const INSTEAD = `An agent's folder under ${AGENTS}/ imports its own folder and ${AGENTS}/common/ only, and common imports no agent's folder: move what two agents share into common (or down to platform), hand an agent's own reader in from the caller, and put a table that names several agents directly in ${AGENTS}/, for the layers above.`;

  countRatchet({
    json: AGENT_FOLDERS, what: "import of another agent's folder", counts,
    list: (file) => crossings().filter((crossing) => crossing.from === file).map((crossing) => `${crossing.from}:${crossing.line} imports ${crossing.to}`),
    instead: INSTEAD,
  });
  noCopiedEntries(AGENT_FOLDERS);

  it("counts a type, a re-export, an import(), a folder's index and a top-level table, never common or a test", () => {
    const a = `${AGENTS}/alpha`, b = `${AGENTS}/beta`, common = `${AGENTS}/common`;
    const code: Record<string, string> = {
      [`${a}/reader.ts`]: [
        'import type { BetaTurn } from "../beta/turns.ts";',
        'export { betaName } from "../beta/names.js";',
        'export const later = () => import("../beta/late.ts");',
        'import { beta } from "../beta";',
        'import { TABLE } from "../tables.ts";',
        'import { shared } from "../common/shared.ts";',
        'import { own } from "./own.ts";',
        'import { helper } from "../beta/helper.mjs";',
      ].join("\n"),
      [`${a}/own.ts`]: "export const own = 1;",
      [`${a}/reader.test.ts`]: 'import { betaName } from "../beta/names.ts";',
      [`${b}/turns.ts`]: "export type BetaTurn = number;",
      [`${b}/names.ts`]: "export const betaName = 1;",
      [`${b}/late.ts`]: "export const late = 1;",
      [`${b}/index.ts`]: "export const beta = 1;",
      [`${b}/helper.mjs`]: "export const helper = 1;",
      [`${common}/shared.ts`]: 'import { betaName } from "../beta/names.ts";\nexport const shared = betaName;',
      [`${AGENTS}/tables.ts`]: 'import { betaName } from "./beta/names.ts";\nexport const TABLE = [betaName];',
    };
    expect(agentFolderImports(Object.keys(code), (file) => code[file]!, AGENTS).map(({ from, line, to }) => `${from}:${line} ${to}`)).toEqual([
      `${a}/reader.ts:1 ${b}/turns.ts`,
      `${a}/reader.ts:2 ${b}/names.ts`,
      `${a}/reader.ts:3 ${b}/late.ts`,
      `${a}/reader.ts:4 ${b}/index.ts`,
      `${a}/reader.ts:5 ${AGENTS}/tables.ts`,
      `${a}/reader.ts:8 ${b}/helper.mjs`,
      `${common}/shared.ts:1 ${b}/names.ts`,
    ]);
  });
});

/** The shortest chain of imports in `graph` from `file` back to it through `members`. */
function loopThrough(file: string, graph: ReadonlyMap<string, readonly string[]>, members: readonly string[]): string[] {
  const cameFrom = new Map<string, string>();
  for (const queue = [file]; queue.length;) {
    const at = queue.shift()!;
    for (const next of graph.get(at) ?? []) {
      if (next === file) {
        const chain = [at];
        while (chain[0] !== file) chain.unshift(cameFrom.get(chain[0]!)!);
        return [...chain, file];
      }
      if (members.includes(next) && !cameFrom.has(next)) {
        cameFrom.set(next, at);
        queue.push(next);
      }
    }
  }
  return [];
}

describe("import cycles", () => {
  // A cycle is told by its sorted list of files. One that splits, or loses a file, stays within its record; a record
  // left larger than its cycle is no failure, since ratchets/tighten.ts writes the cycles as they are now.
  const recorded = JSON.parse(read(CYCLES)) as string[][];
  const within = (cycle: readonly string[], record: readonly (readonly string[])[]): boolean =>
    record.some((known) => cycle.every((file) => known.includes(file)));
  /** The files two cycles of `record` both list: the cycles of a graph share no file, so a second row holding one is no cycle of the code. */
  const inTwo = (record: readonly (readonly string[])[]): string[] => {
    const first = new Map<string, readonly string[]>();
    return record.flatMap((cycle) => cycle.flatMap((file) => {
      const other = first.get(file);
      if (other === undefined) { first.set(file, cycle); return []; }
      return [`${file}: in ${JSON.stringify(other)} and ${JSON.stringify(cycle)}`];
    }));
  };

  /** The rows of `record` that no cycle of the code could be: a file in two rows, or a row of fewer than two files. */
  const badRows = (record: readonly (readonly string[])[]): string[] => [...inTwo(record), ...record.filter((cycle) => cycle.length < 2).map((cycle) => `${JSON.stringify(cycle)}: no cycle`)];

  it(`lists each file in one cycle of ${CYCLES} at most, and no row of fewer than two files`, () => {
    fail(badRows(recorded),
      `The cycles in ${CYCLES} share no file, as the code's own cycles do, and each holds two files or more: these rows break that. Keep each file in the one cycle the code has.`);
  });

  it("finds a file two recorded cycles list", () => {
    expect(inTwo([["a.ts", "b.ts", "c.ts"], ["d.ts", "e.ts"]])).toEqual([]);
    // both files of [a, b] renamed and both rows kept: disjoint as written, the same cycle under the base's names
    const renames = new Map([["x.ts", "a.ts"], ["y.ts", "b.ts"]]);
    expect(inTwo([["a.ts", "b.ts"], ["x.ts", "y.ts"]].map((cycle) => cycle.map((file) => renames.get(file) ?? file))).length).toBe(2);
    expect(inTwo([["a.ts", "b.ts", "c.ts"], ["a.ts", "b.ts"]])).toEqual(['a.ts: in ["a.ts","b.ts","c.ts"] and ["a.ts","b.ts"]', 'b.ts: in ["a.ts","b.ts","c.ts"] and ["a.ts","b.ts"]']);
    expect(badRows([["a.ts", "b.ts"], ["c.ts"]])).toEqual(['["c.ts"]: no cycle']);
    expect(badRows([["a.ts", "b.ts"], ["b.ts", "d.ts"]])).toEqual(['b.ts: in ["a.ts","b.ts"] and ["b.ts","d.ts"]']);
  });

  it("holds a cycle the record holds, split or smaller, and refuses one it does not", () => {
    expect(within(["a.ts", "b.ts"], [["a.ts", "b.ts", "c.ts"]])).toBe(true);
    expect(within(["a.ts", "d.ts"], [["a.ts", "b.ts", "c.ts"], ["d.ts", "e.ts"]])).toBe(false);
  });

  it(`adds no cycle of value imports among ${named(host)}, ${named(web)}, ${named(shared)}, ${named(hc)} and ${named(relay)} that ${CYCLES} does not hold`, () => {
    const graph = cycleGraph();
    const cycles = importCycles(graph);
    fail(cycles.filter((cycle) => !within(cycle, recorded)).map((cycle) => {
      const known = recorded.filter((old) => old.some((file) => cycle.includes(file))).flat();
      const joined = cycle.filter((file) => !known.includes(file));
      const what = joined.length === cycle.length ? "a new cycle" : joined.length ? `joined by ${joined.join(", ")}` : "recorded cycles joined into one";
      return `${cycle.length} files, ${what}: ${loopThrough(joined[0] ?? cycle[0]!, graph, cycle).join(" → ")}`;
    }), `These files now import each other in a loop that ${CYCLES} does not record. Cut the loop: move what both sides need into a module that imports neither, or import only types (\`import type\`). Never add to the record; a file of a recorded cycle renamed with git mv takes its place there under the new name.`);
  });

  it(`records no cycle or file that ${CYCLES} at the ratchets' base lacks`, () => {
    const base = ratchetBase();
    const text = base === null ? null : atBase(base, CYCLES);
    if (base === null || text === null) return;
    const before = JSON.parse(text) as string[][];
    const renames = renamesSince(base);
    const asBefore = recorded.map((cycle) => cycle.map((file) => renames.get(file) ?? file));
    fail([...recorded.filter((_, at) => !within(asBefore[at]!, before)).map((cycle) => JSON.stringify(cycle)), ...inTwo(asBefore).map((line) => `under the base's names, ${line}`)],
      `${CYCLES} may only lose cycles and files: cut the loop instead of recording it. A file renamed with git mv takes its place in the record under the new name, and leaves the old one.`);
  });

  it("finds a loop of value imports, a dynamic one and one through a folder's index included, and none through types alone", () => {
    const code: Record<string, string> = {
      [`${host}/a.ts`]: "import { b } from \"./b.ts\";\nexport const a = b;",
      [`${host}/b.ts`]: "export const b = 1;\nexport const later = () => import(\"./a.ts\");",
      [`${host}/c.ts`]: "import type { D } from \"./d.ts\";\nimport { type E } from \"./e.ts\";\nexport type C = D | E | import(\"./e.ts\").E;",
      [`${host}/d.ts`]: "import { c } from \"./c.ts\";\nexport type D = typeof c;",
      [`${host}/e.ts`]: "export { type C } from \"./c.ts\";\nexport type E = 1;",
      [`${host}/f.ts`]: "import { g } from \"./g.js\";\nexport const f = g;",
      [`${host}/g.ts`]: "import { f } from \"./f\";\nexport const g = () => f;",
      [`${host}/h.ts`]: "import { i } from \"./i\";\nexport const h = () => i;",
      [`${host}/i/index.tsx`]: "import { h } from \"../h.ts\";\nexport const i = h;",
    };
    const graph = valueImports(Object.keys(code), (file) => code[file]!);
    expect(importCycles(graph)).toEqual([[`${host}/a.ts`, `${host}/b.ts`], [`${host}/f.ts`, `${host}/g.ts`], [`${host}/h.ts`, `${host}/i/index.tsx`]]);
    expect(loopThrough(`${host}/b.ts`, graph, [`${host}/a.ts`, `${host}/b.ts`])).toEqual([`${host}/b.ts`, `${host}/a.ts`, `${host}/b.ts`]);
  });
});

/** The files the project at `project` checks, as paths from `root`: tsc's own reading of its include, exclude and extends. */
const checked = (project: string, root: string = repo): string[] => {
  const file = join(root, project);
  const { config, error } = ts.readConfigFile(file, ts.sys.readFile);
  if (error) throw new Error(`${project}: ${ts.flattenDiagnosticMessageText(error.messageText, "\n")}`);
  return ts.parseJsonConfigFileContent(config, ts.sys, posix.dirname(file), undefined, file).fileNames.map((name) => relative(root, name).split("\\").join("/"));
};

describe("the tools typecheck", () => {
  const TOOLS = [scripts, integrations, site];
  const NATIVE_SCRIPTS = `${native}/scripts`;
  const ROOTS = [...TOOLS.flatMap((role) => folders(role)), NATIVE_SCRIPTS];
  /**
   * What tsconfig.tools.json includes of each root: a root whose sources a project of the build checks (its own
   * tsconfig.json in tsconfig.build.json, as apps/cli has) gives it its tests alone, which read those sources; every other
   * root, whole.
   */
  const builtRoots = ((JSON.parse(read("tsconfig.build.json")) as { references?: { path: string }[] }).references ?? [])
    .map(({ path }) => posix.normalize(path)).filter((path) => path.endsWith("/tsconfig.json")).map((path) => posix.dirname(path));
  const INCLUDE = ROOTS.map((root) => builtRoots.includes(root) ? `${root}/**/*.test.ts` : root);
  /** Every project tsconfig.build.json lists, a folder reference read as its tsconfig.json. */
  const buildProjects = ((JSON.parse(read("tsconfig.build.json")) as { references?: { path: string }[] }).references ?? [])
    .map(({ path }) => posix.normalize(path)).map((path) => path.endsWith(".json") ? path : `${path}/tsconfig.json`);
  const isTest = (file: string): boolean => /\.test\.tsx?$/.test(file);
  /**
   * The files of a root the build's projects check that would go unchecked: a source no build project takes, or a
   * test the tools project does not take (the root's tests are its only, since the root is included by them).
   */
  const uncovered = (sources: readonly string[], built: readonly (readonly string[])[], tools: readonly string[]): string[] => [
    ...sources.filter((file) => !isTest(file) && !built.some((files) => files.includes(file))).map((file) => `${file}: no project of tsconfig.build.json checks it`),
    ...sources.filter((file) => isTest(file) && !tools.includes(file)).map((file) => `${file}: tsconfig.tools.json does not check it`),
  ];
  /** The tracked .ts/.tsx files under the roots of the checkout at `cwd` that are hidden or in a hidden folder; `-z`, since git quotes a name with non-ASCII bytes. */
  const hiddenSources = (cwd: string): string[] =>
    gitIn(cwd, "ls-files", "-z", ...ROOTS).stdout.split("\0").filter((file) => /\.tsx?$/.test(file) && /(^|\/)\./.test(file));
  const config = JSON.parse(read("tsconfig.tools.json")) as { extends?: unknown; include?: unknown; exclude?: unknown; files?: unknown; compilerOptions?: unknown };
  const excluded = (json: string): string[] | null => {
    const list = (JSON.parse(json) as { exclude?: unknown }).exclude;
    return Array.isArray(list) ? list as string[] : null;
  };
  const added = (now: readonly string[], before: readonly string[], renames: ReadonlyMap<string, string>): string[] =>
    now.filter((file) => !before.includes(file) && !before.includes(renames.get(file) ?? ""));
  /**
   * The exclude entries that take out a file the base checked: those its exclude list lacks but a renamed file's. Null
   * when the base has no exclude list: every base since main went green with the list (dad4ce663) has one, and the
   * file list before it cannot say what the folder include checks now.
   */
  const uncheckedNow = (now: readonly string[], baseJson: string, renames: ReadonlyMap<string, string>): string[] | null => {
    const base = JSON.parse(baseJson) as { exclude?: unknown };
    return Array.isArray(base.exclude) ? added(now, base.exclude as string[], renames) : null;
  };
  const now = excluded(read("tsconfig.tools.json")) ?? [];
  /** The tracked probes of the checkout at `cwd`, which the tools typecheck leaves out by their name. */
  const trackedProbes = (cwd: string): string => gitIn(cwd, "ls-files", `${scripts}/*.tmp.ts`).stdout.trim();
  /** Each .tsx of `sources` beside a .ts of its name, which tsc's folder include leaves unchecked. */
  const shadowed = (sources: readonly string[]): string[] => sources.filter((file) => file.endsWith(".tsx") && sources.includes(file.replace(/\.tsx$/, ".ts")));
  const NOCHECK = /^\s*(?:\/\/+|\/\*+)\s*@ts-nocheck\b/m;
  /** The entries of an exclude list that name no file `exists` finds; a glob names none to check. */
  const goneEntries = (list: readonly string[], exists: (file: string) => boolean): string[] => list.filter((file) => !file.includes("*") && !exists(file));

  it("excludes no more files than at the ratchets' base", () => {
    const base = ratchetBase();
    if (base === null) return;
    const json = atBase(base, "tsconfig.tools.json");
    const offenders = json === null ? null : uncheckedNow(now, json, renamesSince(base));
    if (offenders === null) throw new Error(`tsconfig.tools.json at ${base} has no exclude list to compare with: keep the list in it, empty when every file is fixed.`);
    fail(offenders, "The exclude list of tsconfig.tools.json may only shrink: fix the type errors `bun run typecheck` reports in these files instead of excluding them. A renamed file (renamed with `git mv`, or with the rename staged, so git sees it) takes its entry along under the new path.");
  });

  it("compares only with a base's exclude list: a base with the old file list has none, and fails", () => {
    expect(uncheckedNow([`${scripts}/c.ts`], JSON.stringify({ exclude: [] }), new Map())).toEqual([`${scripts}/c.ts`]);
    expect(uncheckedNow([], JSON.stringify({ files: [`${scripts}/a.ts`] }), new Map())).toBeNull();
  });

  it("tells a new entry from a renamed file's, whatever the list's length", () => {
    const renames = new Map([[`${scripts}/renamed.ts`, `${scripts}/b.ts`], [`${scripts}/moved.ts`, `${scripts}/never-excluded.ts`]]);
    expect(added([`${scripts}/a.ts`, `${scripts}/new.ts`], [`${scripts}/a.ts`], renames)).toEqual([`${scripts}/new.ts`]);
    expect(added([`${scripts}/a.ts`, `${scripts}/new.ts`], [`${scripts}/a.ts`, `${scripts}/b.ts`], renames)).toEqual([`${scripts}/new.ts`]);
    expect(added([`${scripts}/a.ts`, `${scripts}/renamed.ts`], [`${scripts}/a.ts`, `${scripts}/b.ts`], renames)).toEqual([]);
    expect(added([`${scripts}/a.ts`, `${scripts}/moved.ts`], [`${scripts}/a.ts`, `${scripts}/b.ts`], renames)).toEqual([`${scripts}/moved.ts`]);
    expect(added([`${scripts}/a.ts`], [`${scripts}/a.ts`, `${scripts}/b.ts`], renames)).toEqual([]);
  });

  it("checks each file of a root that a project of the build owns: its sources in a build project, its tests in the tools typecheck", () => {
    const built = buildProjects.map((project) => checked(project));
    const tools = checked("tsconfig.tools.json");
    const sources = builtRoots.filter((root) => ROOTS.includes(root)).flatMap((root) => files(`${root}/**/*.{ts,tsx}`));
    expect(sources.length).toBeGreaterThan(0);
    fail(uncovered(sources, built, tools),
      "Check these files: put a source in its root's project (or another project of tsconfig.build.json), and a test where tsconfig.tools.json's include takes it. A file left out of both is never typechecked.");
  });

  it("finds a root's source no build project takes, and a test the tools typecheck does not", () => {
    const sources = ["r/a.ts", "r/b.ts", "r/b.tsx", "r/a.test.ts", "r/c.test.ts"];
    expect(uncovered(sources, [["r/a.ts"], ["r/b.tsx"]], ["r/a.test.ts"])).toEqual([
      "r/b.ts: no project of tsconfig.build.json checks it",
      "r/c.test.ts: tsconfig.tools.json does not check it",
    ]);
  });

  it("checks every root, with nothing beside the exclude list taking a file out", () => {
    expect(sorted(config.include), `tsconfig.tools.json checks the folders ${ROOTS.join(", ")}, whole or, where a project of the build checks the sources, by their tests: keep "include" to ${INCLUDE.join(", ")}.`).toEqual(sorted(INCLUDE));
    expect(config.files, "tsconfig.tools.json names no files: a file under its roots is checked without being listed.").toBeUndefined();
    expect([config.extends, config.compilerOptions], "tsconfig.tools.json loosens nothing of tsconfig.json: it extends it and only adds noEmit.").toEqual(["./tsconfig.json", { noEmit: true }]);
    expect(Array.isArray(config.exclude), "Keep the exclude list in tsconfig.tools.json, empty when every file is fixed: the next change compares with it.").toBe(true);
    const inherited = (JSON.parse(read("tsconfig.json")) as { compilerOptions?: Record<string, unknown> }).compilerOptions ?? {};
    expect([inherited["strict"], inherited["noCheck"]], "tsconfig.json, which both typechecks extend, keeps full checking: strict, and no noCheck.").toEqual([true, undefined]);
    expect(trackedProbes(repo), `A tracked ${scripts}/*.tmp.ts is not typechecked: that name is for untracked probes, so give a script another name.`).toBe("");
    // one glob per root: Bun.Glob reads no slash inside braces; the untracked probes are not checked
    const sources = [...TOOLS.flatMap((role) => under([role], "**/*.{ts,tsx}")), ...files(`${NATIVE_SCRIPTS}/**/*.{ts,tsx}`)].filter((file) => !(posix.dirname(file) === scripts && /.\.tmp\.ts$/.test(posix.basename(file))));
    expect(sources.length).toBeGreaterThan(400);
    fail(hiddenSources(repo),
      "Rename these: tsc's folder include skips a hidden file or folder, so this file would never be typechecked.");
    fail(shadowed(sources),
      "Rename one of each pair: beside a .ts of the same name, tsc's folder include leaves the .tsx unchecked.");
    fail(sources.filter((file) => NOCHECK.test(read(file))),
      "Fix the type errors in these files instead of `// @ts-nocheck`: a file under the tools typecheck's roots is checked, or listed in its exclude list until it is fixed.");
  });

  it("finds a hidden file whatever its name", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-hidden-sources-"));
    try {
      mkdirSync(join(root, scripts), { recursive: true });
      for (const name of [".x.ts", ".숨김.ts", "plain.ts"]) writeFileSync(join(root, scripts, name), "");
      gitIn(root, "init", "-q");
      gitIn(root, "config", "core.quotePath", "true");
      gitIn(root, "add", scripts);
      expect(hiddenSources(root)).toEqual([`${scripts}/.x.ts`, `${scripts}/.숨김.ts`]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("finds a tracked probe, a .tsx beside its .ts, a @ts-nocheck and an excluded file that is gone", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-tracked-probe-"));
    try {
      mkdirSync(join(root, scripts), { recursive: true });
      writeFileSync(join(root, scripts, "probe.tmp.ts"), "");
      gitIn(root, "init", "-q");
      expect(trackedProbes(root)).toBe("");
      gitIn(root, "add", scripts);
      expect(trackedProbes(root)).toBe(`${scripts}/probe.tmp.ts`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(shadowed([`${scripts}/a.ts`, `${scripts}/a.tsx`, `${scripts}/b.tsx`])).toEqual([`${scripts}/a.tsx`]);
    expect(["// @ts-nocheck\nexport {};", "/* @ts-nocheck */", "const note = \"no @ts-nocheck here\";"].map((code) => NOCHECK.test(code))).toEqual([true, true, false]);
    expect(goneEntries([`${scripts}/kept.ts`, `${scripts}/gone.ts`, `${scripts}/*.tmp.ts`], (file) => file.endsWith("kept.ts"))).toEqual([`${scripts}/gone.ts`]);
  });

  it("excludes only files that exist", () => {
    fail(goneEntries(now, (file) => existsSync(join(repo, file))),
      "Remove these entries from the exclude list of tsconfig.tools.json: the files are gone. A renamed file that still has type errors keeps its entry under the new path.");
  });
});

/** The packages' environments: each package is a project of its own per environment it runs in. */
const packages = posix.dirname(HOME.shared);
type Environment = "web" | "bun";
const VENDOR = within(shared, "vendor/paseo-e2ee");
const build = JSON.parse(read("tsconfig.build.json")) as { files?: unknown; references?: { path: string }[] };
/** The references of the project at `project`, as repository paths. */
const referencesOf = (project: string, config: { references?: unknown }): string[] =>
  ((config.references ?? []) as { path: string }[]).map(({ path }) => posix.normalize(posix.join(posix.dirname(project), path)));
/** Every project a chain of references from `from` reaches, as config paths (a reference to a folder is its tsconfig.json). */
const reachedProjects = (from: string, configOf: (project: string) => { references?: unknown }): string[] => {
  const seen = new Set<string>();
  const queue = [from];
  for (let project = queue.shift(); project !== undefined; project = queue.shift()) {
    for (const reference of referencesOf(project, configOf(project))) {
      const config = reference.endsWith(".json") ? reference : `${reference}/tsconfig.json`;
      if (seen.has(config)) continue;
      seen.add(config);
      queue.push(config);
    }
  }
  return [...seen].sort();
};
/**
 * The package projects among `projects`, by environment: every package's own (<package>/tsconfig.web.json,
 * <package>/tsconfig.bun.json). A package project named for neither environment is `unnamed`: no environment's rules would read it. The vendor is the upstream boundary, not a
 * package environment.
 */
const packageProjects = (projects: readonly string[]) => {
  const byFlavor: Record<Environment, string[]> = { web: [], bun: [] };
  const unnamed: string[] = [];
  for (const project of projects) {
    if (!project.startsWith(`${packages}/`) || project === `${VENDOR}/tsconfig.json`) continue;
    const name = /^tsconfig\.(web|bun)\.json$/.exec(posix.basename(project))?.[1] as Environment | undefined;
    if (name === undefined) unnamed.push(project);
    else byFlavor[name].push(project);
  }
  return { byFlavor, unnamed };
};
/** The config at `project` (from `root`) as tsc reads it: JSONC, so a comment or a trailing comma is read; one it cannot read fails, naming it. */
const readProject = (project: string, root: string = repo): Record<string, unknown> => {
  const { config, error } = ts.readConfigFile(join(root, project), (path) => ts.sys.readFile(path));
  if (error) throw new Error(`${project}: ${ts.flattenDiagnosticMessageText(error.messageText, "\n")}`);
  return config as Record<string, unknown>;
};
const BUILT_PACKAGES = packageProjects(reachedProjects("tsconfig.build.json", (project) => readProject(project)));
const PACKAGE_PROJECTS = BUILT_PACKAGES.byFlavor;
/** The options a project of the build adds to what it checks: it writes its declarations under .tsbuild/, never beside the sources. */
const BUILD_OPTIONS = ["composite", "declaration", "emitDeclarationOnly", "noEmit", "outDir", "rootDir", "tsBuildInfoFile"];
/** The type-checking flags the tsconfig-flags guard requires and records per project (its FLAGS): not this file's to refuse. */
const CHECK_FLAGS = ["strict", "noUncheckedIndexedAccess", "verbatimModuleSyntax", "exactOptionalPropertyTypes"];
const builds = (project: string, options: Record<string, unknown> = {}): void => {
  expect(referencesOf("tsconfig.build.json", build), `tsconfig.build.json lists ${project}: bun run typecheck builds it.`).toContain(project);
  expect([options["composite"], options["noEmit"], options["emitDeclarationOnly"], String(options["outDir"]).split("/").includes(".tsbuild")], `${project} is a composite project that writes only declarations, under .tsbuild/.`).toEqual([true, false, true, true]);
};

describe("the build", () => {
  it("is what bun run typecheck builds, before it checks the tests and the scripts", () => {
    expect(build.files, "tsconfig.build.json checks nothing of its own: it lists the projects.").toEqual([]);
    const text = read(`${scripts}/typecheck.ts`);
    expect(read(`${scripts}/declarations.ts`), "bun run typecheck builds tsconfig.build.json, declarations only: the vendor's own config emits JavaScript, and the build cache takes nothing but declarations in its dist/.").toContain('["-b", "tsconfig.build.json", "--emitDeclarationOnly"]');
    expect(text, `bun run typecheck runs that declaration build (${scripts}/declarations.ts) first.`).toContain("await run(DECLARATION_BUILD);");
    expect(read(`${scripts}/declarations.ts`), "bun run typecheck checks the tests (tsconfig.json) and the scripts (tsconfig.tools.json).").toContain('TYPECHECK_PROJECTS = [["tsconfig.json", "base"], ["tsconfig.tools.json", "tools"]]');
    expect(text, `bun run typecheck checks each of those projects (${scripts}/declarations.ts).`).toContain("TYPECHECK_PROJECTS.map(([project, name]) =>");
  });
});

describe("the packages' projects", () => {
  type Flavor = { compilerOptions?: { lib?: string[]; types?: string[] } & Record<string, unknown>; references?: unknown };
  const flavor = (project: string, root: string = repo): Flavor => readProject(project, root) as Flavor;
  /** The package files neither project checks, test code left aside: those would never be checked in an environment. */
  const unchecked = (sources: readonly string[], projects: readonly (readonly string[])[]): string[] =>
    sources.filter((file) => !isTestCode(file) && !projects.some((files) => files.includes(file)));

  it("check the browser's packages without Bun or Node, and Bun's without the DOM", () => {
    fail(BUILT_PACKAGES.unnamed,
      `Name these package projects tsconfig.web.json (the browser's) or tsconfig.bun.json (Bun's), each with its environment's lib and types: a package project the build reaches under another name escapes both environments' rules.`);
    for (const [name, projects] of Object.entries(PACKAGE_PROJECTS)) {
      for (const project of projects) {
        const config = flavor(project);
        builds(project, config.compilerOptions);
        expect(referencesOf(project, config).filter((reference) => reference !== VENDOR && !projects.includes(reference)), `${project} reads the vendor and the other ${name} package projects through their built declarations, and nothing else.`).toEqual([]);
      }
    }
    for (const project of PACKAGE_PROJECTS.web) {
      const { compilerOptions } = flavor(project);
      expect([compilerOptions?.lib?.includes("DOM"), compilerOptions?.types?.filter((name) => /^(?:bun|bun-types|node)$/.test(name))], `${project} has the DOM and no Bun or Node types: a package file the browser imports must not call them.`).toEqual([true, []]);
    }
    for (const project of PACKAGE_PROJECTS.bun) {
      const { compilerOptions } = flavor(project);
      expect([compilerOptions?.lib, compilerOptions?.types], `${project} has ES2022 and Bun's types alone: a package file the server or the terminal screen imports must not use document or window.`).toEqual([["ES2022"], ["bun"]]);
    }
  });

  it("check every package file that is not test code in one environment at least", () => {
    const sources = gitIn(repo, "ls-files", packages).stdout.split("\n").filter((file) => /\.tsx?$/.test(file) && !file.startsWith(`${VENDOR}/`));
    expect(sources.length).toBeGreaterThan(100);
    fail(unchecked(sources, [...PACKAGE_PROJECTS.web, ...PACKAGE_PROJECTS.bun].map((project) => checked(project))),
      `Check these in a package project of the browser or of Bun (a package's own tsconfig.web.json or tsconfig.bun.json the build lists): a package file every one leaves out is checked in neither environment. Leave a file out only of the environment it cannot run in.`);
  });

  it("finds a package project named for neither environment, however deep in the references", () => {
    const configs: Record<string, { references?: { path: string }[] }> = {
      "tsconfig.build.json": { references: [{ path: `./${tui}/tsconfig.json` }, { path: `./${packages}/account/tsconfig.web.json` }, { path: `./${VENDOR}` }] },
      [`${tui}/tsconfig.json`]: { references: [{ path: posix.relative(tui, `${packages}/ghostty-wasm/tsconfig.node.json`) }, { path: posix.relative(tui, `${packages}/ghostty-wasm/tsconfig.bun.json`) }] },
    };
    const reached = reachedProjects("tsconfig.build.json", (project) => configs[project] ?? {});
    expect(reached).toContain(`${packages}/ghostty-wasm/tsconfig.node.json`);
    expect(packageProjects(reached)).toEqual({ byFlavor: { web: [`${packages}/account/tsconfig.web.json`], bun: [`${packages}/ghostty-wasm/tsconfig.bun.json`] }, unnamed: [`${packages}/ghostty-wasm/tsconfig.node.json`] });
  });

  it("reads a package project as tsc does, a comment included", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-package-projects-"));
    try {
      const project = `${packages}/p/tsconfig.bun.json`;
      mkdirSync(join(root, packages, "p"), { recursive: true });
      writeFileSync(join(root, "tsconfig.build.json"), `{ "files": [], "references": [{ "path": "./${project}" }] }\n`);
      writeFileSync(join(root, project), '// the package\'s Bun project\n{ "compilerOptions": { "lib": ["ES2022"], "types": ["bun"], }, "references": [] }\n');
      const reached = reachedProjects("tsconfig.build.json", (file) => flavor(file, root));
      expect(packageProjects(reached)).toEqual({ byFlavor: { web: [], bun: [project] }, unnamed: [] });
      expect([flavor(project, root).compilerOptions?.lib, flavor(project, root).compilerOptions?.types]).toEqual([["ES2022"], ["bun"]]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("finds a package file that both leave out", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-package-projects-"));
    try {
      mkdirSync(join(root, packages, "p"), { recursive: true });
      for (const name of ["both.ts", "browser.ts", "left-out.ts", "left.test.ts"]) writeFileSync(join(root, packages, "p", name), "export {};\n");
      const [web, bun] = [`${packages}/tsconfig.web.json`, `${packages}/tsconfig.bun.json`];
      writeFileSync(join(root, web), JSON.stringify({ include: ["**/*.ts"], exclude: ["**/*.test.ts", "p/left-out.ts"] }));
      writeFileSync(join(root, bun), JSON.stringify({ include: ["**/*.ts"], exclude: ["**/*.test.ts", "p/left-out.ts", "p/browser.ts"] }));
      const sources = ["both.ts", "browser.ts", "left-out.ts", "left.test.ts"].map((name) => `${packages}/p/${name}`);
      expect(unchecked(sources, [checked(web, root), checked(bun, root)])).toEqual([`${packages}/p/left-out.ts`]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the browser typecheck", () => {
  const project = `${posix.dirname(web)}/tsconfig.web.json`;
  const sources = folders(web).map(folder => posix.relative(posix.dirname(project), folder));
  const config = JSON.parse(read(project)) as { include?: unknown; exclude?: unknown; files?: unknown; references?: unknown; compilerOptions?: { types?: string[] } & Record<string, unknown> };

  it(`checks all of ${named(web)} without Bun's or Node's types, leaving out only test code`, () => {
    expect([sorted(config.include), config.files], `tsconfig.web.json checks ${named(web)} whole and names no files.`).toEqual([sorted(sources), undefined]);
    expect(sorted(config.exclude), "tsconfig.web.json leaves out only test code (tests, fixtures, fakes, test helpers): fix a browser file's type errors instead of excluding it.")
      .toEqual(sorted(sources.flatMap((folder) => [`${folder}/**/*.test.ts`, `${folder}/**/*.test.tsx`, `${folder}/**/*.fixture.ts`, `${folder}/**/*.fake.ts`, `${folder}/**/*test-helpers.ts`])));
    expect(config.compilerOptions?.types?.filter((name) => /^(?:bun|bun-types|node)$/.test(name)), "Browser code runs without Bun and Node: keep their types out of tsconfig.web.json.").toEqual([]);
    builds(project, config.compilerOptions);
    expect(sorted(referencesOf(project, config)), `${project} reaches the packages only through their browser projects (each package's own tsconfig.web.json), built without Bun and Node: a browser import of a package file that needs them is refused (TS6307).`)
      .toEqual(sorted([VENDOR, ...PACKAGE_PROJECTS.web]));
  });
});

describe("the server typecheck", () => {
  const config = JSON.parse(read("tsconfig.server.json")) as { include?: unknown; exclude?: unknown; files?: string[]; references?: unknown; compilerOptions?: Record<string, unknown> };
  // main.ts, whose plugin and TUI entries reach browser code, is left out where it sits in the server's folders; a move may take it elsewhere
  const LEFT_OUT = [...folders(host).flatMap((folder) => [`${folder}/**/*.test.ts`, `${folder}/**/*.fixture.ts`, `${folder}/**/*.fake.ts`, `${folder}/**/*test-helpers.ts`]),
    ...folders(host).map((folder) => `${folder}/main.ts`).filter((file) => existsSync(join(repo, file)))];
  /** The entries of a "files" list that are the server's own (its include checks them) or name no file `exists` finds. */
  const strayFiles = (list: readonly string[], exists: (file: string) => boolean): string[] => list.filter((file) => folderOf(file, folders(host)) !== undefined || !exists(file));
  const DOM_REFERENCE = /^\/\/\/\s*<reference\s+lib=["']dom/im;

  it(`checks all of ${named(host)} without the DOM library, leaving out only test code and ${host}/main.ts`, () => {
    expect(sorted(config.include), `tsconfig.server.json checks ${named(host)} whole.`).toEqual(sorted(folders(host)));
    fail(strayFiles(config.files ?? [], (file) => existsSync(join(repo, file))),
      `tsconfig.server.json's "files" names only files outside ${named(host)} that server code imports (a composite project lists every file it checks): take these out.`);
    expect(sorted(config.exclude), `tsconfig.server.json leaves out only test code (tests, fixtures, fakes, test helpers) and ${host}/main.ts, whose plugin and TUI entries reach browser code (${scripts}/plugin-link.ts imports packages/account, which is browser code): fix a server file's type errors instead of excluding it.`)
      .toEqual(sorted(LEFT_OUT));
    const options = config.compilerOptions ?? {};
    expect([options["lib"], options["types"], Object.keys(options).filter((name) => !["lib", "types", ...BUILD_OPTIONS, ...CHECK_FLAGS].includes(name))], "Server code runs on Bun: tsconfig.server.json names ES2022 and Bun's types alone, so a server file that uses document or window fails. Without a lib of its own it takes tsconfig.json's DOM.")
      .toEqual([["ES2022"], ["bun"], []]);
    builds("tsconfig.server.json", options);
    const references = referencesOf("tsconfig.server.json", config);
    expect([references.includes(VENDOR), references.filter((reference) => reference !== VENDOR && !PACKAGE_PROJECTS.bun.includes(reference))], `The vendor sources load the DOM library themselves: tsconfig.server.json reads their built declarations through the project reference, never the sources, and reaches the packages only through their Bun projects (each package's own tsconfig.bun.json), built without the DOM.`)
      .toEqual([true, []]);
  });

  it("reaches no file that loads the DOM library itself", () => {
    const left = LEFT_OUT.map((pattern) => new Bun.Glob(pattern));
    const entries = under([host], "**/*.ts").filter((file) => !left.some((glob) => glob.match(file)));
    // the vendor sources are read through their project reference's declarations, never walked into
    const vendor = `${within(shared, "vendor/paseo-e2ee")}/`;
    const { reached } = importClosure(entries, (path) => existsSync(join(repo, path)) ? read(path) : undefined, (path) => !path.startsWith(vendor));
    fail(reached.filter((file) => DOM_REFERENCE.test(read(file))),
      "These files load the DOM library into the whole server typecheck, where a server file could then use document or window: drop the `/// <reference lib=\"dom\" />`, or keep the file out of server code's imports.");
  }, 30_000);

  it("finds a server file in the files list, an entry that is gone, and a file that loads the DOM library", () => {
    expect(strayFiles([`${host}/index.ts`, `${shared}/kept.ts`, `${shared}/gone.ts`], (file) => !file.endsWith("gone.ts"))).toEqual([`${host}/index.ts`, `${shared}/gone.ts`]);
    expect(["/// <reference lib=\"dom\" />\nexport {};", "/// <reference types=\"bun\" />"].map((code) => DOM_REFERENCE.test(code))).toEqual([true, false]);
  });
});

describe("the demo app's file server", () => {
  const OWN_SERVER: Record<string, string> = {
    [`${scripts}/boot-loading-demo-regression.ts`]: "sends the page's CSP header",
    [`${scripts}/chat-tool-paths-demo-regression.ts`]: "answers /pane/conversation and /pane/commands",
    [`${scripts}/cliproxy-settings-regression.ts`]: "passes /api to a real server",
    [`${scripts}/design-gate-qa.ts`]: "serves the root icons and manifest beside the app",
    [`${scripts}/diff-find-demo-regression.ts`]: "serves /icons/ beside the app",
    [`${scripts}/diff-line-notes-demo-regression.ts`]: "serves /icons/ beside the app",
    [`${scripts}/droplet-demo-regression.ts`]: "rewrites the CSS safe-area inset",
    [`${scripts}/old-safari-demo-regression.ts`]: "sends the page's CSP header",
    [`${scripts}/pages-static.ts`]: "serves the built Pages site as GitHub Pages does",
    [`${scripts}/pane-mute-demo-run.ts`]: "answers /fixture/preferences",
    [`${scripts}/phone-glass-header-demo-regression.ts`]: "rewrites the CSS safe-area inset",
    [`${scripts}/prompt-card-timing-demo-regression.ts`]: "also serves paths outside /app/",
    [`${scripts}/repo-diff-browser-qa.ts`]: "serves /icons/ beside the app",
    [`${scripts}/settings-pages-demo-regression.ts`]: "serves two builds side by side",
    [`${scripts}/settings-rows-demo-regression.ts`]: "serves two builds side by side",
    [`${scripts}/setup-dialog-demo-regression.ts`]: "serves /icons/ beside the app",
    [`${scripts}/setup-row-demo-regression.ts`]: "serves /icons/ beside the app",
    [`${scripts}/theme-first-paint-demo-regression.ts`]: "sends the page's CSP header and refuses /api",
    [`${scripts}/usage-account-management-regression.ts`]: "passes /api to a real server",
  };
  const servesFiles = (code: string): boolean =>
    /\bBun\.serve\s*\(/.test(code) && /\bdecodeURIComponent\s*\(/.test(code) && /\bBun\.file\s*\(/.test(code);
  /** The scripts of `files` that serve files themselves without an OWN_SERVER entry, and the entries that no longer do. */
  const ownServers = (files: readonly string[], source: (file: string) => string) => {
    const servers = files.filter((file) => servesFiles(stripComments(source(file))));
    return { offenders: servers.filter((file) => !(file in OWN_SERVER)), stale: staleEntries(OWN_SERVER, (file) => servers.includes(file)) };
  };
  const real = ownServers(under([scripts], "**/*.{ts,tsx,mjs,js}").filter((file) => file !== `${scripts}/demo-server.ts` && file !== `${scripts}/conventions.test.ts`), read);

  it(`is serveDemo from ${scripts}/demo-server.ts`, () => {
    fail(real.offenders,
      `Serve the demo app with serveDemo(dir) from ${scripts}/demo-server.ts (serveDemo(dir, { prefix }) for another path) instead of a Bun.serve of your own: a copy is one more to fix when the server changes. If a script needs something serveDemo does not do, add it to serveDemo as an option. OWN_SERVER in ${scripts}/conventions.test.ts only holds the scripts that had their own before it existed.`);
  });

  it("lists only scripts that still serve the files themselves", () => {
    fail(real.stale,
      `These scripts no longer serve files themselves: take them out of OWN_SERVER in ${scripts}/conventions.test.ts.`);
  });

  it("tells a file server from one that only answers requests", () => {
    expect(servesFiles("Bun.serve( { async fetch(req) { const p = new URL(req.url).pathname; const name = decodeURIComponent( p.slice(base.length)); return new Response(Bun.file( join(root, name))); } })")).toBe(true);
    expect(servesFiles("Bun.serve({ fetch: () => Response.json({ turns: [] }) }); const pane = decodeURIComponent(id);")).toBe(false);
  });

  it("refuses a file server of its own outside OWN_SERVER, and takes out an entry that no longer serves", () => {
    const [listed, other] = Object.keys(OWN_SERVER);
    const server = "Bun.serve({ fetch(req) { return new Response(Bun.file(join(root, decodeURIComponent(new URL(req.url).pathname)))); } });";
    const { offenders, stale } = ownServers([listed!, `${scripts}/x-regression.ts`], () => server);
    expect(offenders).toEqual([`${scripts}/x-regression.ts`]);
    expect([stale.includes(listed!), stale.includes(other!)]).toEqual([false, true]);
  });
});

describe("demo transport", () => {
  // Every push to main redeploys the browser demo, whose server is site/demo/transport.ts and the parts
  // it loads: an endpoint or WS frame they do not answer is a 404 or a dropped frame there.
  const DEMO_SERVER = ["transport", "state", "turns", "respond", "repoFixtures", "paneRoutes", "pcRoutes", "socket"];
  const demo = DEMO_SERVER.map((part) => stripComments(read(`${site}/demo/${part}.ts`))).join("\n");
  /** Whether the demo transport `code` answers a route: by its exact path, or by a prefix it starts with. */
  const answeredBy = (code: string): ((route: string) => boolean) => {
    const exact = new Set([...code.matchAll(/["'](\/api\/[^"'?]*)["']/g)].map((match) => match[1]!));
    const prefixes = [...code.matchAll(/\.startsWith\(\s*["'](\/api\/[^"']+)["']\s*\)/g)].map((match) => match[1]!).filter((prefix) => prefix !== "/api/");
    return (route) => exact.has(route) || prefixes.some((prefix) => route.startsWith(prefix));
  };
  const answered = answeredBy(demo);
  /** The ClientMessage frames a socket-frames.ts declares. */
  const framesOf = (protocol: string): string[] => {
    const union = protocol.slice(protocol.indexOf("export type ClientMessage ="), protocol.indexOf("export type ServerFeature"));
    return [...union.matchAll(/\|\s*\{\s*type:\s*"([\w-]+)"/g)].map((match) => match[1]!);
  };
  /** The frames a demo transport's socket switch has a case for. */
  const casesOf = (code: string): Set<string> => new Set([...code.matchAll(/\bcase\s+"([\w-]+)"\s*:/g)].map((match) => match[1]!));
  /** The server's routes the demo does not answer and DEMO_404 does not excuse, and the DEMO_404 entries that no longer hold. */
  const routeProblems = (routes: ReadonlySet<string>, answers: (route: string) => boolean) => ({
    missing: [...routes].filter((route) => !answers(route) && !(route in DEMO_404)).sort(),
    stale: staleEntries(DEMO_404, (route) => !answers(route) && routes.has(route)),
  });
  /** The client frames the demo does not handle and DEMO_IGNORES does not excuse, and the DEMO_IGNORES entries that no longer hold. */
  const frameProblems = (frames: readonly string[], cases: ReadonlySet<string>) => ({
    unhandled: frames.filter((frame) => !cases.has(frame) && !(frame in DEMO_IGNORES)),
    stale: staleEntries(DEMO_IGNORES, (frame) => !cases.has(frame) && frames.includes(frame)),
  });

  const DEMO_404: Record<string, string> = {
    "/api/worktree/create-checked": "Only the terminal screen sends checkout mutations bound to a herdr-core identity.",
    "/api/worktree/remove-checked": "Only the terminal screen sends checkout mutations bound to a herdr-core identity.",
    "/api/session/passive": "another Ovis server's roster read for a device that only watches (machine-api.ts); a browser never asks it",
    "/api/account/confirm": "a PC-local screen confirmation (the PC's own confirm page); a browser over the demo never answers one",
    "/api/account/confirm-page": "opens the PC's own confirm page for a key that waits: only with the release flag on, which the demo never is",
    "/api/account/forget": "a PC-local recovery act (ovis recover / the PC's screen); the demo's browser never asks for it",
    "/api/account/leave": "the PC leaving its account is a PC-local act; the app's own leave goes through the account service",
    "/api/account/pc-proof": "this PC's own proof for its listing: asked only by a signed-in window on this PC itself, which the demo never is",
    "/api/runtime/move/install": "the demo reports runtime move unavailable (not_herdr), so the app never offers an install",
    "/api/runtime/move/stop": "the demo reports runtime move unavailable (not_herdr), so the app never offers a stop",
    "/api/runtime/move/stop-all": "the demo reports runtime move unavailable (not_herdr), so the app never offers a stop",
    "/api/runtime/move/end-previous": "the demo reports runtime move unavailable (not_herdr), so the app never offers to end an earlier move's terminals",
    "/api/runtime/move/reopen": "the demo reports runtime move unavailable (not_herdr), so the app never shows an interrupted move to reopen",
    "/api/account/enroll": "account linking: no screen of the app asks for it yet (the account screens come with their own demo answers)",
    "/api/updates/cancel": "a connection server asks a PC's own Ovis to stop its update; the demo's browser never does",
    "/api/account/introduce": "account linking: no screen of the app asks for it yet (the account screens come with their own demo answers)",
    "/api/account/introduction": "account linking: no screen of the app asks for it yet (the account screens come with their own demo answers)",
    "/api/account/link": "account linking: no screen of the app asks for it yet (the account screens come with their own demo answers)",
    "/api/account/records": "account linking: no screen of the app asks for it yet (the account screens come with their own demo answers)",
    "/api/devices/pending": "devices waiting for this PC's screen: only with the release flag on, which the demo never is",
    "/api/devices/pending/decline": "devices waiting for this PC's screen: only with the release flag on, which the demo never is",
    "/api/devices/tailnet-nodes/block": "keeping a Tailscale device out: the demo lists none, so its removal dialog offers none to choose",
    "/api/devices/tailnet-nodes/answer": "a removed Tailscale device asking to get back in: the demo lists none, so no card asks",
    "/api/account/lock": "strict mode: only with the release flag on, which the demo never is",
    "/api/account/unlock": "strict mode: only with the release flag on, which the demo never is",
    "/api/account/local-confirm": "refused to every caller (local_required): an act is confirmed on the PC's own screen, never through a route",
    "/api/account/relay-account": "relay pass: named by a signed-in owner's account screen, which the demo never reaches (no sign-in there)",
    "/api/account/ssh-add": "adding another PC to the account over SSH: this PC's own window, signed in, after a setup job reached that PC's own Ovis; the demo has no sign-in and no SSH",
    "/api/account/one-press": "one-press PC add: only with the release flag on and after the account service admitted the PC, which the demo never reaches (no sign-in there)",
    "/api/account/move": "moving a PC requires its own window and an account sign-in, neither of which the demo offers",
    "/api/devices/pair/cancel": `called by the plugin's terminal \`link --code\` only (${scripts}/plugin-link.ts); no screen of the app asks for it`,
    "/api/auth": "the demo is never locked (/api/health says authenticated), so neither the token form nor sign-out runs",
    "/api/bridge": "a remote PC's bridge endpoint, asked by another server, never by the browser",
    "/api/usage/peer": `a server-to-server route connected PCs use to share newer usage snapshots (${host}/usage-peer.ts), never asked by the browser`,
    "/api/runtime": "switching the runtime: only demo_runtime=both offers a Switch, and its check cancels the confirmation, so the route is never asked",
    "/api/event": "OpenCode v2's own service's event stream, read by this server (opencode-service.ts), never by the browser",
    "/api/info": "OpenCode v2's own service's identity, checked by this server (opencode-service.ts), never by the browser",
    "/api/devices/pair": "pairing a device: the demo is never locked, so the pairing form does not run",
    "/api/relay/pairings": "the waiting relay pairings, read by `plugin.ts pair --approve` in the PC's terminal; the browser hears of them on its event stream",
    "/api/relay/offer/keep": "the state of a code made for an account, by its id: no screen of the app calls this route. This PC itself, or any device with drive access on a direct connection that has the id, may read it",
    "/api/pane/conversation/image": "an image in a chat turn: the demo's transcripts carry none (listed when this guard was added)",
    "/api/pane/conversation/tool-output": "a tool call's full output: not part of the demo (listed when this guard was added)",
    "/api/pane/read": "the scrollback read behind a chat with no transcript: the demo answers /api/pane/conversation instead (listed when this guard was added)",
    "/api/pane/selection": "copying a selection across screens: not part of the demo (listed when this guard was added)",
    "/api/updates/check": "the demo's /api/updates says managed: false, so Settings offers no check",
    "/api/updates/install": "the demo's /api/updates says managed: false, so Settings offers no install",
    "/api/workspace/git/branches": "a repository's history, for API clients: no screen of the app asks for it yet",
    "/api/workspace/git/log": "a repository's history, for API clients: no screen of the app asks for it yet",
    "/api/workspace/git/show": "a repository's history, for API clients: no screen of the app asks for it yet",
  };
  const DEMO_IGNORES: Record<string, string> = {
    "pty-ack": "the demo has no output flow control to release; its switch's default branch drops it",
    "prompt-watch": "the demo does not advertise the prompt-watch feature, and the browser never sends it; its switch's default branch drops it",
  };

  it("answers every /api route the server handles", () => {
    const routes = new Set(under([host], "**/*.ts").filter((file) => !/\.test\.ts$|\.fake\.ts$/.test(file))
      .flatMap((file) => [...stripComments(read(file)).matchAll(/["'`](\/api\/[\w./-]*[\w.-])["'`]/g)].map((match) => match[1]!)));
    expect(routes.size).toBeGreaterThan(60);
    const { missing, stale } = routeProblems(routes, answered);
    fail(missing,
      `Answer these routes in route() in ${site}/demo/pcRoutes.ts or paneRoute() in ${site}/demo/paneRoutes.ts (with fixtures from ${site}/demo/fixtures.ts), so the demo does not 404. Only a route the browser never asks the demo for (server to server, or behind a state the demo never reaches) goes into DEMO_404 in ${scripts}/conventions.test.ts instead, with its reason.`);
    fail(stale,
      `Remove these entries from DEMO_404 in ${scripts}/conventions.test.ts: the demo answers them now, or the server no longer has them.`);
  });

  it("handles every WS frame a client sends", () => {
    const frames = framesOf(read(within(shared, "socket-frames.ts")));
    expect(frames.length).toBeGreaterThan(10);
    const { unhandled, stale } = frameProblems(frames, casesOf(demo));
    fail(unhandled,
      `Handle these ClientMessage frames (${within(shared, "socket-frames.ts")}) in the demo socket's switch in ${site}/demo/socket.ts, answering the way the server would. A frame that needs no answer goes into DEMO_IGNORES in ${scripts}/conventions.test.ts with its reason.`);
    fail(stale,
      `Remove these entries from DEMO_IGNORES in ${scripts}/conventions.test.ts: the demo handles them now, or the protocol no longer has them.`);
  });

  it("refuses a route the demo does not answer unless DEMO_404 excuses it, and takes out an entry the demo answers now", () => {
    const [answeredNow, excused] = Object.keys(DEMO_404);
    const planted = `if (path === "/api/panes" || path === "${answeredNow}") return panes();\nif (path.startsWith("/api/pane/")) return pane(path);`;
    const { missing, stale } = routeProblems(new Set(["/api/panes", "/api/pane/read", "/api/health", answeredNow!, excused!]), answeredBy(planted));
    expect(missing).toEqual(["/api/health"]);
    expect([stale.includes(answeredNow!), stale.includes(excused!)]).toEqual([true, false]);
  });

  it("refuses a frame the demo does not handle unless DEMO_IGNORES excuses it, and takes out an entry the demo handles now", () => {
    const frames = framesOf('export type ClientMessage =\n  | { type: "input"; data: string }\n  | { type: "resize"; cols: number }\n  | { type: "pty-ack" }\n  | { type: "prompt-watch" };\nexport type ServerFeature = "x";');
    const cases = casesOf('switch (frame.type) { case "input": break; case "prompt-watch": break; }');
    expect(frameProblems(frames, cases)).toEqual({ unhandled: ["resize"], stale: ["prompt-watch"] });
  });

  it("takes out an allowance entry that no longer holds", () => {
    expect(staleEntries({ "/api/a": "kept", "/api/b": "answered now" }, (route) => route === "/api/a")).toEqual(["/api/b"]);
  });
});

describe("names from before Ovis", () => {
  const CARRY_OVER: Record<string, string> = {
    // a pattern, so the file keeps its place here when a move puts it in a layer folder
    [`${host}/**/legacy-env.test.ts`]: "tests that a setting under its old name moves to its new one",
    [`${host}/**/rust-host-install.test.ts`]: "starts a release as a launcher from before the rename does, with its checkout and state dir under the old names",
    [`${scripts}/plugin-settings.test.ts`]: "tests that Ovis's settings files and a shell's old names move once, the token above all",
    [`${docs}/guide.md`]: "tells users their old names are renamed on the first start",
    "install.sh": "an install the plugin has not started since the rename still names its state dir, ref and runtime under the old names",
    "install.ps1": "an install the plugin has not started since the rename still names its state dir, ref, runtime and hc under the old names",
    [`${scripts}/install-herdr-core.test.ts`]: "tests that install.sh replaces an earlier install's runtime under its old name",
    [`${scripts}/install-ovis-command.test.ts`]: "tests that the ovis command reads an earlier install's state dir under its old name",
    [`${crates}/pty-sidecar/src/pty.rs`]: "keeps the old token name out of the attach environment (prebuilt crate binary is unchanged)",
    [within(shared, "telemetry.ts")]: "pinned to the deployed telemetry Worker, so not even a comment changes",
  };
  // released notes keep the names they shipped with; telemetry/ is the deployed Worker's source
  const HISTORY = [":!CHANGELOG.md", ":!release-summaries.json", ...[changelog, telemetry].flatMap((role) => folders(role).map((folder) => `:!${folder}`))];
  /** The files of the checkout at `cwd` that name an old name, the released history left out; null when git grep cannot run. */
  const oldNameFiles = (cwd: string): string[] | null => {
    const grep = spawnSync("git", ["grep", "--untracked", "-I", "-l", "-E", "HERDR_WEB_[A-Z0-9_]+|herdr_web_(token|device)|herdr-web-ui[:]|[/\"'`][.]herdr-web-ui([^a-z.-]|$)", "--", ".", ...HISTORY], { cwd, encoding: "utf8" });
    return grep.status === null || grep.status > 1 ? null : grep.stdout.split("\n").filter((file) => file !== "");
  };

  // a pattern holds in every folder of the role it is written in
  const carried = new Set(Object.keys(CARRY_OVER).flatMap((path) => {
    const folder = folderOf(path);
    return !path.includes("*") ? [path] : folder === undefined ? files(path) : under([roleOf(folder)!], path.slice(folder.length + 1));
  }));
  /** The files of the checkout at `cwd` that name an old name and are not in CARRY_OVER; null when git grep cannot run. */
  const oldNameOffenders = (cwd: string): string[] | null => oldNameFiles(cwd)?.filter((file) => !carried.has(file)) ?? null;

  it("appear only where an older install hands them in", () => {
    const offenders = oldNameOffenders(repo);
    if (offenders === null) return;
    fail(offenders, `Use the Ovis names: OVIS_* for settings, ovis_token and ovis_device for cookies, ovis:* for browser storage keys, .ovis for pasted files. The old names are read only by the files in CARRY_OVER (${scripts}/conventions.test.ts), which carry an older install over.`);
  });

  it("refuses an old setting name outside CARRY_OVER, and finds no Ovis name", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-old-names-"));
    try {
      gitIn(root, "init", "-q");
      // spelled in pieces so that this file does not hold the old name the scan above looks for
      const old = `const token = process.env.${["HERDR", "WEB", "TOKEN"].join("_")};\n`;
      writeFileSync(join(root, "old.ts"), old);
      writeFileSync(join(root, "install.sh"), old);
      writeFileSync(join(root, "new.ts"), "const token = process.env.OVIS_TOKEN;\n");
      expect(oldNameOffenders(root)).toEqual(["old.ts"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the top-level folders", () => {
  const SELF = `${scripts}/conventions.test.ts`;
  // every conventions test, in whichever role's folder it sits, and the scripts they import
  const TESTS = [...new Set(under(Object.values(HOME), "**/*conventions.test.ts"))];
  const SCANNED = importClosure(TESTS, (path) => existsSync(join(repo, path)) ? read(path) : undefined, (path) => roleOf(path) === scripts).reached
    .filter((file) => /\.tsx?$/.test(file)).sort();
  /**
   * The literals of `code` that name one of `folders`: the folder alone or as a pathspec's exclusion ("src", ":!src"),
   * a path in it ("src/x", "../src/x", and "/src/x" after a template's value), or one of a glob's or a pattern's
   * alternatives ("{src,x}", "(?:src|x)"). A word of prose ("the server"), a folder under another ("/app/",
   * "@shared/", "/relay/" after `${host}`) or a module specifier, which the type check holds to its file, names none.
   */
  const namingFolders = (file: string, code: string, folders: readonly string[]): string[] => {
    const any = folders.map((folder) => folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const named = new RegExp(`(?:^|[^\\w.@/-])(?:\\.\\.?/)*(?:${any})/|^(?::?!)?(?:${any})$|[{,|(:](?:${any})[,}|]|[,|](?:${any})\\)`);
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
    const specifier = (node: ts.Node): boolean => ts.isStringLiteral(node) && (ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent)
      || (ts.isCallExpression(node.parent) && node.parent.expression.kind === ts.SyntaxKind.ImportKeyword));
    const binds = (name: ts.BindingName, text: string): boolean => ts.isIdentifier(name) ? name.text === text
      : name.elements.some((element) => !ts.isOmittedExpression(element) && binds(element.name, text));
    const declares = (list: ts.VariableDeclarationList, text: string, from?: (initializer: ts.Expression) => boolean): boolean =>
      list.declarations.some((declaration) => binds(declaration.name, text) && (from === undefined || (declaration.initializer !== undefined && from(declaration.initializer))));
    // the name stands for the role only where it comes from `const { role } = HOME` at the top, not from a parameter or local of that name
    const homeBinding = (name: string): boolean => {
      const top = source.statements.filter(ts.isVariableStatement).filter((statement) => declares(statement.declarationList, name));
      return top.length === 1 && declares(top[0]!.declarationList, name, (initializer) => initializer.getText(source) === "HOME");
    };
    const redeclared = (value: ts.Identifier): boolean => {
      for (let node: ts.Node = value.parent; !ts.isSourceFile(node); node = node.parent) {
        if (ts.isFunctionLike(node) && node.parameters.some((parameter) => binds(parameter.name, value.text))) return true;
        if ((ts.isBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node)) && node.statements.some((statement) => ts.isVariableStatement(statement) && declares(statement.declarationList, value.text))) return true;
        if ((ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) && node.initializer !== undefined && ts.isVariableDeclarationList(node.initializer) && declares(node.initializer, value.text)) return true;
        if (ts.isCatchClause(node) && node.variableDeclaration !== undefined && binds(node.variableDeclaration.name, value.text)) return true;
      }
      return false;
    };
    // a role's folder by its name in HOME, destructured or not
    const isRole = (value: ts.Expression): boolean => {
      const name = ts.isIdentifier(value) ? (!redeclared(value) && homeBinding(value.text) ? value.text : undefined)
        : ts.isPropertyAccessExpression(value) && value.expression.getText(source) === "HOME" ? value.name.text : undefined;
      return name !== undefined && Object.hasOwn(HOME, name);
    };
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
      const text = specifier(node) ? null
        : ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) ? node.text
        // a "/" right after a template's value starts a path in it, but goes on inside it after a role's folder
        : ts.isTemplateMiddle(node) || ts.isTemplateTail(node) ? (isRole((node.parent as ts.TemplateSpan).expression) ? node.text : node.text.replace(/^\//, " "))
        : ts.isRegularExpressionLiteral(node) ? node.text.slice(1, node.text.lastIndexOf("/")).replaceAll("\\/", "/")
        : null;
      if (text !== null && named.test(text)) found.push(`${file}:${lineOf(code, node.getStart(source))}: ${node.getText(source)}`);
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  };

  it("are named only through their roles in ratchets/roots.json", () => {
    fail(SCANNED.flatMap((file) => namingFolders(file, read(file), FOLDERS)),
      `Write a top-level folder in a conventions test, or a script one imports, by its role from ${scripts}/ratchets/roots.json (\`\${web}/lib/x.ts\`, \`under([web, host], "**/*.ts")\`, within() for a file of a role with several folders), never as a literal: a move of the folder changes only roots.json, and a literal would go on naming the old place.`);
  });

  it("reads every conventions test and the scripts they import, and finds a literal planted in each", () => {
    expect(SCANNED).toEqual(expect.arrayContaining([SELF, `${host}/conventions.test.ts`, `${host}/catalog.conventions.test.ts`, `${web}/conventions.test.ts`, `${tui}/conventions.test.ts`,
      ...["source-scan.ts", "layer-scan.ts", "pc-row-convention.ts", "direct-contexts.ts", "fixed-sleeps.ts"].map((name) => `${scripts}/${name}`)]));
    const missed = SCANNED.filter((file) => {
      const code = read(file);
      const at = `${file}:${code.split("\n").length + 1}: `;
      return !namingFolders(file, `${code}\nconst planted = "${web}/x.ts";`, FOLDERS).some((found) => found.startsWith(at));
    });
    expect(missed).toEqual([]);
  });

  it("finds a folder alone, in a path, a glob, a pattern and after a template's value, and none in prose, under another folder, the @shared alias, an import or a role's folder", () => {
    const slashed = (folder: string) => folder.replaceAll("/", "\\/");
    const code = [
      `const a = "${web}";`,
      `const b = files("${host}/**/*.ts");`,
      `const c = "../../${shared}/protocol.ts";`,
      `const d = "{${web},${site}}/**";`,
      `const e = /^(?:${slashed(web)}|${slashed(site)})\\//;`,
      `const f = \`\${repo}/${tui}/x.ts\`;`,
      `const g = [":!${telemetry}"];`,
      `const h = "the server's code, /app/ and @shared/x";`,
      `const i = \`\${dir}/${scripts}\`;`,
      `import { j } from "../${shared}/x.ts";`,
      `const k = [\`\${host}/${relay}/x.ts\`, \`\${HOME.host}/${relay}/\`];`,
      `const l = (web: string) => \`\${web}/${relay}/x.ts\`;`,
      `for (const host of dirs) use(\`\${host}/${relay}/x.ts\`);`,
      `{ const { web } = other; use(\`\${web}/${relay}/x.ts\`); }`,
    ].join("\n");
    expect(namingFolders("planted.ts", `const { host, web } = HOME;\n${code}`, FOLDERS).map((found) => found.split(":")[1])).toEqual(["2", "3", "4", "5", "6", "7", "8", "13", "14", "15"]);
    expect(namingFolders("planted.ts", code, FOLDERS).map((found) => found.split(":")[1]), "a role's name not bound from HOME is not the role").toContain("11");
  });
});
