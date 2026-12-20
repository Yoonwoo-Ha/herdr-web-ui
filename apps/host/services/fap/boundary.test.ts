import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { HOME, isTestCode, read, relativeImports, repo, SOURCE_EXTENSIONS, stripComments } from "../../../../scripts/source-scan.ts";
import { parseSourceFile } from "../../../../scripts/ts-api.ts";
import { FOLDERS } from "../../layers.ts";

const FAP = `${HOME.host}/services/fap`;

/** The host's agent core: every folder the layer table puts in the agents or panes layer. */
const CORE = Object.entries(FOLDERS).filter(([, layer]) => layer === "agents" || layer === "panes").map(([folder]) => `${HOME.host}/${folder}/`);

/** Every tracked file under these folders, tests and fixtures included: what git holds is what a build can load. */
function tracked(...folders: string[]): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "-z", "--", ...folders], { cwd: repo, stdout: "pipe", stderr: "pipe" });
  if (listed.exitCode !== 0) throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
  return listed.stdout.toString().split("\0").filter((file) => file !== "" && existsSync(join(repo, file)));
}

const isSource = (file: string): boolean => SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension));

/** A file's text, or undefined for one that is not text (a NUL in it). */
function text(file: string): string | undefined {
  const content = read(file);
  return content.includes("\0") ? undefined : content;
}

/** Each relative import from these files into `prefix` (the folder itself, its index, or a file in it), as `file:line: specifier`. */
function importsInto(sources: readonly { file: string; code: string }[], prefix: string): string[] {
  return sources.flatMap(({ file, code }) => relativeImports(file, code)
    .filter(({ target }) => target === prefix || target.startsWith(`${prefix}/`))
    .map(({ line, specifier }) => `${file}:${line}: ${specifier}`));
}

/**
 * Each file of the agent core that reaches services/fap: by an import the parser reads, or by naming the folder at all
 * outside a comment (`import x = require(...)`, `module.require`, an absolute path, a string built for a dynamic import).
 * The core has no reason to name the bridge's folder in any form.
 */
function coreReachesFap(sources: readonly { file: string; code: string }[]): string[] {
  const inCore = sources.filter(({ file }) => CORE.some((folder) => file.startsWith(folder)));
  const named = inCore.filter(({ code }) => /services\/fap\b/.test(stripComments(code))).map(({ file }) => `${file}: names services/fap`);
  return [...new Set([...importsInto(inCore, FAP), ...named])];
}

/**
 * Each place a non-test file of the agent core loads a module by a computed specifier (`import(a + b)`, `require(x)`):
 * a path assembled at run time could reach services/fap unseen, so the core loads only what it names. Tests may: they
 * load the module under test or a script they write.
 */
function computedLoads(sources: readonly { file: string; code: string }[]): string[] {
  const found: string[] = [];
  for (const { file, code } of sources) {
    if (!CORE.some((folder) => file.startsWith(folder)) || isTestCode(file)) continue;
    const source = parseSourceFile(file, code);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
        const argument = node.arguments[0];
        if (argument !== undefined && !ts.isStringLiteral(argument) && !ts.isNoSubstitutionTemplateLiteral(argument)) {
          found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
        }
      }
      node.forEachChild(visit);
    };
    visit(source);
  }
  return found;
}

/** Each file outside services/fap that names fap-drivers or omo-harness, its old name: the bridge alone knows which program it starts. */
function namesTheHarness(sources: readonly { file: string; code: string }[]): string[] {
  return sources.filter(({ file, code }) => !file.startsWith(`${FAP}/`) && /fap-drivers|omo-harness/i.test(code)).map(({ file }) => file);
}

