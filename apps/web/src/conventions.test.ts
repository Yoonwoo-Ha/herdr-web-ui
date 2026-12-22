import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import * as ts from "typescript/ast";
import { HOME, fail, folders, lineOf, read, repo, stripComments, under } from "../../../scripts/source-scan.ts";
import { parseSourceFile } from "../../../scripts/ts-api.ts";

// The top-level folders by role (scripts/ratchets/roots.json), so a move of one changes roots.json and nothing here.
const { web, host, shared, scripts, hc, native } = HOME;

function declarationValues(css: string): string[] {
  const values: string[] = [];
  for (const [, piece, end] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^;{}]*)([;{}])/g)) {
    if (end === "{") continue;
    const colon = piece!.indexOf(":");
    if (colon < 0 || piece!.trim().startsWith("@")) continue;
    values.push(piece!.slice(colon + 1).replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, "\"\"").replace(/\s+/g, " ").trim());
  }
  return values;
}

const CSS_STRING = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g;

function selectors(css: string): string[] {
  const preludes: string[] = [];
  let text = "", quote = "";
  for (let at = 0; at < css.length; at += 1) {
    const char = css[at]!;
    if (quote === "" && css.startsWith("/*", at)) { at = css.indexOf("*/", at + 2) + 1 || css.length; continue; }
    if (char === "\\") { text += char + (css[at + 1] ?? ""); at += 1; continue; }
    if (quote !== "") { if (char === quote) quote = ""; }
    else if (char === "\"" || char === "'") quote = char;
    else if (char === "{") { preludes.push(text.trim()); text = ""; continue; }
    else if (char === ";" || char === "}") { text = ""; continue; }
    text += char;
  }
  return preludes.filter((prelude) => !prelude.startsWith("@")).flatMap((prelude) => splitTopLevel(prelude, /,/)).map((selector) => selector.replace(/\s+/g, " ").trim());
}

/** `:ha\s(` is `:has(` to the browser. */
function unescapeCss(text: string): string {
  return text.replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (_, hex: string | undefined, char: string) => hex !== undefined ? String.fromCodePoint(parseInt(hex, 16)) : char);
}

function hasPseudo(selector: string): boolean {
  return /:has\(/i.test(unescapeCss(selector.replace(CSS_STRING, "\"\"")));
}

/** Splits on `separator` outside parentheses, brackets, strings and escapes. */
function splitTopLevel(text: string, separator: RegExp): string[] {
  const parts = [""];
  let depth = 0;
  let quote = "";
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === "\\") { parts[parts.length - 1] += char + (text[at + 1] ?? ""); at += 1; continue; }
    if (quote !== "") { if (char === quote) quote = ""; }
    else if (char === "\"" || char === "'") quote = char;
    else if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (depth === 0 && separator.test(char)) { parts.push(""); continue; }
    parts[parts.length - 1] += char;
  }
  return parts.filter((part) => part.trim() !== "");
}

/**
 * The last compound of a selector has a class, an id or a tag to match on: its own, or one in every
 * alternative of an :is() or :where() in it. :not(), :has() and other pseudo-classes name nothing.
 */
