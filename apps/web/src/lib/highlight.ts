import { createHighlighter } from "@tanstack/highlight/core";
import { apache } from "@tanstack/highlight/languages/apache";
import { cmake } from "@tanstack/highlight/languages/cmake";
import { cpp } from "@tanstack/highlight/languages/cpp";
import { css } from "@tanstack/highlight/languages/css";
import { diff } from "@tanstack/highlight/languages/diff";
import { dockerfile } from "@tanstack/highlight/languages/dockerfile";
import { ejs } from "@tanstack/highlight/languages/ejs";
import { env } from "@tanstack/highlight/languages/env";
import { go } from "@tanstack/highlight/languages/go";
import { html } from "@tanstack/highlight/languages/html";
import { http } from "@tanstack/highlight/languages/http";
import { js } from "@tanstack/highlight/languages/js";
import { json } from "@tanstack/highlight/languages/json";
import { jsx } from "@tanstack/highlight/languages/jsx";
import { markdown } from "@tanstack/highlight/languages/markdown";
import { mermaid } from "@tanstack/highlight/languages/mermaid";
import { nginx } from "@tanstack/highlight/languages/nginx";
import { php } from "@tanstack/highlight/languages/php";
import { python } from "@tanstack/highlight/languages/python";
import { scheme } from "@tanstack/highlight/languages/scheme";
import { shell } from "@tanstack/highlight/languages/shell";
import { sql } from "@tanstack/highlight/languages/sql";
import { svelte } from "@tanstack/highlight/languages/svelte";
import { toml } from "@tanstack/highlight/languages/toml";
import { ts } from "@tanstack/highlight/languages/ts";
import { tsx } from "@tanstack/highlight/languages/tsx";
import { vue } from "@tanstack/highlight/languages/vue";
import { yaml } from "@tanstack/highlight/languages/yaml";

import { pathParts } from "./filePaths.ts";
import { ROLES, tokenizeRuns, type Runs, type SyntaxRole } from "./highlightRuns.ts";

export type { Runs, SyntaxRole } from "./highlightRuns.ts";

export interface Token {
  text: string;
  role: SyntaxRole | null;
}

export type Lines = Token[][];

export const CHAT_HIGHLIGHT_LIMIT = 100 * 1024;

/**
 * Up to this many characters, code is highlighted at once, while the page draws. TanStack Highlight
 * is linear on ordinary code but quadratic on some shapes (a long run of `"\"` in JSON, `--` in
 * YAML): at 2 KB the worst of those measured stays under 5 ms. Anything longer is highlighted in a
 * worker (`highlightOffThread`), so no text can hold the page.
 */
export const SYNC_HIGHLIGHT_LIMIT = 2 * 1024;

/**
 * Past this many lines, code is drawn as one text, without colors: every line is an element of its
 * own, and in Chromium 20 000 of them take about 0.3 s to draw, while 256 KB of line breaks (262 144
 * lines) held the page for 4 s. Bytes do not bound that, so the lines are counted.
 */
export const LINE_ELEMENT_LIMIT = 20_000;

export function countLines(source: string): number {
  let lines = 1;
  for (let at = source.indexOf("\n"); at !== -1; at = source.indexOf("\n", at + 1)) lines += 1;
  return lines;
}

const highlighter = createHighlighter({
  languages: [apache, cmake, cpp, css, diff, dockerfile, ejs, env, go, html, http, js, json, jsx, markdown, mermaid, nginx, php, python, scheme, shell, sql, svelte, toml, ts, tsx, vue, yaml],
});
const REGISTERED = new Set(highlighter.listLanguages());

/**
 * The languages of `highlightMore.ts` with their fence words and file extensions. Only their names are
 * here: their grammars are in a worker of their own, so the page loads them the first time it shows
 * one, and code in them is highlighted there however short it is.
 */
export const MORE_LANGUAGES = {
  csharp: ["cs", "c#", "csx"],
  dart: [],
  elixir: ["ex", "exs"],
  fsharp: ["fs", "f#", "fsx", "fsi"],
  graphql: ["gql", "graphqls"],
  groovy: ["gradle"],
  haskell: ["hs"],
  java: [],
  julia: ["jl"],
  kotlin: ["kt", "kts"],
  lua: ["luau"],
  makefile: ["make", "mk", "mak"],
  objectivec: ["objc", "obj-c", "objective-c", "m", "mm"],
  perl: ["pl", "pm"],
  powershell: ["pwsh", "ps1", "psm1", "psd1"],
  properties: [],
  protobuf: ["proto", "proto3"],
  r: [],
  ruby: ["rb", "rake", "gemspec", "podspec"],
  rust: ["rs"],
  scala: ["sc", "sbt"],
  swift: [],
} as const satisfies Record<string, readonly string[]>;

