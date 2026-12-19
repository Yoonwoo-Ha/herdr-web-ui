import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { fail, importClosure, isTestCode, read, repo, SOURCE_EXTENSIONS } from "./source-scan.ts";
import { parseSourceFile } from "./ts-api.ts";
import { scanWorkspaceFiles, workspaceImports, type WorkspaceImport } from "./workspace-imports.ts";

/**
 * The files each package of the workspace move (W0) takes from where they are today, one list the file mover reads too.
 * Until the moves land, the package boundaries are held here by file.
 */
const DAG = "scripts/ratchets/workspace-dag.json";
const policy = JSON.parse(read(DAG)) as Pick<Graph, "leaves" | "appImports" | "computedImports"> & { hcDependencies: string[]; bundled: string[] };
const ROWS = "scripts/ratchets/package-files.json";
const rows = JSON.parse(read(ROWS)) as Record<string, string[]>;
const hc = new Set(rows["packages/hc"]);
const hcTrees = new Map<string, ts.SourceFile>();
function hcSource(file: string): ts.SourceFile | undefined {
  const cached = hcTrees.get(file);
  if (cached) return cached;
  if (!existsSync(join(repo, file))) return undefined;
  const source = parseSourceFile(file, read(file));
  hcTrees.set(file, source);
  return source;
}

/** Each `import(x)`, `require(x)` or `import.meta.resolve(x)` whose argument is not one literal string: the walk cannot read where it leads. */
function computedImports(file: string, source: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const loads = callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require")
        || (ts.isPropertyAccessExpression(callee) && /^resolve(?:Sync)?$/.test(callee.name.text) && ts.isMetaProperty(callee.expression));
      const argument = node.arguments[0];
      if (loads && argument !== undefined && !ts.isStringLiteral(argument) && !ts.isNoSubstitutionTemplateLiteral(argument)) {
        found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}: an import with a computed name`);
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

/** Each import of an hc file that leaves hc and protocol, and each import the walk cannot read. */
function hcLeaks(hc: ReadonlySet<string>, source: (path: string) => ts.SourceFile | undefined): string[] {
  // only hc files are read, so the walk stops at protocol and does not follow what protocol imports
  const { offenders } = importClosure([...hc], (path) => hc.has(path) ? source(path) : undefined, (path) => hc.has(path) || policy.hcDependencies.some((dir) => path.startsWith(`${dir}/`)));
  const computed = [...hc].flatMap((file) => {
    const tree = source(file);
    return tree ? computedImports(file, tree) : [];
  });
  return [...offenders, ...computed];
}

describe("packages/hc", () => {
  it("lists only files that exist", () => {
    fail([...hc, ...rows["packages/protocol"]!].filter((file) => !existsSync(join(repo, file))), `Take these rows out of ${ROWS}: the files are gone or were renamed.`);
  });

  it("imports only its own files and protocol", () => {
    const extensions = SOURCE_EXTENSIONS.map((ext) => ext.slice(1)).join(",");
    const sources = new Set([...hc, ...new Bun.Glob(`packages/hc/**/*.{${extensions}}`).scanSync({ cwd: repo })].filter((file) => !file.split("/").includes("node_modules") && (!isTestCode(file) || hc.has(file))));
    fail(hcLeaks(sources, hcSource),
      `These files belong to packages/hc, which the terminal screen imports, so they may import only each other and protocol (packages/protocol/). For each line: move the function or type the hc file needs into an hc file and import it from there on both sides, or, when the whole file belongs to hc, add its row to ${ROWS}. A type-only import counts. Never import the server's own code from an hc file.`);
  });

  it("finds a value, a type, a dynamic and every computed import that leave hc, keeps literal ones, and does not follow protocol", () => {
    const graph: Record<string, string> = {
      "packages/hc/a.ts": 'import { b } from "./b.ts";\nimport type { T } from "../../apps/host/panes/conversation.ts";\nimport { p } from "../protocol/protocol.ts";\nimport { m } from "../mux/relay-mux.ts";',
      "packages/hc/b.ts": 'export const b = () => import("../../apps/host/index.ts");\nexport const c = (name: string) => import(name);\nexport const d = (name: string) => import("../" + name + ".ts");\nexport const e = (name: string) => import(`../${name}.ts`);\nexport const f = () => import(`./a.ts`);',
      "packages/protocol/protocol.ts": 'import "../crypto/account-records.ts";',
    };
    const entries = new Set(["packages/hc/a.ts", "packages/hc/b.ts"]);
    const trees = new Map([...entries].map((file) => [file, parseSourceFile(file, graph[file] ?? "")]));
    expect(hcLeaks(entries, (path) => trees.get(path))).toEqual([
      "packages/hc/a.ts:2: ../../apps/host/panes/conversation.ts (apps/host/panes/conversation.ts)",
      "packages/hc/a.ts:4: ../mux/relay-mux.ts (packages/mux/relay-mux.ts)",
      "packages/hc/b.ts:1: ../../apps/host/index.ts (apps/host/index.ts)",
      "packages/hc/b.ts:2: an import with a computed name",
      "packages/hc/b.ts:3: an import with a computed name",
      "packages/hc/b.ts:4: an import with a computed name",
    ]);
  });
});