function subjectNamesElements(selector: string): boolean {
  const compound = unescapeCss((splitTopLevel(selector, /[\s>+~]/).at(-1) ?? "").replace(CSS_STRING, "\"\""));
  const lists: string[] = [];
  let own = "";
  for (let at = 0; at < compound.length;) {
    const call = /^::?([\w-]+)\(/.exec(compound.slice(at));
    if (call === null) { own += compound[at]; at += 1; continue; }
    let depth = 0, end = at + call[0].length - 1;
    for (; end < compound.length; end += 1) { if (compound[end] === "(") depth += 1; if (compound[end] === ")" && --depth === 0) break; }
    if (["is", "where"].includes(call[1]!.toLowerCase())) lists.push(compound.slice(at + call[0].length, end));
    at = end + 1;
  }
  own = own.replace(/\[[^\]]*\]|::?[\w-]+/g, "");
  return /^[a-z]|[.#](?:[\w-]|[^\x00-\x7f]|\\.)/i.test(own) || lists.some((list) => splitTopLevel(list, /,/).every(subjectNamesElements));
}

/** The CSS named colors (CSS Color 4), which match in any case like the rest of CSS. */
const NAMED_COLORS = "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(" ");
const COLOR_LITERAL = new RegExp(String.raw`#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(|(?<![\w-])(?:${NAMED_COLORS.join("|")})(?![\w-])`, "i");

describe("component CSS", () => {
  it("sizes viewport fallbacks with dynamic height", () => {
    const offenders = under([web], "**/*.css").flatMap((file) =>
      declarationValues(read(file)).filter((value) => /\b100vh\b/i.test(value)).map((value) => `${file}: ${value}`),
    );
    fail(offenders, "Use var(--app-height, 100dvh), or 100dvh for a measured-room fallback, so browser chrome and the phone keyboard do not enlarge the visible viewport.");
  });

  // The light theme and the opt-in palettes are only token overrides in apps/web/src/styles.css: a literal
  // in a component stylesheet stays the same in every theme, and `!important` beats the order the
  // primitives rely on.
  it(`uses tokens only: no color literal and no !important outside ${web}/styles.css`, () => {
    const offenders = under([web], "**/*.css").filter((file) => file !== `${web}/styles.css`).flatMap((file) => {
      const css = read(file);
      return [
        ...declarationValues(css).filter((value) => COLOR_LITERAL.test(value)).map((value) => `${file}: ${value}`),
        ...(css.replace(/\/\*[\s\S]*?\*\//g, "").match(/!\s*important/g) ?? []).map(() => `${file}: !important`),
      ];
    });
    fail(offenders, `Component CSS takes colors from the tokens in ${web}/styles.css (var(--…), or color-mix() of tokens) and wins by order at the same specificity, never by !important. Add a token to ${web}/styles.css (both themes) and DESIGN.md if none fits.`);
  });

  // Blink restyles the whole subtree under a `:has()` anchor (the pane's, with the terminal in it)
  // on any change below it when some `:has()` rule's subject has nothing to match on (#3921).
  it("gives every :has() rule a subject with a class, an id or a tag", () => {
    const offenders = under([web], "**/*.css").flatMap((file) =>
      selectors(read(file)).filter((selector) => hasPseudo(selector) && !subjectNamesElements(selector)).map((selector) => `${file}: ${selector}`));
    fail(offenders, "A :has() rule whose subject is only `*`, :not(…) or other pseudo-classes makes Blink restyle every element under each :has() anchor on any DOM change, the terminal's rows included. Name the subject's class or tag (`> :is(.a, .b)`), or move the condition into a class the component sets.");
  });

  it("finds the subject of a :has() rule", () => {
    expect(selectors(".a:has(.b) > *, .a:has(.b) > button { x: y }")).toEqual([".a:has(.b) > *", ".a:has(.b) > button"]);
    expect(hasPseudo(".a:has(.b) > *")).toBe(true);
    expect(hasPseudo(".a > *")).toBe(false);
    expect(subjectNamesElements(".a:has(.b) > *")).toBe(false);
    expect(subjectNamesElements(".a:has(.b) > button")).toBe(true);
  });

  it("reads declaration values, not selectors or comments", () => {
    expect(declarationValues("#main .a:hover { color: var(--text); white-space: nowrap }")).toEqual(["var(--text)", "nowrap"]);
    expect(declarationValues("/* color: #fff; */ .a { content: \"#fff black\"; }")).toEqual(["\"\""]);
    expect(declarationValues(".a { border: 1px solid #2a2621 }").filter((value) => COLOR_LITERAL.test(value))).toEqual(["1px solid #2a2621"]);
    expect(COLOR_LITERAL.test("color-mix(in srgb, var(--accent) 25%, transparent)")).toBe(false);
  });
});

function tokens(css: string, selector: string): Map<string, string> {
  const found = new Map<string, string>();
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (let at = 0; at < text.length;) {
    const open = text.indexOf("{", at);
    if (open < 0) break;
    let close = open + 1;
    for (let depth = 1; depth > 0 && close < text.length; close++) depth += text[close] === "{" ? 1 : text[close] === "}" ? -1 : 0;
    if (text.slice(at, open).replace(/\s+/g, " ").trim() === selector) {
      for (const [, name, value] of text.slice(open + 1, close - 1).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) found.set(name!, value!.replace(/\s+/g, " ").trim());
    }
    at = close;
  }
  return found;
}

interface DesignReference { kind: "class" | "token" | "path"; name: string; prefix: boolean; line: number }

/**
 * What DESIGN.md's code spans name in this repository: a class (`.a.is-b`, `:is(.a, .b)`, a prefix
 * `.modal*`), a custom property (`--accent`, `var(--x)`, a prefix `--syntax-*`) and a file (`lib/x.ts`
 * is `apps/web/src/lib/x.ts`). A class is lower-case kebab, so a member access (`window.focus()`), a font
 * (`.ZedMono`) or a file name (`logo-dark.png`) is none; a flag after its command (`claude --resume`)
 * is no custom property.
 */
/** A file DESIGN.md names: in a folder of the web, the host, the scripts, shared or hc, or in the web's lib/ and components/. */
const DESIGN_PATH = new RegExp(`(?<![\\w./-])((?:${[...[web, host, scripts, shared, hc].flatMap((role) => folders(role)), "lib", "components"]
  .map((folder) => folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})/[\\w./-]*\\w\\.[a-z]+)(?![\\w/-])`, "g");

function designReferences(markdown: string): DesignReference[] {
  const found: DesignReference[] = [];
  for (const [index, text] of markdown.split("\n").entries()) {
    for (const [, span] of text.matchAll(/\x60([^\x60\n]+)\x60/g)) {
      const line = index + 1;
      for (const [, path] of span!.matchAll(DESIGN_PATH)) {
        found.push({ kind: "path", name: /^(?:lib|components)[/]/.test(path!) ? `${web}/${path}` : path!, prefix: false, line });
      }
      for (const [, name, star] of span!.matchAll(/(?<![\w-]\s*)(?<![\w-])(--[a-zA-Z][\w-]*)(\*?)/g)) found.push({ kind: "token", name: name!, prefix: star === "*", line });
      for (const [, compound] of span!.replace(/<[^>\s]+>/g, "@").matchAll(/(?:^|[\s(,>+~])((?:\.[a-z][a-z0-9-]*\*?(?:\[[^\]]*\]|::?[\w-]+(?:\([^)]*\))?)*)+)(?=$|[\s,;)>+~{])/g)) {
        for (const [, name, star] of compound!.replace(/\[[^\]]*\]/g, "").matchAll(/\.([a-z][a-z0-9-]*)(\*?)/g)) found.push({ kind: "class", name: name!, prefix: star === "*", line });
      }
    }
  }
  return found;
}

const CLASS_TOKEN = /^[a-z][a-z0-9-]*$/;
const HAS_CLASS_SITE = /\b(?:className|classList|querySelector|querySelectorAll|closest|matches\s*\(|[a-zA-Z0-9_]ClassName)\b|\bclass\s*[:=]/;
const SELECTOR_CALLS = new Set(["querySelector", "querySelectorAll", "closest", "matches"]);
const CLASSLIST_CALLS = new Set(["add", "remove", "toggle", "contains", "replace"]);

function addClassWords(into: Set<string>, text: string): void {
  for (const word of text.trim().split(/\s+/)) if (CLASS_TOKEN.test(word)) into.add(word);
}

function addSelectorClasses(into: Set<string>, selector: string): void {
  const cleaned = selector.replace(CSS_STRING, "\"\"").replace(/\[[^\]]*\]/g, "");
  for (const [, name] of cleaned.matchAll(/\.([a-z][a-z0-9-]*)/g)) into.add(name!);
}

/** Class selectors defined or referenced in a stylesheet's selector preludes (never declaration properties or values). */
function cssClasses(css: string): Set<string> {
  const into = new Set<string>();
  for (const selector of selectors(css)) addSelectorClasses(into, selector);
  return into;
}

/** String values a class-bearing TS/TSX expression can produce, ignoring boolean conditions and comparisons. */
function classExprStrings(node: ts.Node): string[] {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) return classExprStrings(node.expression);
  if (ts.isConditionalExpression(node)) return [...classExprStrings(node.whenTrue), ...classExprStrings(node.whenFalse)];
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return ["", ...classExprStrings(node.right)];
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) return [...classExprStrings(node.left), ...classExprStrings(node.right)];
    if (op === ts.SyntaxKind.PlusToken) {
      const left = classExprStrings(node.left), right = classExprStrings(node.right);
      if (left.length > 0 && right.length > 0 && left.length * right.length <= 32) return left.flatMap((l) => right.map((r) => l + r));
      return [...left, ...right];
    }
    return [];
  }
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((el) => classExprStrings(el));
  if (ts.isTemplateExpression(node)) {
    const out: string[] = [];
    let frag = "";
    const pushLiteral = (lit: string): void => {
      const match = /^(.*?)([^\s]*)$/s.exec(lit)!;
      if (match[1]) out.push(match[1]);
      frag = match[2] ?? "";
    };
    pushLiteral(node.head.text);
    for (const span of node.templateSpans) {
      const vals = classExprStrings(span.expression);
      const leadMatch = /^([^\s]*)(.*)$/s.exec(span.literal.text)!;
      const lead = leadMatch[1]!;
      const rest = leadMatch[2]!;
      if (frag !== "") {
        if (vals.length > 0) {
          for (const val of vals) out.push(frag + val + (/\s$/.test(val) ? "" : lead));
          if (lead !== "" && vals.some((val) => /\s$/.test(val))) out.push(lead);
        } else {
          out.push(frag);
        }
        frag = "";
      } else if (vals.length > 0) {
        for (const val of vals) out.push(val + (/\s$/.test(val) ? "" : lead));
        if (lead !== "" && vals.some((val) => /\s$/.test(val))) out.push(lead);
      }
      pushLiteral(rest);
    }
    if (frag !== "") out.push(frag);
    return out;
  }
  if (ts.isCallExpression(node)) {
    if (ts.isPropertyAccessExpression(node.expression) && ["join", "filter", "map", "concat"].includes(node.expression.name.text)) {
      return classExprStrings(node.expression.expression);
    }
    return node.arguments.flatMap((arg) => classExprStrings(arg));
  }
  return [];
}