const MORE_WORDS = new Map(Object.entries(MORE_LANGUAGES).flatMap(([language, words]) => [language, ...words].map((word) => [word, language] as const)));

// Those grammars look behind, which Safari before 16.4 cannot parse (packages/protocol/lookbehind.ts):
// there these languages are not known.
const LOOKS_BEHIND = ((): boolean => {
  try { return new RegExp(["(?", "<=a)b"].join("")).test("ab"); }
  catch { return false; }
})();

export function highlightsInMore(language: string): boolean {
  return LOOKS_BEHIND && Object.hasOwn(MORE_LANGUAGES, language);
}

// a fence word or a file extension to its registered language, beyond the aliases TanStack knows
// itself (javascript, typescript, bash, sh, zsh, yml, py, md, xml, golang, patch, docker, …)
const LANGUAGE_ALIASES: Record<string, string> = {
  mts: "ts", cts: "ts",
  c: "cpp", h: "cpp",
  scss: "css", less: "css",
  svg: "html", xhtml: "html",
  mkd: "markdown", mdown: "markdown", mkdn: "markdown", markdown: "markdown",
  ini: "toml", cfg: "toml",
  ksh: "shell", fish: "shell",
};

// plain text is no language: a request for one must come out as `null`, or a long .txt would be
// reported "too long to highlight"
const PLAIN_TEXT = new Set(["plaintext", "text", "txt"]);

function languageForWord(word: string): string | null {
  if (!word || PLAIN_TEXT.has(word)) return null;
  const more = LOOKS_BEHIND ? MORE_WORDS.get(word) : undefined;
  if (more !== undefined) return more;
  const alias = Object.hasOwn(LANGUAGE_ALIASES, word) ? LANGUAGE_ALIASES[word]! : word;
  const language = highlighter.normalizeLanguage(alias);
  return REGISTERED.has(language) ? language : null;
}

export function canHighlight(language: string | null): language is string {
  return language !== null && (REGISTERED.has(language) || highlightsInMore(language));
}

export function languageForFence(info: string): string | null {
  return languageForWord(info.trim().split(/\s+/)[0]?.toLowerCase() ?? "");
}

export function languageForPath(path: string): string | null {
  const { stem, extension } = pathParts(path.toLowerCase());
  const name = stem + extension;
  if (name.endsWith(".md") || name.endsWith(".markdown")) return "markdown";
  if (name === "dockerfile" || name.startsWith("dockerfile.") || name.endsWith(".dockerfile") || name === "containerfile") return "dockerfile";
  if (name === "cmakelists.txt") return "cmake";
  if (name === "nginx.conf") return "nginx";
  if (name === "makefile" || name === "gnumakefile") return languageForWord("makefile");
  if (name === "gemfile" || name === "rakefile" || name === "podfile") return languageForWord("ruby");
  if (name === "jenkinsfile") return languageForWord("groovy");
  if ([".bashrc", ".zshrc", ".profile", ".bash_profile"].includes(name)) return "shell";
  if (name === ".env" || name.startsWith(".env.")) return "env";
  if (name === ".gitignore" || name === ".editorconfig") return "toml";
  return languageForWord(extension.slice(1));
}

export function normalizeCode(code: string): string {
  return code.replace(/\r\n/g, "\n");
}

export function plainLines(source: string): Lines {
  return source.split("\n").map((line) => (line === "" ? [] : [{ text: line, role: null }]));
}

export function highlightRuns(source: string, language: string): Runs {
  return tokenizeRuns(highlighter, source, language);
}

export function linesFromRuns(source: string, runs: Runs): Lines {
  const lines: Lines = [[]];
  let at = 0;
  const append = (text: string, role: SyntaxRole | null) => {
    text.split("\n").forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part !== "") lines[lines.length - 1]!.push({ text: part, role });
    });
  };
  for (let i = 0; i < runs.lengths.length && at < source.length; i++) {
    const length = runs.lengths[i]!;
    append(source.slice(at, at + length), ROLES[runs.roles[i]!] ?? null);
    at += length;
  }
  if (at < source.length) append(source.slice(at), null);
  return lines;
}

export function extendLines(lines: Lines, tail: string): Lines {
  if (tail === "") return lines;
  const next = lines.slice();
  const [first, ...rest] = tail.split("\n");
  if (first) next[next.length - 1] = [...next[next.length - 1]!, { text: first, role: null }];
  for (const line of rest) next.push(line === "" ? [] : [{ text: line, role: null }]);
  return next;
}