/**
 * The workspace graph: each workspace's package.json lists the workspaces it may import ("@ovis/<name>": "workspace:*"),
 * and scripts/ratchets/workspace-dag.json says which packages are leaves and which app-to-app imports the composition
 * root may make. Packages never import apps, leaves import only leaves, apps import apps only through those paths, the
 * graph has no cycle, every import into another workspace is declared, and every workspace is MIT.
 */
interface Workspace { dir: string; name: string; license: unknown; deps: string[] }
interface Graph {
  workspaces: Workspace[];
  leaves: string[];
  /** importer app -> imported app -> globs of the imported app's paths it may import */
  appImports: Record<string, Record<string, string[]>>;
  /** file -> how many imports it names at run time, and why (the graph cannot follow such an import, so each one is reviewed here) */
  computedImports: Record<string, { count: number; why: string }>;
  /** every import of a non-test file inside a workspace: the file, its line, and the repository path it names, or no path when its name is computed */
  imports: WorkspaceImport[];
}
interface Manifest { name: string; license?: unknown; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }

/**
 * The workspaces a manifest declares it may import. An app in `bundled` (workspace-dag.json) ships a bundle, so it lists
 * what it bundles among its devDependencies and electron-builder packs none of those folders; every other workspace
 * imports at run time, so only its dependencies count.
 */
function declaredWorkspaces(dir: string, json: Manifest, bundled: readonly string[]): string[] {
  const declared = { ...json.dependencies, ...(bundled.includes(dir) ? json.devDependencies : {}) };
  return Object.keys(declared).filter((dep) => dep.startsWith("@ovis/"));
}

const isApp = (dir: string): boolean => dir.startsWith("apps/");