/** Class names written or queried in a TS/TSX file (JSX/prop className, classList.*, and DOM selector calls only). */
function tsClasses(file: string, text: string): Set<string> {
  const into = new Set<string>();
  if (!HAS_CLASS_SITE.test(text)) return into;
  const source = parseSourceFile(file, text, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node: ts.Node): void => {
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && (node.name.text === "className" || node.name.text === "class" || node.name.text.endsWith("ClassName"))) {
      if (node.initializer) {
        if (ts.isStringLiteral(node.initializer)) addClassWords(into, node.initializer.text);
        else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) {
          for (const piece of classExprStrings(node.initializer.expression)) addClassWords(into, piece);
        }
      }
    } else if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && (node.name.text === "className" || node.name.text === "class")) {
      for (const piece of classExprStrings(node.initializer)) addClassWords(into, piece);
    } else if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.EqualsToken || node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken)
      && ts.isPropertyAccessExpression(node.left) && node.left.name.text === "className") {
      for (const piece of classExprStrings(node.right)) addClassWords(into, piece);
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      if (CLASSLIST_CALLS.has(method) && ts.isPropertyAccessExpression(node.expression.expression) && node.expression.expression.name.text === "classList") {
        const args = method === "toggle" ? node.arguments.slice(0, 1) : node.arguments;
        for (const arg of args) for (const piece of classExprStrings(arg)) addClassWords(into, piece);
      } else if (SELECTOR_CALLS.has(method) && node.arguments[0]) {
        for (const piece of classExprStrings(node.arguments[0])) addSelectorClasses(into, piece);
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return into;
}

// Named in DESIGN.md on purpose and not a class, custom property or file of apps/web/src/: each says why.
const DESIGN_NAMES_ELSEWHERE: Readonly<Record<string, string>> = {};

describe("DESIGN.md", () => {
  it(`lists the same token values as ${web}/styles.css`, () => {
    const css = read(`${web}/styles.css`);
    const base = tokens(css, ":root");
    const second = { light: tokens(css, "[data-theme=\"light\"]"), compact: tokens(css, "[data-density=\"compact\"]") };
    const literal = (cell: string | undefined): string | null => cell !== undefined && /^`[^`]+`$/.test(cell) ? cell.slice(1, -1).replace(/\s+/g, " ").trim() : null;
    const offenders: string[] = [];
    let compared = 0;
    let header: string[] = [];
    for (const [index, line] of read("DESIGN.md").split("\n").entries()) {
      if (!line.startsWith("|")) { header = []; continue; }
      const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
      if (!header.length) { header = cells; continue; }
      const at = cells.findIndex((cell) => /^`--[\w-]+`$/.test(cell));
      if (at < 0) continue;
      const token = cells[at]!.slice(1, -1);
      const where = `DESIGN.md:${index + 1} ${token}`;
      const value = literal(cells[at + 1]);
      if (value !== null) {
        compared += 1;
        if (base.get(token) !== value) offenders.push(`${where}: DESIGN.md says ${value}, :root has ${base.get(token) ?? "nothing"}`);
      }
      const other = literal(cells[at + 2]);
      if (other === null) continue;
      const column = header[at + 2] ?? "";
      const block = /light/i.test(column) ? second.light : /compact/i.test(column) ? second.compact : null;
      if (block === null) { offenders.push(`${where}: no rule for the column "${column}"; teach this test which ${web}/styles.css block it describes`); continue; }
      compared += 1;
      const actual = block.get(token) ?? base.get(token);
      if (actual !== other) offenders.push(`${where} (${column}): DESIGN.md says ${other}, ${web}/styles.css has ${actual ?? "nothing"}`);
    }
    fail(offenders, `DESIGN.md's token tables and ${web}/styles.css disagree. Change both together: the token's value in ${web}/styles.css (\`:root\`, \`[data-theme="light"]\` or \`[data-density="compact"]\`) and its row in DESIGN.md.`);
    // a reformatted table must not quietly turn this test off
    expect(compared).toBeGreaterThan(150);
  });

  // The client changes under DESIGN.md (#5271 removed the inbox mode and left 49 KB describing it):
  // a name the code no longer has marks a statement that no longer holds.
  it("names only classes, custom properties and files that exist", () => {
    const classes = new Set<string>();
    const properties = new Set<string>();
    for (const file of under([web], "**/*.{css,ts,tsx}").filter((name) => !/\.test\./.test(name))) {
      const text = read(file);
      if (file.endsWith(".css")) {
        for (const name of cssClasses(text)) classes.add(name);
        for (const [word] of text.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(?<![\w-])--[a-zA-Z][\w-]*/g)) properties.add(word);
      } else {
        for (const name of tsClasses(file, text)) classes.add(name);
        const strings = stripComments(text).match(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\x60(?:[^\x60\\]|\\.)*\x60/g) ?? [];
        for (const piece of strings) {
          for (const [word] of piece.matchAll(/(?<![\w-])--[a-zA-Z][\w-]*/g)) properties.add(word);
        }
      }
    }
    const has = (names: ReadonlySet<string>, { name, prefix }: DesignReference): boolean => prefix ? [...names].some((known) => known.startsWith(name)) : names.has(name);
    const exists = (reference: DesignReference): boolean => reference.kind === "path" ? existsSync(join(repo, reference.name)) : has(reference.kind === "class" ? classes : properties, reference);
    const references = designReferences(read("DESIGN.md"));
    const written = (reference: DesignReference): string => reference.kind === "class" ? `.${reference.name}${reference.prefix ? "*" : ""}` : `${reference.name}${reference.prefix ? "*" : ""}`;
    fail(references.filter((reference) => !exists(reference) && !(reference.name in DESIGN_NAMES_ELSEWHERE)).map((reference) => `DESIGN.md:${reference.line} ${written(reference)}`),
      `DESIGN.md names a class, a custom property or a file that ${web}/ no longer has. Fix the statement to what the code does now, or delete it when the thing is gone; never add the name back to the code to satisfy this test. A name that is not this repository's (a flag, an example) goes in DESIGN_NAMES_ELSEWHERE with its reason.`);
    fail(Object.keys(DESIGN_NAMES_ELSEWHERE).filter((name) => !references.some((reference) => reference.name === name && !exists(reference))),
      `DESIGN_NAMES_ELSEWHERE lists only names DESIGN.md still uses and ${web}/ does not have: take the others out.`);
    // a changed span pattern must not quietly turn this test off
    expect(references.length).toBeGreaterThan(300);
    // CSS keywords and ordinary prose words must not pass as classes
    for (const nonClass of ["display", "color", "solid", "transparent", "undefined", "function", "margin"]) {
      expect(classes.has(nonClass)).toBe(false);
    }
  });

  it("collects CSS class selectors and class-bearing TS strings without treating CSS keywords or prose as classes", () => {
    expect([...cssClasses(".drawer-toggle.is-open, :is(.a, .b)[data-x=\"fake.class\"] { display: flex; color: solid transparent; }")].sort())
      .toEqual(["a", "b", "drawer-toggle", "is-open"]);
    expect([...tsClasses("sample.tsx", `
      const note = "display flex color solid transparent";
      const el = <div title="undefined function" className={\`icon-button drawer-toggle\${open ? " is-mark" : ""}\`} />;
      const chip = <span className={\`chip-\${mode === "flex" ? "solid" : "outline"}\`} />;
      node.classList.toggle("is-active", kind === "display");
      node.querySelector(".foo-bar > span.baz");
    `)].sort()).toEqual(["baz", "chip-outline", "chip-solid", "drawer-toggle", "foo-bar", "icon-button", "is-active", "is-mark"]);
  });

  it("tells a class, a custom property and a file from a member access, a flag or a file name", () => {
    const span = (code: string): string => `\x60${code}\x60`;
    const named = (markdown: string): string[] => designReferences(markdown).map(({ kind, name, prefix }) => `${kind} ${name}${prefix ? "*" : ""}`);
    expect(named([".drawer-toggle.is-mark[data-x=\"a.b\"]", ":is(.header-tabs, .browser-tabs)", ".modal*", "window.focus()", ".ZedMono", "logo-dark.png", ".corrupt-<time>", "assets/theme-bootstrap-<hash>.js"].map(span).join(" ")))
      .toEqual(["class drawer-toggle", "class is-mark", "class header-tabs", "class browser-tabs", "class modal*"]);
    expect(named(["--accent", "color-mix(in srgb, var(--accent) 9%, var(--bg))", "--syntax-*", "claude --resume"].map(span).join(" ")))
      .toEqual(["token --accent", "token --accent", "token --bg", "token --syntax-*"]);
    expect(named(["lib/sheets.ts", `${host}/routes/dispatch.ts:223-243`, `bun ${scripts}/check.ts`, `${native}/electron/src/browsers.ts`, `${scripts}/`].map(span).join(" ")))
      .toEqual([`path ${web}/lib/sheets.ts`, `path ${host}/routes/dispatch.ts`, `path ${scripts}/check.ts`]);
    expect(named("lib/sheets.ts outside a span")).toEqual([]);
  });
});

