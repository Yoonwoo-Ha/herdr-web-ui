import { KINDS } from "./kind-names.ts";
import { marksOf, type Sign, tint, type Tint } from "./marks-of.ts";

/** The signs of the kinds of files: Pierre's, the set T3 Code has, and three of Lucide's (THIRD_PARTY_NOTICES.md). */
const SIGNS = marksOf(import.meta.glob<string>("./kinds/*.svg", { query: "?raw", import: "default", eager: true }));

/** The set's own colours, darker on a light ground where they would hardly be seen (themes.test.ts). */
const BLUE = tint("#187cc5", "#69b1ff"), CYAN = tint("#1782a1", "#68cdf2"), TEAL = tint("#12848c", "#64d1db"), GREEN = tint("#168a3a", "#5ecc71"), YELLOW = tint("#92740b", "#ffd452"), ORANGE = tint("#b36322", "#ffa359"),
  RED = tint("#d52c36", "#ff6762"), PINK = tint("#d32a61", "#ff678d"), VIOLET = tint("#a631be", "#d568ea"), PURPLE = tint("#693acf", "#9d6afb"), GREY = tint("#77777d", "#adadb1");

const TINTS: Record<keyof typeof KINDS, Tint> = {
  markdown: GREEN, typescript: BLUE, react: CYAN, javascript: YELLOW, json: ORANGE, python: BLUE, go: CYAN, rust: ORANGE, bash: GREEN, css: PURPLE, sass: PINK, html: ORANGE, yml: RED, svg: ORANGE, image: PINK, video: VIOLET, pdf: RED, table: TEAL, database: VIOLET, zip: ORANGE,
  font: GREY, diff: GREEN, docker: BLUE, git: ORANGE, npm: RED, c: BLUE, cpp: BLUE, csharp: VIOLET, ruby: RED, swift: ORANGE, kotlin: PINK, elixir: VIOLET, zig: ORANGE, vue: GREEN, svelte: RED, graphql: PINK, terraform: PURPLE, wasm: PURPLE, text: GREY,
};
const made = (sign: string, tint: Tint): Sign => ({ svg: SIGNS.get(sign)!, tint });
const BY_NAME = new Map(Object.entries(KINDS).flatMap(([sign, names]) => names.split(/[ |]/).map((name) => [name, made(sign, TINTS[sign as keyof typeof KINDS])] as const)));
export const FOLDER = made("folder", BLUE), PLAIN = made("default", GREY);

/** The sign of a file, or of a language, by its name; null for one that is of no kind it knows. */
export function signOf(name: string): Sign | null {
  const last = name.toLowerCase().replace(/(?::\d+)+(?:-\d+)?$|#l[\d-l]+$/, "").split(/[\\/]/).at(-1)!, ends = last.split(".");
  return BY_NAME.get(last) ?? BY_NAME.get(ends.at(-1)!) ?? null;
}
/** The sign of a language of code; null where others have the same one, as C++ has that of C: its word says more. */
export function languageSign(name: string): Sign | null {
  const sign = signOf(name);
  return sign && (/^(?:te?xt|plaintext|log)$/.test(name) || ![SIGNS.get("c"), SIGNS.get("text")].includes(sign.svg)) ? sign : null;
}