function workspaceProblems(graph: Graph): string[] {
  const problems: string[] = [];
  const byDir = new Map(graph.workspaces.map((workspace) => [workspace.dir, workspace]));
  const leaves = new Set(graph.leaves);
  for (const workspace of graph.workspaces) {
    if (workspace.license !== "MIT") problems.push(`${workspace.dir}/package.json declares license ${JSON.stringify(workspace.license)}: every workspace of Ovis is "MIT".`);
    if (workspace.name !== `@ovis/${workspace.dir.split("/")[1]}`) problems.push(`${workspace.dir}/package.json is named ${workspace.name}: name it @ovis/${workspace.dir.split("/")[1]}.`);
    for (const dep of workspace.deps) {
      if (!byDir.has(dep)) problems.push(`${workspace.dir}/package.json depends on ${dep}, which is no workspace of the root package.json.`);
      else if (!isApp(workspace.dir) && isApp(dep)) problems.push(`${workspace.dir} depends on ${dep}: a package never imports an app. Move what it needs into a package both can import.`);
      else if (leaves.has(workspace.dir) && !leaves.has(dep)) problems.push(`${workspace.dir} is a leaf package and depends on ${dep}, which is not a leaf: a leaf imports only leaves (${DAG}). Move what it needs into a leaf, or make it no leaf if the overhaul plan says so.`);
      else if (isApp(workspace.dir) && isApp(dep) && graph.appImports[workspace.dir]?.[dep] === undefined) problems.push(`${workspace.dir} depends on the app ${dep}: apps import packages, not each other; only the pairs in ${DAG} "appImports" may. Move the shared code into a package.`);
    }
  }
  const state = new Map<string, "open" | "done">();
  const visit = (dir: string, path: string[]): void => {
    if (state.get(dir) === "done") return;
    if (state.get(dir) === "open") { problems.push(`The workspaces depend on each other in a cycle: ${[...path.slice(path.indexOf(dir)), dir].join(" -> ")}.`); return; }
    state.set(dir, "open");
    for (const dep of byDir.get(dir)?.deps ?? []) visit(dep, [...path, dir]);
    state.set(dir, "done");
  };
  for (const workspace of graph.workspaces) visit(workspace.dir, []);
  // imports: the workspace a path lies in is the longest workspace folder it starts with
  const dirs = [...byDir.keys()].sort((a, b) => b.length - a.length);
  const workspaceOf = (path: string): string | undefined => dirs.find((dir) => path === dir || path.startsWith(`${dir}/`));
  for (const { file, line, target } of graph.imports) {
    const from = workspaceOf(file);
    if (from !== undefined && target === undefined) {
      if (file in graph.computedImports) continue; // counted against the reviewed number below
      problems.push(`${file}:${line} imports a module whose name is computed: write the path as one literal string, so the workspace graph can check where it leads.`);
      continue;
    }
    if (target === undefined) continue;
    const to = workspaceOf(target);
    if (from === undefined || to === undefined || from === to) continue;
    const importer = byDir.get(from)!;
    if (!importer.deps.includes(to)) {
      problems.push(`${file}:${line} imports ${target} from ${to}, which ${from}/package.json does not list: add "${byDir.get(to)!.name}": "workspace:*" there if the graph allows it (packages never import apps, leaves import only leaves), else move the code into a package ${from} may import.`);
    } else if (isApp(from) && isApp(to)) {
      const globs = graph.appImports[from]?.[to] ?? [];
      const inside = target === to ? "" : target.slice(to.length + 1);
      if (!globs.some((glob) => new Bun.Glob(glob).match(inside))) problems.push(`${file}:${line} imports ${target}, outside what ${from} may import from ${to} (${globs.join(", ")} in ${DAG}). Move the code into a package, or take it through a path the list allows.`);
    }
  }
  const computed = new Map<string, number>();
  for (const { file, target } of graph.imports) if (target === undefined) computed.set(file, (computed.get(file) ?? 0) + 1);
  for (const [file, { count }] of Object.entries(graph.computedImports)) {
    const found = computed.get(file) ?? 0;
    if (found === 0) problems.push(`${file} is listed in ${DAG} "computedImports" but imports no module by a computed name any more: remove its entry.`);
    else if (found !== count) problems.push(`${file} imports ${found} modules by a computed name, and ${DAG} "computedImports" reviewed ${count}: write the new one as one literal path, or review it and set the count.`);
  }
  return problems;
}

let workspaceDirs: readonly string[] | undefined;
const realWorkspaceDirs = (): readonly string[] => workspaceDirs ??= (JSON.parse(read("package.json")) as { workspaces: string[] }).workspaces;

async function realGraph(): Promise<Graph> {
  const dirs = realWorkspaceDirs();
  const manifests = dirs.map((dir) => ({ dir, json: JSON.parse(read(`${dir}/package.json`)) as Manifest }));
  const dirOf = new Map(manifests.map(({ dir, json }) => [json.name, dir]));
  const workspaces = manifests.map(({ dir, json }) => ({
    dir, name: json.name, license: json.license,
    deps: declaredWorkspaces(dir, json, policy.bundled).map((dep) => dirOf.get(dep) ?? dep),
  }));
  // the files git keeps or would keep: a workspace's ignored build output (the phone shell's www/ and the pages copied
  // into its native projects, the desktop bundle in out/) is no source of its own
  const git = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...dirs], { cwd: repo });
  if (git.exitCode !== 0) throw new Error(`git ls-files could not list the workspaces' files: ${git.stderr.toString()}`);
  const listed = git.stdout.toString().split("\0");
  const code = listed.filter((file) => SOURCE_EXTENSIONS.some((ext) => file.endsWith(ext)) && existsSync(join(repo, file)))
    .filter((file) => !file.split("/").includes("node_modules") && !isTestCode(file)).sort();
  // Keep hc on this thread so both checks can use the same parsed tree, in either test order.
  const imports = await scanWorkspaceFiles(code, dirOf, (file) => hc.has(file) || file.startsWith("packages/hc/") ? hcSource(file) : undefined);
  return { workspaces, imports, ...policy };
}

