/**
 * The style of the client in two parts: what the first picture needs, and the rest, which comes with the first part that is loaded later
 * (rest-style.ts). Rules of one weight count by their order, so the rest says where each of its pieces stood, and whoever has both has the
 * very sheet again.
 */

/** The statements of `css` one after the other, each with all that stands in its braces. */
function statements(css: string): string[] {
  const all: string[] = [];
  let from = 0, depth = 0, quote = "";
  for (let i = 0; i < css.length; i += 1) {
    const sign = css[i]!;
    if (sign === "\\") i += 1;
    else if (quote) { if (sign === quote) quote = ""; }
    else if (sign === '"' || sign === "'") quote = sign;
    else if (css.startsWith("/*", i)) i = css.indexOf("*/", i + 2) + 1;
    else if (sign === "{") depth += 1;
    else if ((sign === "}" && --depth === 0) || (sign === ";" && depth === 0)) { all.push(css.slice(from, i + 1)); from = i + 1; }
  }
  if (depth !== 0 || quote || css.slice(from).trim()) throw new Error("a style that does not end");
  return all;
}

const plain = (name: string): string => name.replace(/\\([0-9a-f]{1,6}) ?|\\(.)/gi, (_, code: string | undefined, sign: string) => code ? String.fromCodePoint(parseInt(code, 16)) : sign);
/** The classes that something has to have for a selector; what stands in parentheses may be one of several, and in brackets is none. */
function classesOf(selector: string): string[] {
  let outer = "", depth = 0;
  for (const part of selector.match(/\\[0-9a-f]{1,6} ?|\\.|[^\\]/gis) ?? []) {
    if (part === ")" || part === "]") depth -= 1;
    if (depth === 0) outer += part;
    if (part === "(" || part === "[") depth += 1;
  }
  return [...outer.matchAll(/\.((?:\\[0-9a-f]{1,6} ?|\\.|[\w-]|[^\0-\x7f])+)/gi)].map(([, name]) => plain(name!));
}
/** At its commas, but for those in parentheses and in names. */
const selectorsOf = (head: string): string[] => head.match(/(?:\\.|\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)|[^\\,])+/gs) ?? [];

/** What is told once, and what has others within it. */
const ONCE = /^\s*@(?:font-face|keyframes|-webkit-keyframes|property)\b/, BLOCK = /^\s*@(?:media|supports|container|layer)\b[^{]*\{/;
/** Few ask for these colours, and what is drawn already has them a moment later, with the rest. */
const SELDOM = /^\s*@media\s*\((?:prefers-contrast:\s*more|forced-colors:\s*active)\)\s*\{/;

/** `code`: all that draws before the rest is here, and `page` what is drawn before that. A class that neither names is in no picture of them. */
export function styleParts(css: string, code: string, page = ""): { first: string; rest: string } {
  const text = [code, ...Array.from(page.matchAll(/\bclass="([^"]*)"/g), ([, names]) => names)].join("\n").replace(/\\(["'`])/g, "$1"), words = new Set(text.split(/[\s"'`${}\\]+/)), known = new Map<string, boolean>();
  // what a name begins with that is put together
  const begun = [...words].filter((word) => /[a-z]-$/i.test(word));
  // one with a sign at which the text is cut is looked for in all of it
  const has = (name: string): boolean => { const had = known.get(name) ?? (/[\s"'`${}\\]/.test(name) ? text.includes(name) : words.has(name) || begun.some((word) => name.startsWith(word))); known.set(name, had); return had; };
  /** Of a rule that has others within it nobody looks which: it stays. */
  const isFirst = (one: string): boolean => {
    const at = one.indexOf("{"), head = one.slice(0, at);
    return at < 0 || head.trimStart().startsWith("@") || one.includes("{", at + 1) || selectorsOf(head).some((selector) => classesOf(selector).every(has));
  };
  // a letter's file or a movement that is told twice would begin anew: these stand in the first part alone
  let once = "", first = "";
  const later: [at: number, piece: string][] = [];
  const add = (piece: string, stays: boolean): void => {
    if (stays) { first += piece; return; }
    const last = later.at(-1);
    if (last?.[0] === first.length) last[1] += piece; else later.push([first.length, piece]);
  };
  const sort = (text: string, within = (one: string): string => one): void => {
    for (const one of statements(text)) {
      const at = one.indexOf("{"), head = one.slice(0, at);
      if (ONCE.test(one)) once += within(one);
      else if (BLOCK.test(one)) {
        const inner = one.slice(at + 1, -1), wrapped = (piece: string): string => within(`${head}{${piece}}`);
        if (!isWanted(one)) { add(one, false); continue; }
        add(`${head}{`, true); sort(inner, wrapped); add("}", true);
      } else add(one, isFirst(one));
    }
  };
  /** Whether something in it is of the first part, as what is told once always is. */
  const isWanted = (one: string, seldom = false): boolean => BLOCK.test(one) ? statements(one.slice(one.indexOf("{") + 1, -1)).some((inner) => isWanted(inner, seldom || SELDOM.test(one))) : ONCE.test(one) || (!seldom && isFirst(one));
  sort(css);
  return { first: once + first, rest: `/*${JSON.stringify([once.length, ...later.flatMap(([at, piece]) => [at, piece.length])])}*/${later.map(([, piece]) => piece).join("")}` };
}

/** All of it but what is told once, from both parts. */
export function joinedStyle(first: string, rest: string): string {
  const end = rest.indexOf("*/"), [once, ...places] = JSON.parse(rest.slice(2, end)) as [number, ...number[]], own = first.slice(once);
  let all = "", from = 0, at = end + 2;
  for (let i = 0; i < places.length; i += 2) {
    all += own.slice(from, places[i]) + rest.slice(at, at + places[i + 1]!);
    from = places[i]!;
    at += places[i + 1]!;
  }
  return all + own.slice(from);
}
