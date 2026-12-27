import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import * as ts from "typescript/ast";
import { HOME, SOURCE_EXTENSIONS, fail, folders, isTestCode, read, repo, resolveSource, within } from "../../scripts/source-scan.ts";
import { parseSourceFile } from "../../scripts/ts-api.ts";
import { workspaceImports } from "../../scripts/workspace-imports.ts";

/**
 * Legacy herdr, the runtime herdr-core replaces, is one module: herdr's socket client in LEGACY, reached only through
 * the runtime selector (SELECTOR). Everything else talks to the runtime through client.ts's wrappers, whichever
 * runtime answers, so the folder can be deleted with one edit to the selector. This holds over every file of the
 * repository Bun may load (apps, packages, scripts, .claude/skills, server/), and over the text of what runs it
 * (workflows, shell and PowerShell scripts, package.json). Test code (scripts/source-scan.ts isTestCode) is the one
 * exception: a test of the herdr runtime stands in for herdr's socket at the address the client dials.
 */
const { host, web, shared, scripts, hc } = HOME;
const LEGACY = `${host}/herdr/legacy/`;
const SELECTOR = `${host}/herdr/runtime-select.ts`;
/** The selector's terminal half: apart, so what only asks herdr a question (the supervisor) never loads the PTY host. */
const TERMINAL_SELECTOR = `${host}/herdr/terminal-select.ts`;
const CLIENT = `${host}/herdr/client.ts`;
const SOCKET_CLIENT = `${LEGACY}socket.ts`;

/** Every file of the repository, tracked or new and not ignored, as git lists it. */
function repositoryFiles(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: repo, stdout: "pipe", stderr: "pipe" });
  if (listed.exitCode !== 0) throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
  return listed.stdout.toString().split("\0").filter((file) => file !== "" && existsSync(join(repo, file))).sort();
}

const isCode = (file: string): boolean => SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension));
/** What runs code without importing it: a workflow or action, a shell or PowerShell script, a package's scripts. */
const isRunner = (file: string): boolean => /\.(?:sh|ps1|bash|zsh)$|(?:^|\/)package\.json$/.test(file) || (file.startsWith(".github/") && /\.ya?ml$/.test(file));
const mayImportLegacy = (file: string): boolean => file.startsWith(LEGACY) || file === SELECTOR || file === TERMINAL_SELECTOR;

const parsed = new Map<string, ts.SourceFile>();
/** `code` of `file` parsed once: each rule below reads the same files. */
function sourceOf(file: string, code: string): ts.SourceFile {
  const cached = parsed.get(file);
  if (cached?.text === code) return cached;
  const source = parseSourceFile(file, code);
  parsed.set(file, source);
  return source;
}

/** Each workspace package's folder, by its name (`@ovis/host` -> apps/host), from the manifests among `files`. */
function packageFolders(files: readonly string[]): Map<string, string> {
  return new Map(files.filter((file) => file.endsWith("/package.json")).flatMap((file) => {
    const name: unknown = (JSON.parse(read(file)) as { name?: unknown }).name;
    return typeof name === "string" && name.startsWith("@ovis/") ? [[name, posix.dirname(file)] as const] : [];
  }));
}

