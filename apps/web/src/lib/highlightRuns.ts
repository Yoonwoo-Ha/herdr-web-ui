import type { createHighlighter, HighlightTokenClass } from "@tanstack/highlight/core";

export type SyntaxRole =
  | "keyword"
  | "string"
  | "number"
  | "comment"
  | "function"
  | "type"
  | "variable"
  | "meta"
  | "inserted"
  | "deleted";

/**
 * A tokenized text as runs over its source: run `i` is `lengths[i]` characters in the role
 * `ROLES[roles[i]]` (0 is plain). Typed arrays, so a worker hands them over without copying.
 */
export interface Runs {
  lengths: Uint32Array;
  roles: Uint8Array;
}

const CLASS_ROLES: Partial<Record<HighlightTokenClass, SyntaxRole>> = {
  keyword: "keyword", literal: "keyword",
  string: "string", "code-inline": "string",
  number: "number",
  comment: "comment",
  function: "function", command: "function", heading: "function",
  type: "type", tag: "type", selector: "type",
  variable: "variable", property: "variable", attr: "variable", link: "variable",
  meta: "meta",
  inserted: "inserted",
  deleted: "deleted",
};

export const ROLES: readonly (SyntaxRole | null)[] = [null, "keyword", "string", "number", "comment", "function", "type", "variable", "meta", "inserted", "deleted"];
const ROLE_INDEX = new Map(ROLES.map((role, index) => [role, index]));

export function tokenizeRuns(highlighter: ReturnType<typeof createHighlighter>, source: string, language: string): Runs {
  const lengths: number[] = [];
  const roles: number[] = [];
  for (const token of highlighter.tokenize(source, { lang: language }).tokens) {
    if (token.value === "") continue;
    const role = ROLE_INDEX.get((token.className && CLASS_ROLES[token.className]) ?? null) ?? 0;
    const last = roles.length - 1;
    if (last >= 0 && roles[last] === role) lengths[last] = lengths[last]! + token.value.length;
    else { lengths.push(token.value.length); roles.push(role); }
  }
  return { lengths: Uint32Array.from(lengths), roles: Uint8Array.from(roles) };
}