/**
 * The icon files a browser and the service worker cache, their `?v=` query and the CACHE_NAME
 * they last shipped with. Browsers and apps/web/public/sw.js keep an icon by its URL, so changed icon bytes
 * reach an installed app only under a new query and a new cache.
 *
 * When icon files change: pick a new query, use it on every icon URL (index.html,
 * apps/web/public/manifest.webmanifest, apps/web/public/sw.js and the apps/web/src/ files that show an icon: apps/web/src/AppHeader.tsx,
 * apps/web/src/components/AccessGate.tsx, apps/web/src/lib/notifications.ts), give apps/web/public/sw.js a new CACHE_NAME,
 * and add an entry here with the new hash and that CACHE_NAME. Keep the old entries: a query or a
 * cache name is never reused. CACHE_NAME may move on its own (fonts, shell assets) without an entry.
 */
const ICON_VERSIONS: Record<string, { sha256: string; cacheName: string }> = {
  ram1: { sha256: "ed82342db3ec3ed2151ddd2d0d77805233e9251758e29972b4f09aa95602041e", cacheName: "herdr-web-ui-v4-ram" },
  sheep1: { sha256: "cda4de69ca5e795f995a0abfb7a52fb3036785f39448aeba002d9171c8bbb2b7", cacheName: "ovis-v4-sheep" },
  mono1: { sha256: "23f995808728206fe4fee366d94dc2c2c6439884e37d3c543b3923ad4a66e375", cacheName: "ovis-v5-mono" },
  sheep2: { sha256: "0bd55de93a15ce6a434129a61e37db15b82f4a0656645db74c5c9652d822aed1", cacheName: "ovis-v6-sheep" },
};
const CURRENT_ICONS = "sheep2";

const webRoot = posix.dirname(web);

function iconFiles(): string[] {
  const icons = readdirSync(join(repo, webRoot, "public", "icons")).filter((name) => /^[^.].*\.(?:png|ico|svg|webp)$/.test(name));
  return ["public/favicon.ico", "public/favicon.png", "public/apple-touch-icon.png", ...icons.map((name) => `public/icons/${name}`)].sort();
}

function iconHash(): string {
  const hasher = new Bun.CryptoHasher("sha256");
  for (const file of iconFiles()) hasher.update(`${file}\0`).update(readFileSync(join(repo, webRoot, file))).update("\0");
  return hasher.digest("hex");
}