describe("the workspace graph", () => {
  it("lists every workspace with a manifest", () => {
    expect(realWorkspaceDirs().filter((dir) => !existsSync(join(repo, dir, "package.json")))).toEqual([]);
  });

  it("holds on this tree", async () => {
    const graph = await realGraph();
    expect(workspaceProblems(graph)).toEqual([]);
    expect(graph.workspaces.find(({ dir }) => dir === "packages/hc")?.deps,
      `The hc manifest may declare only its reviewed dependencies in ${DAG}.`).toEqual(policy.hcDependencies);
  });

  describe("planted", () => {
    const ws = (dir: string, deps: string[] = []): Workspace => ({ dir, name: `@ovis/${dir.split("/")[1]}`, license: "MIT", deps });
    const clean = (): Graph => ({
      workspaces: [ws("packages/crypto"), ws("packages/protocol", ["packages/crypto"]), ws("packages/mux", ["packages/protocol"]), ws("apps/host", ["packages/mux"]), ws("apps/web"), ws("apps/cli", ["apps/host", "apps/web"])],
      leaves: ["packages/crypto"],
      appImports: { "apps/cli": { "apps/host": ["**"], "apps/web": ["src/lib/account/**"] } },
      computedImports: {},
      imports: [
        { file: "apps/host/a.ts", line: 1, target: "packages/mux/m.ts" },
        { file: "apps/cli/main.ts", line: 2, target: "apps/web/src/lib/account/service.ts" },
        { file: "packages/protocol/p.ts", line: 3, target: "packages/protocol/q.ts" },
      ],
    });

    it("passes the clean graph it plants into", () => {
      expect(workspaceProblems(clean())).toEqual([]);
    });

    it("refuses a package that imports an app", () => {
      const graph = clean();
      graph.imports.push({ file: "packages/protocol/p.ts", line: 4, target: "apps/host/routes.ts" });
      expect(workspaceProblems(graph)).toEqual([
        "packages/protocol/p.ts:4 imports apps/host/routes.ts from apps/host, which packages/protocol/package.json does not list: add \"@ovis/host\": \"workspace:*\" there if the graph allows it (packages never import apps, leaves import only leaves), else move the code into a package packages/protocol may import.",
      ]);
      graph.workspaces[1]!.deps.push("apps/host");
      expect(workspaceProblems(graph)[0]).toBe("packages/protocol depends on apps/host: a package never imports an app. Move what it needs into a package both can import.");
    });

    it("refuses a leaf that imports a mid-tier package", () => {
      const graph = clean();
      graph.workspaces[0]!.deps.push("packages/mux");
      graph.imports.push({ file: "packages/crypto/c.ts", line: 7, target: "packages/mux/m.ts" });
      expect(workspaceProblems(graph)).toEqual([
        "packages/crypto is a leaf package and depends on packages/mux, which is not a leaf: a leaf imports only leaves (scripts/ratchets/workspace-dag.json). Move what it needs into a leaf, or make it no leaf if the overhaul plan says so.",
        "The workspaces depend on each other in a cycle: packages/crypto -> packages/mux -> packages/protocol -> packages/crypto.",
      ]);
    });

    it("refuses an app that imports another app outside the composition root's paths", () => {
      const graph = clean();
      graph.imports.push({ file: "apps/cli/main.ts", line: 9, target: "apps/web/src/App.tsx" });
      graph.workspaces[3]!.deps.push("apps/web");
      expect(workspaceProblems(graph)).toEqual([
        "apps/host depends on the app apps/web: apps import packages, not each other; only the pairs in scripts/ratchets/workspace-dag.json \"appImports\" may. Move the shared code into a package.",
        "apps/cli/main.ts:9 imports apps/web/src/App.tsx, outside what apps/cli may import from apps/web (src/lib/account/** in scripts/ratchets/workspace-dag.json). Move the code into a package, or take it through a path the list allows.",
      ]);
    });

    it("reads a directory import, a workspace-name import and a computed name from the source", () => {
      // specifiers written out of literals, so the repository's own import rule does not read them as this file's imports
      const web = "../web", account = "@ovis/web/src/lib/account/service.ts", app = "@ovis/web/src/App.tsx", half = "../web/src/";
      const code = `import "${web}";\nimport "${account}";\nexport { App } from "${app}";\nexport const late = (name: string) => import("${half}" + name);\nimport "@other/pkg";\nimport type Service = require("${account}");\n`;
      const source = parseSourceFile("apps/cli/main.ts", code);
      expect(workspaceImports("apps/cli/main.ts", source, new Map([["@ovis/web", "apps/web"]]))).toEqual([
        { file: "apps/cli/main.ts", line: 1, target: "apps/web" },
        { file: "apps/cli/main.ts", line: 2, target: "apps/web/src/lib/account/service.ts" },
        { file: "apps/cli/main.ts", line: 3, target: "apps/web/src/App.tsx" },
        { file: "apps/cli/main.ts", line: 4 },
        { file: "apps/cli/main.ts", line: 6, target: "apps/web/src/lib/account/service.ts" },
      ]);
    });

    it("keeps prefiltering conservative when require uses unicode identifier escapes", () => {
      const app = "../web/src/App.tsx";
      const code = `requ\\u0069re("${app}");\n`;
      const source = parseSourceFile("apps/cli/main.ts", code);
      expect(workspaceImports("apps/cli/main.ts", source, new Map())).toEqual([
        { file: "apps/cli/main.ts", line: 1, target: "apps/web/src/App.tsx" },
      ]);
    });

    it("refuses a directory import, a workspace-name import outside the allowed paths, and a computed name", () => {
      const graph = clean();
      graph.imports.push(
        { file: "apps/host/a.ts", line: 5, target: "apps/web" },
        { file: "apps/cli/main.ts", line: 6, target: "apps/web/src/App.tsx" },
        { file: "apps/host/a.ts", line: 7 },
      );
      expect(workspaceProblems(graph)).toEqual([
        "apps/host/a.ts:5 imports apps/web from apps/web, which apps/host/package.json does not list: add \"@ovis/web\": \"workspace:*\" there if the graph allows it (packages never import apps, leaves import only leaves), else move the code into a package apps/host may import.",
        "apps/cli/main.ts:6 imports apps/web/src/App.tsx, outside what apps/cli may import from apps/web (src/lib/account/** in scripts/ratchets/workspace-dag.json). Move the code into a package, or take it through a path the list allows.",
        "apps/host/a.ts:7 imports a module whose name is computed: write the path as one literal string, so the workspace graph can check where it leads.",
      ]);
    });

    it("lets the reviewed number of computed imports through, and refuses a stale entry or one more", () => {
      const graph = clean();
      graph.imports.push({ file: "apps/host/launch.ts", line: 3 });
      graph.computedImports = { "apps/host/launch.ts": { count: 1, why: "runs the launcher file its caller names" }, "apps/host/gone.ts": { count: 1, why: "no longer computed" } };
      expect(workspaceProblems(graph)).toEqual([
        "apps/host/gone.ts is listed in scripts/ratchets/workspace-dag.json \"computedImports\" but imports no module by a computed name any more: remove its entry.",
      ]);
      graph.imports.push({ file: "apps/host/launch.ts", line: 9 });
      expect(workspaceProblems(graph)).toContain("apps/host/launch.ts imports 2 modules by a computed name, and scripts/ratchets/workspace-dag.json \"computedImports\" reviewed 1: write the new one as one literal path, or review it and set the count.");
    });

    it("refuses a workspace that is not MIT or misnamed", () => {
      const graph = clean();
      graph.workspaces[1] = { ...graph.workspaces[1]!, license: "GPL-3.0-only", name: "protocol" };
      expect(workspaceProblems(graph)).toEqual([
        "packages/protocol/package.json declares license \"GPL-3.0-only\": every workspace of Ovis is \"MIT\".",
        "packages/protocol/package.json is named protocol: name it @ovis/protocol.",
      ]);
    });

    it("counts a bundled app's devDependencies as what it imports, and no other workspace's", () => {
      const manifest = { name: "@ovis/x", dependencies: { "@ovis/crypto": "workspace:*", react: "^19" }, devDependencies: { "@ovis/protocol": "workspace:*", typescript: "^7" } };
      expect(declaredWorkspaces("apps/desktop", manifest, ["apps/desktop"])).toEqual(["@ovis/crypto", "@ovis/protocol"]);
      expect(declaredWorkspaces("packages/mux", manifest, ["apps/desktop"])).toEqual(["@ovis/crypto"]);
    });
  });
});