/** A small letter or a slash written as its number (`\x6c`), which no search of the text can read. */
const NUMBERED = /\\(?:(?:u00|u\{0*|x)(?:2f|5c|6[1-9a-f]|7[0-9a])|0?57|134|1[4-7][0-7])/i;

/**
 * Whether a string or an import in `code` can name a path into `folder`, by the folder's last segment as it stands in the
 * text: backslashes and line breaks may split it, and a separator, a quote or a template's `${` follows it. Parsing all
 * the repository's code takes far longer than reading it, and few files name the folder.
 */
function mayName(file: string, code: string, folder: string, packages: ReadonlyMap<string, string> = new Map()): boolean {
  // what stands in the folder names its neighbours without naming it
  if (file.startsWith(folder) || [...packages.values()].some((dir) => `${dir}/`.startsWith(folder))) return true;
  const split = String.raw`(?:\\\s*)*`;
  const leaf = folder.split("/").filter(Boolean).at(-1)!;
  return NUMBERED.test(code) || new RegExp(`${leaf.split("").join(split)}${split}[/\\\\"'\`$?]`).test(code);
}

/**
 * Each import of a file under `folder` (LEGACY unless named) in `code`, written relative or as a workspace package's subpath (`@ovis/host/…`):
 * static, dynamic, `require`, `import.meta.resolve`, type-only, `import("…")` types and re-exports alike, as `file:line: text`.
 */
function legacyImports(file: string, code: string, known: ReadonlySet<string>, packages: ReadonlyMap<string, string>, folder: string = LEGACY): string[] {
  if (!mayName(file, code, folder, packages)) return [];
  return workspaceImports(file, sourceOf(file, code), packages)
    .filter((use) => use.target !== undefined && (resolveSource(use.target, known) ?? use.target).startsWith(folder))
    .map((use) => `${file}:${use.line}: ${code.split("\n")[use.line - 1]!.trim().slice(0, 160)}`);
}

/** The names of `folder`'s files without their extension (`socket`): a runner or a string may load one by another spelling. */
function legacyStems(known: Iterable<string>, folder: string = LEGACY): string[] {
  return [...known].filter((file) => file.startsWith(folder)).map((file) => file.slice(folder.length).replace(/\.[cm]?[jt]sx?$/, ""));
}

/**
 * Whether `text` names a path into `folder` (LEGACY unless named) from whatever folder it is read in: its last two
 * segments (`herdr/legacy/`, from the repository, the host's folder or its package), or `<last>/<file>` from its parent
 * (`legacy/socket`), in any module spelling (`.ts`, `.js`, none), with Windows separators read as `/`.
 */
function namesLegacy(text: string, stems: readonly string[], folder: string = LEGACY): boolean {
  const path = text.replaceAll("\\", "/");
  const [parent, leaf] = folder.split("/").filter(Boolean).slice(-2);
  return path.includes(`${parent}/${leaf}/`) || stems.some((stem) => new RegExp(`(?:^|[^\\w.-])${leaf}/${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\.[cm]?[jt]sx?)?(?![\\w.-])`).test(path));
}

/** Each line of a runner's text that names a path into LEGACY, as `file:line: text`. */
function legacyMentions(file: string, text: string, stems: readonly string[]): string[] {
  return text.split("\n").flatMap((line, at) => namesLegacy(line, stems) ? [`${file}:${at + 1}: ${line.trim().slice(0, 160)}`] : []);
}

/**
 * Each string in `code` that names a path into LEGACY: a name kept in a constant and imported later, which no import
 * scan can follow. A relative one is resolved from the file's folder as an import would be (`./legacy/socket.js` from
 * apps/host/herdr). Comments are not strings, so prose may name the folder.
 */
function legacyStrings(file: string, code: string, stems: readonly string[], known: ReadonlySet<string>, folder: string = LEGACY): string[] {
  if (!mayName(file, code, folder)) return [];
  const source = sourceOf(file, code);
  const found = new Set<number>();
  const intoLegacy = (text: string): boolean => {
    if (namesLegacy(text, stems, folder)) return true;
    if (!text.startsWith(".")) return false;
    const target = posix.normalize(posix.join(posix.dirname(file), text.replaceAll("\\", "/")));
    return (resolveSource(target, known) ?? target).startsWith(folder);
  };
  const visit = (node: ts.Node): void => {
    const text = ts.isStringLiteralLikeNode(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) ? node.text : null;
    if (text !== null && intoLegacy(text)) found.add(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
    node.forEachChild(visit);
  };
  visit(source);
  return [...found].map((line) => `${file}:${line}: ${code.split("\n")[line - 1]!.trim().slice(0, 160)}`);
}

/** Code that names LEGACY's files as text to read, never to load. */
const READS_LEGACY_TEXT: Record<string, string> = {
  [`${folders(scripts)[0]}/verify-pending-lease.ts`]: "hashes herdr's socket write in its file for the pending-lease model's pin; never loads it",
  [`${folders(scripts)[0]}/verify-status-collector.ts`]: "hashes herdr's socket subscription in its file for the collector's pin; never loads it",
};

describe("legacy herdr", () => {
  const all = repositoryFiles();
  const known = new Set(all.filter(isCode));
  const code = all.filter((file) => isCode(file) && !isTestCode(file));
  const packages = packageFolders(all);
  const hostPackage = [...packages].find(([, folder]) => folder === host)?.[0];
  const stems = legacyStems(known);

  it("reads every root", () => {
    for (const root of [...[host, ...folders(web), shared, ...folders(scripts), ...folders(hc)].map((folder) => `${folder}/`), ".claude/skills/"]) {
      expect(code.some((file) => file.startsWith(root)), `no code file under ${root}: the check would not read it`).toBe(true);
    }
    expect(all.some((file) => file.startsWith(".github/") && isRunner(file))).toBe(true);
    expect(hostPackage, `${host}/package.json names the host's package`).toBeDefined();
  });

  it(`keeps herdr's socket client in ${LEGACY}, reached through ${SELECTOR}`, () => {
    expect(known.has(SOCKET_CLIENT), `${SOCKET_CLIENT} holds herdr's socket client`).toBe(true);
    expect(legacyImports(SELECTOR, read(SELECTOR), known, packages).length, `${SELECTOR} is the one way to ${LEGACY}`).toBeGreaterThan(0);
  });

  it(`imports ${LEGACY} only from ${LEGACY}, ${SELECTOR} and ${TERMINAL_SELECTOR}`, () => {
    const imports = code.filter((file) => !mayImportLegacy(file)).flatMap((file) => legacyImports(file, read(file), known, packages));
    const mentions = all.filter((file) => isRunner(file)).flatMap((file) => legacyMentions(file, read(file), stems));
    const strings = code.filter((file) => !mayImportLegacy(file) && !(file in READS_LEGACY_TEXT)).flatMap((file) => legacyStrings(file, read(file), stems, known));
    for (const file of Object.keys(READS_LEGACY_TEXT)) expect(known.has(file), `${file} is gone: drop its entry`).toBe(true);
    fail([...imports, ...mentions, ...strings],
      `Legacy herdr is reached only through the runtime selector, ${SELECTOR} (and its terminal half, ${TERMINAL_SELECTOR}), so ${LEGACY} can go with one edit there. Call the runtime through the wrappers in ${CLIENT}, which reach herdr's socket or a runtime served in this process alike; what only herdr's socket can do belongs in ${LEGACY}, exported to the selector.`);
  });

  // The PTY host runs herdr's live terminals (legacy herdr's attach), and two things of Ovis's own: the private sign-in,
  // and the test tooling that drives a TUI on a real PTY. herdr-core streams its terminals itself.
  const PTY = `${host}/pty/`;
  const PTY_USERS: Record<string, string> = {
    [`${host}/services/usage/usage-login.ts`]: "the private sign-in runs the agent's login on a PTY, on every runtime",
    [within(hc, "pty/host.ts")]: "the pre-move path a tool of an older checkout reaches the PTY host by (ovis-remote-vm-setup)",
  };
  const mayRunPty = (file: string): boolean =>
    file.startsWith(PTY) || file.startsWith(LEGACY) || file in PTY_USERS || file.startsWith(`${folders(scripts)[0]}/`);

  it(`runs the PTY host (${PTY}) only for legacy herdr, the private sign-in and test tooling`, () => {
    const ptyStems = legacyStems(known, PTY);
    const runners = code.filter((file) => !mayRunPty(file));
    fail([...runners.flatMap((file) => legacyImports(file, read(file), known, packages, PTY)), ...runners.flatMap((file) => legacyStrings(file, read(file), ptyStems, known, PTY))],
      `Only legacy herdr's terminal attach (${LEGACY}, through ${TERMINAL_SELECTOR}), the private sign-in and test tooling (${folders(scripts)[0]}/, test code) run on the PTY host: herdr-core streams its own terminals. A helper any child process needs goes in ${host}/platform/; a new use of a PTY of Ovis's own gets an entry in PTY_USERS with its reason.`);
    expect(code.filter((file) => file.startsWith(LEGACY)).flatMap((file) => legacyImports(file, read(file), known, packages, PTY)).length).toBeGreaterThan(0);
    for (const file of Object.keys(PTY_USERS)) expect(known.has(file), `${file} is gone: drop its entry`).toBe(true);
    // a path to the PTY host kept in a constant and loaded later, from a caller the rule does not allow
    const caller = `${host}/core/x.ts`;
    expect(legacyStrings(caller, `const host = "../pty/session.ts";\nconst pty = await import(host);`, ptyStems, new Set([...known, caller]), PTY)).toHaveLength(1);
    expect(legacyStrings(caller, `const note = "the PTY host runs herdr's attach";`, ptyStems, known, PTY)).toHaveLength(0);
  });

  it("finds an import of the folder however it is written", () => {
    const from = `${host}/core/x.ts`;
    const known = new Set([SOCKET_CLIENT, CLIENT, from]);
    const to = posix.relative(posix.dirname(from), SOCKET_CLIENT);
    const packages = new Map([["@ovis/host", host]]);
    const subpath = `@ovis/host/${SOCKET_CLIENT.slice(host.length + 1)}`;
    const found = (text: string) => legacyImports(from, text, known, packages).length;
    expect(found(`import { socketCall } from "${to}";`)).toBe(1);
    expect(found(`import type { Reply } from "${to}";`)).toBe(1);
    expect(found(`export { socketCall } from "${to}";`)).toBe(1);
    expect(found(`const legacy = await import("${to}");`)).toBe(1);
    expect(found(`const legacy = require("${to.replace(/\.ts$/, ".js")}");`)).toBe(1);
    expect(found(`type Reply = import("${subpath}").Reply;`)).toBe(1);
    expect(found(`import type Legacy = require("${subpath}");\nexport type Reply = Legacy.Reply;`)).toBe(1);
    expect(found(`export { socketCall } from "${subpath}";`)).toBe(1);
    expect(found(`import { herdrRpc } from "../herdr/client.ts";\n// "${to}" was the dial`)).toBe(0);
    // the same names with a letter or a slash escaped, or one or more line breaks inside
    for (const spelled of ["leg\\x61cy/", "leg\\u0061cy/", "leg\\u{61}cy/", "\\legacy/", "lega\\\ncy/", "lega\\\n\\\r\n\\\ncy/", "legacy\\/", "legacy\\x2f"]) {
      expect(found(`export { socketCall } from "${to.replace("legacy/", spelled)}";`), spelled).toBe(1);
      expect(legacyStrings(from, `const dial = "${to.replace("legacy/", spelled)}";`, legacyStems(known), known), spelled).toHaveLength(1);
    }
    expect(legacyStrings(from, 'const dial = `../herdr/legacy${"/socket.ts"}`;', [], new Set([...known, `${LEGACY}index.ts`]))).toHaveLength(1);
    expect(legacyImports(`${host}/core/x.cts`, `import legacy = require("${to}");`, new Set([...known, `${host}/core/x.cts`]), packages)).toHaveLength(1);
    const stems = legacyStems(known);
    const sibling = `${host}/herdr/x.ts`;
    expect(legacyStrings(from, `const dial = "${to}";\nconst legacy = await import(dial);`, stems, known)).toHaveLength(1);
    expect(legacyStrings(from, `const dial = \`./${to}\`;`, stems, known)).toHaveLength(1);
    expect(legacyStrings(sibling, 'const dial = "./legacy/socket.js";\nconst legacy = await import(dial);', stems, new Set([...known, sibling]))).toHaveLength(1);
    expect(legacyStrings(from, `// ${to} was the dial\nconst note = "the herdr socket";`, stems, known)).toHaveLength(0);
    expect(legacyMentions(".github/workflows/x.yml", `run: bun ${SOCKET_CLIENT}`, stems)).toHaveLength(1);
    expect(legacyMentions(".github/workflows/x.yml", `working-directory: ${host}\nrun: bun -e 'import("./herdr/legacy/socket.ts")'`, stems)).toHaveLength(1);
    expect(legacyMentions(`${host}/package.json`, "\"x\": \"cd herdr && bun legacy/socket.ts\"", stems)).toHaveLength(1);
    expect(legacyMentions(`${host}/package.json`, "\"x\": \"cd herdr && bun -e 'import(\\\"./legacy/socket.js\\\")'\"", stems)).toHaveLength(1);
    expect(legacyMentions(".github/workflows/x.ps1", "bun .\\herdr\\legacy\\socket.ts", stems)).toHaveLength(1);
    expect(legacyMentions(".github/workflows/x.ps1", "bun .\\legacy\\socket", stems)).toHaveLength(1);
    expect(legacyMentions("package.json", `"x": "bun -e 'import(\\"${subpath}\\")'"`, stems)).toHaveLength(1);
    expect(legacyMentions(".github/workflows/x.yml", "run: bun tools/legacy-env.ts && bun socket.ts", stems)).toHaveLength(0);
    expect(legacyMentions(".github/workflows/x.yml", "run: cat tools/legacy/socket.json", stems)).toHaveLength(0);
    // a tool's own config naming a path (a review filter) is no runner
    expect([".github/workflows/ci.yml", ".github/actions/setup-ci/action.yml", "install.sh", "package.json", ".coderabbit.yaml"].map(isRunner)).toEqual([true, true, true, true, false]);
  });
});