describe("icon cache", () => {
  const worker = `${webRoot}/public/sw.js`;
  const page = `${webRoot}/index.html`;
  const sw = read(worker);
  const cacheName = /const CACHE_NAME = "([^"]+)"/.exec(sw)?.[1];
  const sources = [page, `${webRoot}/public/manifest.webmanifest`, worker, ...under([web], "**/*.{ts,tsx}").filter((file) => !file.endsWith(".test.ts"))];
  const iconPaths = new Set(iconFiles().map((file) => file.slice("public".length)));
  const queries = sources.flatMap((file) =>
    [...read(file).matchAll(/["'](\/[\w./-]+\.(?:png|ico|svg|webp))(?:\?v=([^"'&]*))?["']/g)]
      .filter(([, url, query]) => iconPaths.has(url!) && !(file === worker && query === undefined))
      .map(([, url, query]) => ({ file, url: url!, query: query ?? "" })));

  it("gives every icon URL the same ?v= query, the current one", () => {
    expect(queries.filter((entry) => entry.file === page).length).toBeGreaterThanOrEqual(3);
    expect(queries.some((entry) => entry.file.startsWith(`${web}/`))).toBe(true);
    fail(queries.filter((entry) => entry.query !== CURRENT_ICONS).map((entry) => `${entry.file}: ${entry.url}${entry.query ? `?v=${entry.query}` : " (no ?v=)"}`),
      `Every icon URL carries ?v=${CURRENT_ICONS} (CURRENT_ICONS in ${web}/conventions.test.ts): index.html, apps/web/public/manifest.webmanifest, apps/web/public/sw.js and the ${web}/ files that show an icon (${web}/AppHeader.tsx, ${web}/components/AccessGate.tsx, ${web}/lib/notifications.ts and any new one). Bump them all together.`);
  });

  it("moves the query and CACHE_NAME when the icon files change", () => {
    const current = ICON_VERSIONS[CURRENT_ICONS];
    if (!current) throw new Error(`CURRENT_ICONS (${CURRENT_ICONS}) has no entry in ICON_VERSIONS in ${web}/conventions.test.ts.`);
    const hash = iconHash();
    if (hash !== current.sha256) {
      throw new Error(`The icon files (${iconFiles().join(", ")}) changed, but ?v=${CURRENT_ICONS} still names the old ones. Pick a new query, set it on every icon URL (index.html, apps/web/public/manifest.webmanifest, apps/web/public/sw.js, ${web}/AppHeader.tsx, ${web}/components/AccessGate.tsx, ${web}/lib/notifications.ts), give apps/web/public/sw.js a new CACHE_NAME, then add { sha256: "${hash}", cacheName: <the new CACHE_NAME> } under the new query to ICON_VERSIONS in ${web}/conventions.test.ts and point CURRENT_ICONS at it. Keep the old entries.`);
    }
    // CACHE_NAME may move without the icons (fonts, shell assets); it must only never fall back to
    // the cache of an older icon set, and each icon set names its own cache.
    const older = Object.entries(ICON_VERSIONS).filter(([query]) => query !== CURRENT_ICONS);
    fail([
      ...older.filter(([, entry]) => entry.cacheName === cacheName).map(([query]) => `apps/web/public/sw.js's CACHE_NAME "${cacheName}" is the cache of the icons under ?v=${query}`),
      ...older.filter(([, entry]) => entry.cacheName === current.cacheName).map(([query]) => `ICON_VERSIONS.${CURRENT_ICONS}.cacheName "${current.cacheName}" is also ICON_VERSIONS.${query}'s`),
    ], `New icons need a new CACHE_NAME in apps/web/public/sw.js, recorded as cacheName of ICON_VERSIONS.${CURRENT_ICONS} in ${web}/conventions.test.ts: an installed app keeps serving the old icons out of the old cache.`);
  });
});

