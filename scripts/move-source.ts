import { posix } from "node:path";
import * as ts from "typescript/ast";
import type { MoveTree } from "./move-map.ts";
import { isTestCode, resolveSource } from "./source-scan.ts";
import { parseSourceFile } from "./ts-api.ts";

/** Uses of a moved file's own place that a person read and found right after the move: file, a piece of the line, why. */
const CHECKED: readonly (readonly [string, string, string])[] = [
  ["server/entries.ts", "new URL(file, import.meta.url)", "the compiled binary's place, which no move changes"],
  ["server/statusline-install.ts", "new URL(`./${name}`, import.meta.url)", "names statusline-context.ts and statusline-capture.ts, which move with it"],
  ["server/conversation.test.ts", "const agentDir = import.meta.dir;", "any folder that is there will do"],
  ["server/conversation.test.ts", "fs.statSync(import.meta.dir)", "the stat of any folder will do"],
  ["scripts/server-move.ts", "/^(?:server\\/)?agents\\/([^/]+)/", "reads the agents' folders of the layout the moves make, never a file's place"],
];

export const escapePattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface SourceMove extends MoveTree {
  entries: ReadonlySet<string>;
  formTo: ReadonlyMap<string, string>;
  repoMode: boolean;
}

/** Resolve each specifier in the old checkout, then spell it from the importer's destination. */
export function sourceEdits({ moves, trackedSet, dirs, split, entries, formTo, at, repoMode, byHand, refused }: SourceMove) {
  const moving = (file: string) => moves.has(file);
  const movedFolders = new Set([...moves.keys()].map(posix.dirname));
  const movingDirectory = (path: string): boolean => repoMode && dirs.has(path) && (at(path) !== path || split.has(path));
  const rootNames = new Set([...moves.keys()].map((file) => file.split("/")[0]));
  const movedNames = [...new Set([...moves.keys()].map((file) => posix.basename(file)))].sort((a, b) => b.length - a.length);
  /** A relative path ending in a moved file's name, inside a string this tool does not read as a path. */
  const relativeName = movedNames.length === 0 ? null : new RegExp(`(?:^|[^\\w./-])((?:\\.\\.?/)+)((?:[\\w.-]+/)*(?:${movedNames.map(escapePattern).join("|")}))(?![\\w-])`, "g");
  /**
   * Whether a relative path (`climb` then `tail`) in a string of `file` that is read as no path may go stale with the
   * move: not when the written-out paths below rewrite it, when its tail names no moved file, or when it names one from
   * `file` itself and still does after the move.
   */
  function staleRelative(file: string, climb: string, tail: string): boolean {
    if (/^server\//.test(tail) || formTo.has(tail)) return false;
    if (![...moves.keys()].some((moved) => moved === tail || moved.endsWith(`/${tail}`))) return false;
    const named = posix.normalize(posix.join(posix.dirname(file), climb + tail));
    return !(trackedSet.has(named) && posix.relative(posix.dirname(at(file)), at(named)) === posix.normalize(climb + tail));
  }
  const OWN_FOLDER = "own folder";
  /**
   * `written`, a path relative to `file`, as it must read once `file` and what it names sit where they move to, with
   * the repository path it names; OWN_FOLDER for a computed name in the file's own folder, null when it names nothing tracked.
   */
  function rebase(file: string, written: string, module: boolean, whole: boolean): { text: string; target: string } | typeof OWN_FOLDER | null {
    const query = /[?#].*$/.exec(written)?.[0] ?? "";
    const bare = written.slice(0, written.length - query.length);
    const from = posix.dirname(file);
    const absolute = posix.normalize(posix.join(from, bare)).replace(/\/$/, "") || ".";
    let target: string, rest = "", loaded = "", spelled = "";
    const real = module ? resolveSource(absolute, trackedSet) : undefined;
    if (trackedSet.has(absolute)) target = absolute;
    else if (real !== undefined) {
      // `./x` loads x.ts or x/index.ts, and `./x.js` loads x.ts: what Bun adds or swaps in stays as it is written
      const stem = real.startsWith(absolute) ? absolute : absolute.replace(/\.[cm]?jsx?$/, "");
      target = real;
      loaded = real.slice(stem.length);
      spelled = absolute.slice(stem.length);
    } else if (dirs.has(absolute.replace(/\/$/, "") || ".")) {
      target = absolute.replace(/\/$/, "") || ".";
      rest = bare.endsWith("/") ? "/" : "";
      if (target === from && !whole) return OWN_FOLDER;
    } else {
      const cut = absolute.lastIndexOf("/");
      const dir = cut < 0 ? "." : absolute.slice(0, cut);
      if ((!bare.includes("/") && !bare.startsWith(".")) || !dirs.has(dir)) return null;
      if (dir === from) return OWN_FOLDER;
      target = dir;
      rest = `/${absolute.slice(cut + 1)}`;
    }
    if (!moving(file) && at(target) === target) return { text: written, target };
    let next = posix.relative(posix.dirname(at(file)), at(target)) || ".";
    if (loaded && next.endsWith(loaded)) next = next.slice(0, -loaded.length) + spelled;
    else if (loaded.startsWith("/index.") && posix.basename(next) === loaded.slice(1)) next = ".";
    if (!next.startsWith(".") && (bare.startsWith("./") || module)) next = `./${next}`;
    return { text: `${next}${rest}`.replace(/^\.\/\.\.\//, "../") + query, target };
  }

  const straddled = new Map<string, string | null>();
  /** the folders moved files leave, by name: a pattern that names none of them names no moved file's place */
  const left = [...new Set([...moves.keys()].map((file) => posix.dirname(file) === "." ? posix.basename(file) : posix.basename(posix.dirname(file))))];
  /** The first moved file a pattern that names a folder it leaves matches at its old place and not at its new one, or the reverse; null for none. */
  function straddles(source: string, flags: string): string | null {
    const key = `${flags}/${source}`;
    if (!left.some((folder) => source.includes(folder))) return null;
    if (!straddled.has(key)) {
      let matches: RegExp | null = null;
      // a pattern this runtime cannot build names no path for it either
      try { matches = new RegExp(source, flags.replace(/[gy]/g, "")); } catch { /* left as written */ }
      straddled.set(key, matches === null ? null : [...moves].find(([from, to]) => matches.test(from) !== matches.test(to))?.[0] ?? null);
    }
    return straddled.get(key)!;
  }

  type Edit = { start: number; end: number; text: string };
  const checked = (file: string, line: string): boolean => CHECKED.some(([path, piece]) => path === file && line.includes(piece));

  return function editsOf(file: string, code: string): Edit[] {
    const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : /\.(?:mjs|js|cjs)$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
    const source = parseSourceFile(file, code, kind);
    const edits: Edit[] = [];
    const handled = new Set<ts.Node>();
    const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const flag = (node: ts.Node, what: string): void => {
      const line = lineOf(node);
      if (!checked(file, code.split("\n")[line - 1]!)) byHand.push(`${at(file)}:${line}: ${what}`);
    };
    const isMeta = (node: ts.Node, name: string): boolean => ts.isPropertyAccessExpression(node) && ts.isMetaProperty(node.expression) && node.name.text === name;
    const isPlace = (node: ts.Node): boolean => isMeta(node, "dir") || isMeta(node, "dirname");
    /** the fixed text a literal or a template starts with, and where that text sits in the file */
    const head = (node: ts.Node): { text: string; start: number; end: number; whole: boolean } | null => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { text: node.text, start: node.getStart(source) + 1, end: node.getEnd() - 1, whole: true };
      if (ts.isTemplateExpression(node)) return { text: node.head.text, start: node.head.getStart(source) + 1, end: node.head.getEnd() - 2, whole: false };
      return null;
    };
    const plain = (node: ts.Node): node is ts.StringLiteralLikeNode => ts.isStringLiteralLikeNode(node);
    // A directory in a staging list or under a computed base can describe the installed layout.
    // Preserve the literal for the later text pass too; only the caller knows its contract.
    const keepPiece = (node: ts.Node, path: string): void => {
      flag(node, `${path} is a moved path under a computed base or in a folder list: check source and staged layouts`);
      edits.push({ start: node.getStart(source), end: node.getEnd(), text: node.getText(source) });
    };
    /** A path from the file's own place that names an entry at server/'s top: the compiled binary has no such place. */
    const entryFromHere = (node: ts.Node, target: string, changed: boolean): void => {
      if ((changed || moving(file)) && entries.has(at(target)) && !isTestCode(file))
        refused.push(`${file}:${lineOf(node)} names the thread entry ${at(target)} from its own place, which in the compiled binary is the one bundled file: ask threadEntry("${posix.basename(target)}") of server/entries.ts for it instead, then run this again.`);
    };
    const rewrite = (node: ts.Node, module: boolean, what: string, fromPlace = false): void => {
      const literal = head(node);
      if (literal === null) { if (moving(file)) flag(node, `${what} is not a literal`); return; }
      handled.add(node);
      if (module && !literal.text.startsWith(".")) return;
      const next = rebase(file, literal.text, module && literal.whole, literal.whole);
      if (next === OWN_FOLDER) { if (moving(file)) flag(node, `${what} "${literal.text}…" names a neighbour by a computed name`); return; }
      if (next === null) { if (moving(file) && literal.text !== "") flag(node, `${what} "${literal.text}" names nothing tracked`); return; }
      if (fromPlace) entryFromHere(node, next.target, next.text !== literal.text);
      if (next.text !== literal.text || repoMode) edits.push({ start: literal.start, end: literal.end, text: next.text === literal.text ? code.slice(literal.start, literal.end) : next.text });
    };
    /** A join or a resolve of node:path, the only calls this tool reads as building a path from their arguments. */
    const buildsPath = (node: ts.Node): node is ts.CallExpression => ts.isCallExpression(node)
      && /^(?:join|resolve)$/.test(ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText(source));
    /** Consecutive literals of a join or a resolve that spell a repository path out (`"server", "x.ts"`), and a moved folder joined to a computed name. */
    const repositoryParts = (call: ts.CallExpression): void => {
      if (!buildsPath(call)) return;
      if (repoMode && file.startsWith("scripts/server-move")) return; // these names describe the input tree or a fixture
      const args = call.arguments;
      for (let first = 0; first < args.length;) {
        if (!plain(args[first]!) || handled.has(args[first]!)) { first++; continue; }
        let last = first;
        while (last + 1 < args.length && plain(args[last + 1]!)) last++;
        const run = args.slice(first, last + 1) as ts.StringLiteralLikeNode[];
        const path = posix.normalize(run.map((arg) => arg.text).join("/"));
        if (repoMode && split.has(path)) {
          flag(call, `joins the split folder ${path}: choose the subtree(s) this caller needs`);
          const start = run[0]!.getStart(source), end = run.at(-1)!.getEnd();
          edits.push({ start, end, text: code.slice(start, end) });
          first = last + 1;
          continue;
        }
        if ((run.length > 1 || repoMode) && at(path) !== path && (run.length > 1 || first > 0)) {
          const base = first > 0 ? args[first - 1]?.getText(source) : undefined;
          if (repoMode && base && !/^(?:repo|root|ROOT|process\.cwd\(\))$/.test(base)) {
            const start = run[0]!.getStart(source), end = run.at(-1)!.getEnd();
            flag(call, `joins ${path} under ${base}, not a known checkout root: distinguish source from staged or installed files`);
            edits.push({ start, end, text: code.slice(start, end) });
            first = last + 1;
            continue;
          }
          const quote = code[run[0]!.getStart(source)]!;
          edits.push({ start: run[0]!.getStart(source), end: run.at(-1)!.getEnd(), text: at(path).split("/").map((part) => `${quote}${part}${quote}`).join(", ") });
        } else if (movedFolders.has(path) && args[last + 1] !== undefined && mayName(path, args[last + 1]!)) flag(call, `joins ${path} to a computed name: if that names a moved file, write its repository path out`);
        first = last + 1;
      }
    };
    const pattern = (node: ts.Node, source: string, flags: string): void => {
      const moved = straddles(source, flags);
      if (moved !== null) flag(node, `a regular expression matches ${moved} on one side of its move only: make it match the file wherever it is, by its name (a move never renames a file)`);
      else if (repoMode && source.includes("/") && source.split(/[^\w-]+/).some((word) => rootNames.has(word)))
        flag(node, "a regular expression names a moved root inside other text; its input is not necessarily a repository path");
    };
    /** Whether a computed name joined to `folder` may be one of the files that move out of it, by the template's fixed head. */
    const mayName = (folder: string, name: ts.Node): boolean => {
      const fixed = ts.isTemplateExpression(name) ? name.head.text : "";
      return [...moves.keys()].some((moved) => posix.dirname(moved) === folder && posix.basename(moved).startsWith(fixed));
    };
    const visit = (node: ts.Node): void => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) rewrite(node.moduleSpecifier, true, "module");
      else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) rewrite(node.argument.literal, true, "module");
      else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const args = node.arguments ?? [];
        const callee = node.expression.getText(source);
        const placeAt = args.findIndex(isPlace);
        if (callee === "RegExp" && args[0] !== undefined && plain(args[0])) pattern(node, args[0].text, args[1] !== undefined && plain(args[1]) ? args[1].text : "");
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword || /^(?:require|require\.resolve|mock\.module|import\.meta\.resolve|import\.meta\.resolveSync)$/.test(callee)) {
          if (args[0] !== undefined && head(args[0])?.text.startsWith(".")) rewrite(args[0], true, "module");
        } else if (callee === "URL" && args[1] !== undefined && isMeta(args[1], "url")) {
          handled.add(args[1]);
          if (args[0] !== undefined) rewrite(args[0], false, "URL", true);
        } else if (callee === "Bun.resolveSync" && args[1] !== undefined && isMeta(args[1], "dir")) {
          handled.add(args[1]);
          if (args[0] !== undefined) rewrite(args[0], true, "module");
        } else if (placeAt >= 0 && placeAt < args.length - 1 && buildsPath(node)) {
          // join(import.meta.dir, "a", "b", `c-${x}`): the literals after it, up to a template, are one path; any other
          // use of the file's own place, join(import.meta.dir) alone and readdirSync(import.meta.dir) too, is left to a person
          handled.add(args[placeAt]!);
          const run: ts.Node[] = [];
          for (const arg of args.slice(placeAt + 1)) {
            const literal = head(arg);
            if (literal === null) break;
            run.push(arg);
            if (!literal.whole) break;
          }
          for (const arg of run) handled.add(arg);
          if (run.length === 0) { if (moving(file)) flag(node, "a path from import.meta.dir that is not a literal"); }
          else {
            const first = head(run[0]!)!, last = head(run.at(-1)!)!;
            const written = run.map((arg) => head(arg)!.text).join("/");
            const next = rebase(file, written, false, last.whole);
            if (next === OWN_FOLDER) { if (moving(file)) flag(node, `path "${written}…" from import.meta.dir names a neighbour by a computed name`); }
            else if (next === null) { if (moving(file)) flag(node, `path "${written}" from import.meta.dir names nothing tracked`); }
            else if (!last.whole && movingDirectory(next.target)) {
              flag(node, `joins ${next.target} to a computed name from this file: check source and staged layouts`);
              edits.push({ start: first.start, end: last.end, text: code.slice(first.start, last.end) });
            } else {
              entryFromHere(node, next.target, next.text !== written);
              if (next.text !== written) {
                if (run.length === 1) edits.push({ start: first.start, end: first.end, text: next.text });
                else if (last.whole) edits.push({ start: run[0]!.getStart(source), end: run.at(-1)!.getEnd(), text: JSON.stringify(next.text) });
                else if (!next.text.endsWith(last.text)) flag(node, `path "${written}" could not be rewritten in place`);
                // literals, then a template: the literals become one, the template keeps its own head
                else edits.push({ start: run[0]!.getStart(source), end: run.at(-2)!.getEnd(), text: JSON.stringify(next.text.slice(0, next.text.length - last.text.length).replace(/\/$/, "")) });
              }
            }
          }
        }
        if (ts.isCallExpression(node)) repositoryParts(node);
      } else if (repoMode && ts.isArrayLiteralExpression(node)) {
        for (const item of node.elements) if (plain(item) && movingDirectory(item.text)) keepPiece(item, item.text);
      } else if (repoMode && ts.isTemplateExpression(node) && !handled.has(node)) {
        for (const { literal } of node.templateSpans) {
          const path = literal.text.startsWith("/") ? literal.text.slice(1).replace(/\/$/, "") : "";
          if (movingDirectory(path) || moves.has(path)) keepPiece(literal, path);
        }
      } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken && isPlace(node.left)) {
        handled.add(node.left);
        handled.add(node.right);
        const literal = head(node.right);
        if (literal?.text.startsWith("/")) {
          const next = rebase(file, `.${literal.text}`, false, literal.whole);
          if (next === OWN_FOLDER) { if (moving(file)) flag(node, `import.meta.dir + "${literal.text}…" names a neighbour by a computed name`); }
          else if (next === null || next.text.startsWith("..")) { if (moving(file) || next !== null) flag(node, `import.meta.dir + "${literal.text}"`); }
          else {
            const text = `/${next.text.replace(/^\.\//, "")}`;
            entryFromHere(node, next.target, text !== literal.text);
            if (text !== literal.text) edits.push({ start: literal.start, end: literal.end, text });
          }
        } else if (moving(file)) flag(node, "import.meta.dir + something that is not a literal");
      } else if (moving(file) && (isPlace(node) || isMeta(node, "url")) && !handled.has(node)) {
        flag(node, `${node.getText(source)} used in a way this tool does not read`);
      } else if (ts.isRegularExpressionLiteral(node)) {
        const cut = node.text.lastIndexOf("/");
        pattern(node, node.text.slice(1, cut), node.text.slice(cut + 1));
        if (repoMode) edits.push({ start: node.getStart(source), end: node.getEnd(), text: node.getText(source) });
      } else if (moving(file) && ts.isIdentifier(node) && /^__(?:dirname|filename)$/.test(node.text)) {
        flag(node, `${node.text} used in a way this tool does not read`);
      } else if ((plain(node) || (ts.isTemplateHead(node) && !handled.has(node.parent))) && !handled.has(node) && /^\.\.?\//.test(node.text)) {
        // Its base belongs to the caller (possibly a simulated importer), not to this source file.
        const start = node.getStart(source), end = node.getEnd();
        if (!edits.some((edit) => edit.start <= start && end <= edit.end)) {
          edits.push({ start, end, text: code.slice(start, end) });
          flag(node, `relative string "${node.text}" is not a module specifier: check its caller's base`);
        }
      } else if ((plain(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && !handled.has(node)) {
        // a path this tool does not read: code a test keeps in a string, or a map keyed by specifiers
        for (const [, climb, tail] of relativeName === null ? [] : node.text.matchAll(relativeName))
          if (staleRelative(file, climb!, tail!)) flag(node, `a string holds "${climb}${tail}", a relative path to a moved file's name, which this tool does not rewrite`);
      }
      node.forEachChild(visit);
    };
    visit(source);
    return edits;
  };
}