describe("the agent link's boundaries", () => {
  const core = tracked(...CORE).filter(isSource).map((file) => ({ file, code: read(file) }));

  it("reads every folder of the agent core, and parses its imports", () => {
    expect(CORE).toContain(`${HOME.host}/agents/`);
    expect(CORE).toContain(`${HOME.host}/pane-models/`);
    for (const folder of CORE) expect([folder, core.filter(({ file }) => file.startsWith(folder)).length > 0]).toEqual([folder, true]);
    // the agents layer imports its own files: a scan that read nothing, or a parser that found nothing, would find none
    expect(importsInto(core, `${HOME.host}/agents`).length).toBeGreaterThan(0);
  });

  it("finds no file of the agent core reaching services/fap, and reports each planted way", () => {
    expect(coreReachesFap(core)).toEqual([]);
    expect(computedLoads(core)).toEqual([]);
    expect(computedLoads([
      { file: `${HOME.host}/agents/g.ts`, code: "export const load = () => import(\"../services/\" + \"fap/bridge.ts\");\n" },
      { file: `${HOME.host}/panes/h.cjs`, code: "const name = \"fap\";\nmodule.exports = require(\"../services/\" + name);\n" },
      { file: `${HOME.host}/agents/g.test.ts`, code: "await import(process.env.MODULE);\n" },
      { file: `${HOME.host}/agents/i.ts`, code: "export const load = () => import(\"./i-impl.ts\");\n" },
    ])).toEqual([`${HOME.host}/agents/g.ts:1`, `${HOME.host}/panes/h.cjs:2`]);
    const planted = [
      { file: `${HOME.host}/agents/a.ts`, code: "import { hostBridge } from \"../services/fap/bridge.ts\";\n" },
      { file: `${HOME.host}/pane-models/b.ts`, code: "import type { LinkError } from \"../services/fap/pipe-link.ts\";\n" },
      { file: `${HOME.host}/panes/c.mjs`, code: "export * from \"../services/fap\";\n" },
      { file: `${HOME.host}/dialogs/d.test.ts`, code: "import bridge = require(\"../services/fap/bridge.ts\");\n" },
      { file: `${HOME.host}/approvals/e.ts`, code: "const load = () => import(`/repo/apps/host/services/fap/${'bridge'}.ts`);\n" },
      { file: `${HOME.host}/agents/f.ts`, code: "// a note on services/fap is not a use of it\nexport const f = 1;\n" },
    ];
    expect(coreReachesFap(planted)).toEqual([
      `${HOME.host}/agents/a.ts:1: ../services/fap/bridge.ts`,
      `${HOME.host}/pane-models/b.ts:1: ../services/fap/pipe-link.ts`,
      `${HOME.host}/panes/c.mjs:1: ../services/fap`,
      `${HOME.host}/agents/a.ts: names services/fap`,
      `${HOME.host}/pane-models/b.ts: names services/fap`,
      `${HOME.host}/panes/c.mjs: names services/fap`,
      `${HOME.host}/dialogs/d.test.ts: names services/fap`,
      `${HOME.host}/approvals/e.ts: names services/fap`,
    ]);
  });

  it("finds the names fap-drivers and omo-harness in apps/host and packages only under services/fap, in a file of any kind", () => {
    const tree = tracked(HOME.host, "packages").flatMap((file) => {
      const code = text(file);
      return code === undefined ? [] : [{ file, code }];
    });
    // the scan read the real tree: files of the host, of a package and of other kinds, and the bridge's own command
    // resolver (not this test) naming the program it starts
    const scanned = new Map(tree.map(({ file, code }) => [file, code]));
    for (const known of [`${HOME.host}/routes/dispatch.ts`, `${HOME.host}/layers.ts`, "packages/fap-link/link.ts"]) expect([known, scanned.has(known)]).toEqual([known, true]);
    expect(tree.some(({ file }) => !isSource(file) && !file.endsWith(".json") && !file.endsWith(".md"))).toBe(true);
    expect(/fap-drivers/.test(scanned.get(`${FAP}/link-serve.ts`) ?? "")).toBe(true);
    expect(/omo-harness/.test(scanned.get(`${FAP}/link-serve.ts`) ?? "")).toBe(true);
    expect(namesTheHarness(tree)).toEqual([]);
    expect(namesTheHarness([
      { file: `${HOME.host}/panes/planted.ts`, code: "// runs omo-harness link serve" },
      { file: `${HOME.host}/panes/renamed.ts`, code: "// runs fap-drivers link serve" },
      { file: "packages/fap-link/config.toml", code: "command = \"omo-harness\"" },
      { file: `${FAP}/bridge.ts`, code: "// omo-harness" },
    ])).toEqual([`${HOME.host}/panes/planted.ts`, `${HOME.host}/panes/renamed.ts`, "packages/fap-link/config.toml"]);
  });
});