describe("regular expressions", () => {
  // Safari before 16.4 cannot parse a lookbehind, and one in any module stops the whole app from
  // loading there (#2534); the build does not rewrite regular expressions.
  it("use no lookbehind in the client's code", () => {
    const offenders = [...under([web], "**/*.{ts,tsx}"), ...under([shared], "**/*.ts")].filter((name) => !/\.test\./.test(name)).flatMap((file) => {
      // read as written: comment stripping takes a `/*` in a regex class for a comment and hides what follows
      const source = read(file);
      return [...source.matchAll(/\(\?<[=!]/g)].map((match) => `${file}:${lineOf(source, match.index)}`);
    });
    fail(offenders, `No lookbehind ((?<= or (?<!) in the client: match the character before with the pattern, or check it in code (${shared}/lookbehind.ts).`);
  });
});

describe("opening outside the app", () => {
  // apps/web/src/lib/externalLink.ts is the one way out: the place that will decide which browser a link opens in
  const OWNER = `${web}/lib/externalLink.ts`;
  const RAW = /["'\x60]_blank["'\x60]|\bwindow\s*\.\s*open\s*(?:\?\.\s*)?\(/gi;

  it(`goes through ${web}/lib/externalLink.ts, never a raw new tab or window.open`, () => {
    const offenders = under([web], "**/*.{ts,tsx}").filter((name) => name !== OWNER && !/\.test\./.test(name)).flatMap((file) => {
      const code = stripComments(read(file));
      return [...code.matchAll(RAW)].map((match) => `${file}:${lineOf(code, match.index)}: ${match[0]}`);
    });
    fail(offenders, `A link that opens outside the app is an <ExternalLink kind=...> and an address opened from code goes to openExternal(url, kind), or reserveTab() for a sign-in, all from ${OWNER}: no target="_blank" or window.open( anywhere else.`);
  });

  it("tells a raw new tab from a comment that names one", () => {
    const found = (code: string): number => [...stripComments(code).matchAll(RAW)].length;
    expect(found('<a href={url} target="_blank" rel="noreferrer">')).toBe(1);
    expect(found('// opens a tab (`target="_blank"`) with window.open(')).toBe(0);
  });
});

describe("the browser's offline flag", () => {
  // a Galaxy Z Flip6's WebView said navigator.onLine === false on working Wi-Fi (#4810): the flag only starts a real ask
  const READERS = [`${web}/lib/useOffline.ts`, `${web}/lib/ws.ts`];

  it(`is read only by ${web}/lib/useOffline.ts, which asks the network, and ${web}/lib/ws.ts, whose pong does`, () => {
    const offenders = under([web], "**/*.{ts,tsx}").filter((name) => !READERS.includes(name) && !/\.test\./.test(name)).flatMap((file) => {
      const code = stripComments(read(file));
      return [...code.matchAll(/\bnavigator\s*\??\.\s*onLine\b/g)].map((match) => `${file}:${lineOf(code, match.index)}`);
    });
    fail(offenders, `Read navigator.onLine through ${web}/lib/useOffline.ts (useOffline, confirmOffline): a WebView can say offline on a working network, and only an answer to a real ask says so.`);
  });
});

describe("popstate listeners", () => {
  // lib/useAddressBar.ts reads the entry every Back and Forward lands on, and holds the address back
  // until it has. The order of the listeners does not matter to that; a listener that stops the
  // event does, since the read then never comes.
  it("never stop the event for the listeners after them", () => {
    const offenders = under([web], "**/*.{ts,tsx}").filter((name) => !/\.test\./.test(name)).filter((file) => {
      const source = read(file);
      return /["'\x60]popstate["'\x60]/.test(source) && source.includes("stopImmediatePropagation");
    });
    fail(offenders, "A file that listens for popstate does not call stopImmediatePropagation: every popstate listener after it, lib/useAddressBar.ts's among them, must hear each Back and Forward. A listener for another event that needs the call goes in a file of its own.");
  });
});

describe("polls that pause while the page is hidden", () => {
  // A poll that skips its reads while the page is hidden shows what it read before it was hidden
  // until its next turn after the page shows again, which can be after a join or a code timed out.
  it("read again at once when the page shows", () => {
    const offenders = under([web], "**/*.{ts,tsx}").filter((name) => !/\.test\./.test(name)).filter((file) => {
      const code = stripComments(read(file));
      return /\bsetInterval\(/.test(code) && /\bdocument\.hidden\b|\bvisibilityState\b/.test(code) && !/\baddEventListener\(\s*["'\x60]visibilitychange["'\x60]|\busePageVisible\(/.test(code);
    });
    fail(offenders, `A file that polls with setInterval and skips its reads while the page is hidden also reads at once when the page shows again: listen for visibilitychange beside the poll, or depend on usePageVisible() (${web}/lib/visibility.ts). A read from this PC also listens to its local socket's onBeforeReplay, as useOwnJoins does.`);
  });
});

const SURFACE = /(?<![[\w-])aria-modal=|<dialog\b|(?<![[\w-])role="(?:dialog|alertdialog|menu|listbox)"|(?<!\w)<(?:AlertDialog|Dialog|Menu)\.Popup(?![.\w-])|<UiDialog\b/;
const TAKES_PART = /\b(?:usePhoneSheetBack|useSheetHistory|recordSettings)\(/;

/** Opening `<UiDialog ...>` JSX tags in `code`, tracking `{...}` braces and quotes so `=>` inside props does not end the tag. */
function uiDialogTags(code: string): string[] {
  const tags: string[] = [];
  for (const match of code.matchAll(/<UiDialog\b/g)) {
    let depth = 0;
    let quote = "";
    let end = match.index + match[0].length;
    for (; end < code.length; end += 1) {
      const char = code[end]!;
      if (quote !== "") {
        if (char === "\\") { end += 1; continue; }
        if (char === quote) quote = "";
        continue;
      }
      if (char === "\"" || char === "'" || char === "`") quote = char;
      else if (char === "{") depth += 1;
      else if (char === "}") depth = Math.max(0, depth - 1);
      else if (char === ">" && depth === 0) { end += 1; break; }
    }
    tags.push(code.slice(match.index, end));
  }
  return tags;
}

function takesPartInBack(code: string): boolean {
  if (TAKES_PART.test(code)) return true;
  const dialogs = uiDialogTags(code);
  return dialogs.length > 0 && dialogs.every((tag) => !/\bmanageBack\s*=\s*\{\s*false\s*\}/.test(tag));
}

function declarations(source: string): Array<{ name: string; code: string }> {
  const code = stripComments(source);
  const starts = [...code.matchAll(/^(?:export )?(?:default )?(?:async )?function\s+(\w+)|^(?:export )?const\s+(\w+)\b[^=\n]*=\s*(?:memo\(|forwardRef\b|\(|function\b|async\b)/gm)];
  return [
    { name: "(module)", code: code.slice(0, starts[0]?.index ?? code.length) },
    ...starts.map((match, index) => ({ name: match[1] ?? match[2]!, code: code.slice(match.index, starts[index + 1]?.index ?? code.length) })),
  ];
}

describe("surfaces over the app", () => {
  // A phone's Back closes what is open only when that surface holds a history entry
  // (lib/sheetHistory.ts): a dialog, a menu or a drawer that holds none is passed over, and Back
  // leaves the app, or goes to the pane before, with it still on the screen.
  const OWN_ENTRY: Readonly<Record<string, string>> = {
    [`${web}/components/RepoDiffViewer.tsx#RepoDiffViewer`]: `${web}/lib/useRepoDiffViewer.ts`,
    [`${web}/components/SettingsDialog.tsx#SettingsSurface`]: `${web}/lib/settingsHistory.ts`,
    [`${web}/components/WebPanel.tsx#WebPanel`]: `${web}/lib/useWebPanel.ts`,
  };
  const LEFT_ALONE: Readonly<Record<string, string>> = {
    [`${web}/components/ComposerMenu.tsx#ComposerMenus`]: "the / and @ lists follow what is typed and come and go with every key; the keyboard takes the first Back",
  };
  const surfaces = under([web], "**/*.tsx").filter((name) => !/\.test\./.test(name))
    .flatMap((file) => declarations(read(file)).filter(({ code }) => SURFACE.test(code)).map(({ name, code }) => ({ id: `${file}#${name}`, takesPart: takesPartInBack(code) })));

  it("take part in Back", () => {
    const kinds = [`${web}/App.tsx#App`, `${web}/components/ConfirmDialog.tsx#ConfirmDialog`, `${web}/components/MachineDialog.tsx#MachineDialog`, `${web}/components/RowMenu.tsx#RowMenu`, `${web}/components/AgentPicker.tsx#AgentPicker`];
    expect(kinds.filter((id) => !surfaces.some((surface) => surface.id === id))).toEqual([]);
    const offenders = surfaces.filter(({ id, takesPart }) => !takesPart && !(id in OWN_ENTRY) && !(id in LEFT_ALONE)).map(({ id }) => id);
    fail(offenders, `A component that draws a surface over the app (aria-modal, <dialog>, or role dialog, alertdialog, menu or listbox) calls usePhoneSheetBack(onClose, open) from ${web}/lib/sheetHistory.ts: on a phone, Back then closes it, where it would leave the app with it still open (an onClose that returns false keeps a busy one). A surface whose history entry a hook of its own pushes goes in OWN_ENTRY with that module, and one Back must leave alone in LEFT_ALONE with the reason.`);
  });

  it("lists no exception that is none any more", () => {
    const open = new Map(surfaces.map(({ id, takesPart }) => [id, takesPart]));
    const stale = [...Object.keys(OWN_ENTRY), ...Object.keys(LEFT_ALONE)].filter((id) => open.get(id) !== false);
    fail(stale, "OWN_ENTRY and LEFT_ALONE name only components that draw a surface and do not call usePhoneSheetBack: take the others out.");
    const idle = Object.entries(OWN_ENTRY).filter(([, module]) => !/\bhistory\.pushState\(|\bwriteState\("pushState"/.test(read(module))).map(([id, module]) => `${id}: ${module}`);
    fail(idle, "The module OWN_ENTRY names for a surface pushes that surface's history entry (window.history.pushState).");
  });

  it("tells a surface from a selector that names one", () => {
    const found = (code: string): boolean => SURFACE.test(stripComments(code));
    expect(found("<div role=\"dialog\" aria-modal=\"true\">")).toBe(true);
    expect(found("<UiDialog open onClose={onClose}>")).toBe(true);
    expect(found("<Dialog.Popup className=\"modal\">")).toBe(true);
    expect(found("Omit<Dialog.Popup.Props, \"className\">")).toBe(false);
    expect(found("node.closest('[role=\"dialog\"], [aria-modal=\"true\"]')")).toBe(false);
    expect(takesPartInBack("<UiDialog open onClose={onClose} finalFocus={() => !done.current}>ok</UiDialog>")).toBe(true);
    expect(takesPartInBack("<UiDialog open onClose={onClose} finalFocus={() => !done.current} manageBack={false}>ok</UiDialog>")).toBe(false);
    expect(takesPartInBack("usePhoneSheetBack(onClose); return <UiDialog open onClose={onClose} manageBack={false}>ok</UiDialog>;")).toBe(true);
    expect(declarations("const menu = <div role=\"menu\" />;\nexport function A() { return menu; }\nfunction b() {}\nexport const C = forwardRef(function C() { return null; });").map(({ name, code }) => [name, SURFACE.test(code)])).toEqual([["(module)", true], ["A", false], ["b", false], ["C", false]]);
  });
});

/** A modal drawn by hand: Base UI's dialog used directly, `aria-modal` written on an element, a `<dialog>`, or the hook that traps Tab for one. */
const HAND_MADE_MODAL = /["'\x60]@base-ui\/react\/dialog["'\x60]|(?<![[\w-])aria-modal=(?!"false")|<dialog\b|\buse(?:Focus|Tab)Trap(?:<[^>(]*>)?\(/;

describe("modals", () => {
  // UiDialog holds what a modal owes: Tab, Escape and an input method's Escape, the backdrop, the focus on the way in and
  // out, phone Back and the sheet's swipe. A copy of any of it drifts: the setup guide's Tab could not come back from a
  // device waiting for approval, which UiDialog's could.
  const DIALOG = `${web}/components/ui/Dialog.tsx`;
  const TRAP = `${web}/lib/useFocusTrap.ts`;
  const NOT_A_DIALOG: Readonly<Record<string, string>> = {
    [`${web}/App.tsx`]: "the phone's drawer is the sidebar itself, docked on a wide window",
    [`${web}/lib/headerSessions.ts`]: "the drawer's keyboard: the header's own buttons are its first stops",
    [`${web}/components/WebPanel.tsx`]: "its Escape is the page's own where an agent drives it, and it steps aside for Settings with its page kept",
    [`${web}/components/SetupGuide.tsx`]: "steps aside while a dialog it opened is up, and stays mounted",
    [`${web}/components/RowMenu.tsx`]: "a menu on a wide window, a sheet on a phone",
    [`${web}/components/ModelPicker.tsx`]: "a popover on a wide window, a sheet on a phone",
    [`${web}/components/TerminalSelectOverlay.tsx`]: "covers one pane, not the page",
    [`${web}/components/MachineDialog.tsx`]: "UiDialog drawn as a <dialog> element",
  };
  const handMade = under([web], "**/*.{ts,tsx}").filter((name) => name !== DIALOG && name !== TRAP && !/\.test\./.test(name) && HAND_MADE_MODAL.test(stripComments(read(name))));

  it("are drawn by UiDialog", () => {
    fail(handMade.filter((file) => !(file in NOT_A_DIALOG)), `Draw a modal with UiDialog (${DIALOG}): it keeps Tab in, takes Escape, gives the focus back, and closes on the backdrop, phone Back and a sheet's swipe. A prop there is better than a second dialog; NOT_A_DIALOG names, with its reason, a surface that cannot be one.`);
  });

  it("lists no exception that is none any more", () => {
    fail(Object.keys(NOT_A_DIALOG).filter((file) => !handMade.includes(file)), "NOT_A_DIALOG names only files that draw a modal by hand: take the others out.");
  });

  it("tells a modal drawn by hand from a selector or a type that names one", () => {
    const found = (code: string): boolean => HAND_MADE_MODAL.test(stripComments(code));
    for (const code of ["import { Dialog } from \"@base-ui/react/dialog\";", "<div role=\"dialog\" aria-modal=\"true\">", "<aside aria-modal={open ? true : undefined}>", "<dialog open>", "const ref = useFocusTrap<HTMLDivElement>(open);", "useTabTrap(ref, open);"]) expect([code, found(code)]).toEqual([code, true]);
    for (const code of ["node.closest('[aria-modal=\"true\"]')", "<div aria-modal=\"false\">", "document.querySelector(\"dialog[open]\")", "import { nativeModalOver } from \"../lib/useFocusTrap.ts\";", "<UiDialog open onClose={onClose}>", "// a useFocusTrap(open) of its own"]) expect([code, found(code)]).toEqual([code, false]);
  });
});

describe("Base UI parts", () => {
  // components/ui/ gives a part the app's look, layer and phone Back, and Base UI its keyboard and focus. A part drawn
  // around the wrapper grew a focus return of its own (the file viewer's More), which then lost the focus.
  // Dialogs are judged by "modals" above. The package's root exports every part at once, so it counts as one.
  const ROOT = "every part (the package's root)";
  const UI = `${web}/components/ui/`;
  const DIRECT: Readonly<Record<string, string>> = {
    [`${web}/components/FileViewer.tsx: menu`]: "More is mounted inside the viewer and starts on its first item",
    [`${web}/components/RowMenu.tsx: menu`]: "the menu every row shares, a sheet on a phone",
    [`${web}/components/FirstStartHints.tsx: popover`]: "a hint draws the popover's arrow",
    [`${web}/components/NewSessionDialog.tsx: tabs`]: "tabs drawn as a segmented control",
  };
  const parts = (code: string): string[] => [...stripComments(code).matchAll(/["'\x60]@base-ui\/react(?:\/([\w-]+))?["'\x60]/g)].map((match) => match[1] ?? ROOT);
  const files = under([web], "**/*.{ts,tsx}").filter((name) => !/\.test\./.test(name));
  const wrapped = new Set(files.filter((name) => name.startsWith(UI)).flatMap((name) => parts(read(name))).filter((part) => part !== "dialog"));
  const direct = files.filter((name) => !name.startsWith(UI)).flatMap((name) => parts(read(name)).filter((part) => part === ROOT || wrapped.has(part)).map((part) => `${name}: ${part}`));

  it("are used through components/ui/ where it wraps them", () => {
    expect([...wrapped].sort()).toEqual(expect.arrayContaining(["menu", "popover", "tabs"]));
    fail(direct.filter((use) => !(use in DIRECT)), `Use the part from ${UI} (UiMenu, UiPopover, UiTabs …), and give it a prop where it lacks one. DIRECT names, with its reason, a file that needs Base UI's own.`);
  });

  it("reads a part's own path and the package's root", () => {
    expect(parts("import { Menu } from \"@base-ui/react/menu\";\nimport { Tabs } from '@base-ui/react';\n// \"@base-ui/react/popover\"")).toEqual(["menu", ROOT]);
  });

  it("lists no exception that is none any more", () => {
    fail(Object.keys(DIRECT).filter((use) => !direct.includes(use)), "DIRECT names only files that import a part components/ui/ wraps: take the others out.");
  });
});

describe("terminal mount", () => {
  // Only terminal-history panes opt into local history, after the server advertises it.
  it("mounts the Ghostty terminal with local history off by default", () => {
    const options: string[] = [];
    for (const file of under([web], "**/*.{ts,tsx}").filter((name) => !/\.test\./.test(name))) {
      const source = read(file);
      for (const match of source.matchAll(/new GhosttyTerminal\(\{|const termOptions = \{/g)) {
        let depth = 1;
        let end = match.index + match[0].length;
        for (; depth > 0 && end < source.length; end++) depth += source[end] === "{" ? 1 : source[end] === "}" ? -1 : 0;
        options.push(`${file}: ${source.slice(match.index, end)}`);
      }
    }
    expect(options.length).toBeGreaterThan(0);
    fail(options.filter((entry) => !/\bscrollback:\s*0\b/.test(entry)).map((entry) => entry.split("\n")[0]!),
      "Ghostty panes start with scrollback: 0; herdr owns scrollback unless the backend advertises terminal-history.");
  });

  it("mounts the terminal before the attach reset effect runs", () => {
    const source = read(`${web}/components/PaneTerminal.tsx`);
    const mount = source.indexOf("useTerminalMount(");
    const reset = source.indexOf("usePaneAttach(");
    expect(mount).toBeGreaterThan(-1);
    expect(reset).toBeGreaterThan(-1);
    expect(mount).toBeLessThan(reset);
  });
});

describe("herdr focus", () => {
  const USERS: Record<string, string> = {
    [`${web}/lib/api.ts`]: "focusPane, the request itself",
    [`${web}/lib/machineContext.tsx`]: "hands focusPane to a machine's context",
  };

  it("asks herdr to move its focus from no selection", () => {
    const uses: string[] = [];
    const users = new Set<string>();
    for (const file of under([web], "**/*.{ts,tsx}").filter((name) => !/\.test\./.test(name))) {
      const code = stripComments(read(file));
      for (const match of code.matchAll(/\bfocusPane\b|\/api\/pane\/focus/g)) {
        users.add(file);
        if (!(file in USERS)) uses.push(`${file}:${lineOf(code, match.index)}: ${code.split("\n")[lineOf(code, match.index) - 1]!.trim().slice(0, 160)}`);
      }
    }
    fail(uses,
      `Selecting a pane or tab in the browser never moves herdr's own focus: nothing in the client calls focusPane for a selection. A new caller is an explicit action that needs herdr to show the pane: list its file in USERS in ${web}/conventions.test.ts with that action.`);
    fail(Object.keys(USERS).filter((file) => !users.has(file)),
      `These files no longer name focusPane: remove them from USERS in ${web}/conventions.test.ts.`);
  });
});

describe("design system drift ratchets", () => {
  const prodTsx = under([web], "**/*.tsx").filter((name) => !/\.test\.|\.fixture\./.test(name));
  const prodCss = under([web], "**/*.css").filter((name) => name !== `${web}/styles.css` && name !== `${web}/tailwind.css`);
  const RAW_PALETTE = /\b(?:bg|text|border)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone|black|white)(?:-[0-9]{2,3})?(?:\/[0-9]+)?\b/g;

  it("uses scaled type tokens and radius tokens in production TSX (no raw text-[Npx], rounded-[Npx], or rounded-full)", () => {
    const offenders: string[] = [];
    for (const file of prodTsx) {
      const code = stripComments(read(file));
      for (const match of code.matchAll(/\btext-\[[0-9.]+px\]|\brounded-\[[0-9.]+px\]|\brounded-full\b/g)) {
        offenders.push(`${file}:${lineOf(code, match.index)}: ${match[0]}`);
      }
    }
    fail(offenders, "Use DESIGN.md scale tokens (text-meta, text-xs, text-2xs, rounded-pill, rounded-xs..2xl) so interface font scaling and radii stay consistent across every theme.");
  });

  it("uses Ovis theme tokens instead of raw Tailwind palette colors in production TSX", () => {
    const offenders: string[] = [];
    for (const file of prodTsx) {
      const code = stripComments(read(file));
      for (const match of code.matchAll(RAW_PALETTE)) {
        offenders.push(`${file}:${lineOf(code, match.index)}: ${match[0]}`);
      }
    }
    fail(offenders, "Use semantic Ovis theme tokens (var(--status-*), var(--notice-tint), var(--syntax-meta), var(--bg-*), etc.) so every built-in and imported palette keeps WCAG contrast.");
  });

  it("avoids unstepped animate-spin utilities and legacy shadow-pop double rings", () => {
    const spinOffenders: string[] = [];
    const shadowOffenders: string[] = [];
    for (const file of prodTsx) {
      const code = stripComments(read(file));
      for (const match of code.matchAll(/\banimate-spin\b/g)) {
        spinOffenders.push(`${file}:${lineOf(code, match.index)}`);
      }
      for (const match of code.matchAll(/\bshadow-pop\b/g)) {
        shadowOffenders.push(`${file}:${lineOf(code, match.index)}`);
      }
    }
    for (const file of prodCss) {
      const css = stripComments(read(file));
      for (const match of css.matchAll(/var\(--shadow-pop\)/g)) {
        shadowOffenders.push(`${file}:${lineOf(css, match.index)}`);
      }
    }
    fail(spinOffenders, "Wrap spinning icons in an HTML box using stepped --dur-spin and motion-reduce:animate-none (DESIGN.md §6), never raw animate-spin on an SVG element.");
    fail(shadowOffenders, "Use --shadow-menu or --shadow-dialog paired with a single --border-hairline-active border instead of --shadow-pop (which bakes in an extra 1px border ring).");
  });
});
