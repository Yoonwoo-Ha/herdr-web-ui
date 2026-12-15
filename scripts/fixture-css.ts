/**
 * Compiles Tailwind v4 utility CSS for raw-CSS / Bun.build Playwright fixtures without Vite.
 *
 * Uses `tailwindcss`'s `compile()` against `apps/web/src/tailwind.css` so fixture pages get the
 * same `@layer theme, base, legacy, components, utilities;` order, custom variants and Ovis theme
 * tokens as the production Vite build.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "tailwindcss";

const REPO = resolve(import.meta.dir, "..");
const DEFAULT_ENTRY_CSS = join(REPO, "apps", "web", "src", "tailwind.css");

const WHITESPACE = /\s/;
const OUTSIDE_DELIMITERS = new Set(["\"", "'", "`", "<", ">", "{", "}", ";", ",", "(", ")", "[", "]"]);
const PAREN_DISALLOWED = new Set(["\"", "'", "`", "<", ">", "{", "}", ";", ","]);
const BRACKET_DISALLOWED = new Set(["`", "{", "}", ";"]);

function scanBracketGroup(source: string, start: number, openChar: "[" | "("): { end: number; nested: boolean } | null {
  const stack: Array<"]" | ")"> = [openChar === "[" ? "]" : ")"];
  let quote: "\"" | "'" | null = null;
  let nested = false;

  for (let i = start + 1; i < source.length; i += 1) {
    const ch = source[i]!;
    if (WHITESPACE.test(ch)) return null;
    if (quote !== null) {
      if (ch === "\\" && i + 1 < source.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (openChar === "[" && (ch === "\"" || ch === "'")) {
      quote = ch;
      nested = true;
      continue;
    }
    if (openChar === "(" && PAREN_DISALLOWED.has(ch)) return null;
    if (openChar === "[" && BRACKET_DISALLOWED.has(ch)) return null;
    if (ch === ",") nested = true;
    if (ch === "[") {
      stack.push("]");
    } else if (ch === "(") {
      stack.push(")");
    } else if (ch === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return { end: i + 1, nested };
    } else if (ch === "]" || ch === ")") {
      return null;
    }
  }
  return null;
}

function collectCandidates(source: string, candidates: Set<string>): void {
  let i = 0;
  let tokenStart = -1;

  const flush = (end: number): void => {
    if (tokenStart !== -1 && end > tokenStart) {
      candidates.add(source.slice(tokenStart, end));
    }
    tokenStart = -1;
  };

  while (i < source.length) {
    const ch = source[i]!;
    if (ch === "[" || ch === "(") {
      const group = scanBracketGroup(source, i, ch);
      if (group !== null) {
        if (tokenStart === -1) tokenStart = i;
        if (ch === "[" && group.nested) {
          collectCandidates(source.slice(i + 1, group.end - 1), candidates);
        }
        i = group.end;
        continue;
      }
    }
    if (WHITESPACE.test(ch) || OUTSIDE_DELIMITERS.has(ch)) {
      flush(i);
      i += 1;
      continue;
    }
    if (tokenStart === -1) tokenStart = i;
    i += 1;
  }
  flush(source.length);
}

type CompiledTailwind = Awaited<ReturnType<typeof compile>>;

const compilerCache = new Map<string, Promise<CompiledTailwind>>();

function resolveRepoPath(path: string): string {
  return isAbsolute(path) ? path : resolve(REPO, path);
}

async function loadStylesheet(id: string, base: string): Promise<{ path: string; base: string; content: string }> {
  const path = id.startsWith(".") ? resolve(base, id) : fileURLToPath(import.meta.resolve(id));
  return { path, base: dirname(path), content: readFileSync(path, "utf8") };
}

function getCompiler(entryCss: string): Promise<CompiledTailwind> {
  const entryPath = resolveRepoPath(entryCss);
  let pending = compilerCache.get(entryPath);
  if (pending === undefined) {
    pending = compile(readFileSync(entryPath, "utf8"), {
      base: dirname(entryPath),
      from: entryPath,
      loadStylesheet,
    });
    compilerCache.set(entryPath, pending);
  }
  return pending;
}

/** Extracts deduplicated candidate utility tokens from TSX, HTML or JS source strings. */
export function extractTailwindCandidates(sources: readonly string[]): string[] {
  const candidates = new Set<string>();
  for (const source of sources) {
    collectCandidates(source, candidates);
  }
  return [...candidates];
}

/** Wraps a legacy stylesheet in `@layer legacy` so Tailwind utilities take cascade precedence. */
export function wrapLegacyCss(css: string): string {
  return `@layer legacy {\n${css}\n}\n`;
}

function isUnlayeredLegacyFile(path: string): boolean {
  const normalized = path.replaceAll("\\", "/");
  return /(?:^|\/)apps\/web\/src\/(?:tailwind\.css|fonts\/.+|components\/PaneTerminal\.css)$/.test(normalized);
}

export interface FixtureTailwindOptions {
  /** Absolute or repo-relative TSX/HTML/JS file paths to scan for Tailwind classes. */
  readonly files?: readonly string[];
  /** Raw TSX/HTML/JS source strings to scan for Tailwind classes. */
  readonly sources?: readonly string[];
  /** Explicit Tailwind utility class names to compile. */
  readonly candidates?: readonly string[];
  /** Path to the Tailwind entry CSS file (defaults to `apps/web/src/tailwind.css`). */
  readonly entryCss?: string;
}

/** Compiles Tailwind utilities for the given TSX/HTML inputs against Ovis's Tailwind entry CSS. */
export async function compileFixtureTailwind(options: FixtureTailwindOptions = {}): Promise<string> {
  const texts: string[] = [...(options.sources ?? [])];
  for (const file of options.files ?? []) {
    texts.push(readFileSync(resolveRepoPath(file), "utf8"));
  }
  const candidates = new Set(extractTailwindCandidates(texts));
  for (const candidate of options.candidates ?? []) {
    candidates.add(candidate);
  }
  const compiler = await getCompiler(options.entryCss ?? DEFAULT_ENTRY_CSS);
  return compiler.build([...candidates]);
}

export interface FixtureCssOptions extends FixtureTailwindOptions {
  /** Legacy CSS file paths (e.g. `apps/web/src/styles.css`) to append inside `@layer legacy`. */
  readonly legacyCssFiles?: readonly string[];
}

/**
 * Builds a complete fixture stylesheet: compiled Tailwind CSS (declaring layer order first),
 * followed by any legacy CSS files wrapped in `@layer legacy` matching `apps/web/vite.config.ts`.
 */
export async function buildFixtureCss(options: FixtureCssOptions): Promise<string> {
  const parts = [await compileFixtureTailwind(options)];
  for (const file of options.legacyCssFiles ?? []) {
    const abs = resolveRepoPath(file);
    const css = readFileSync(abs, "utf8");
    parts.push(isUnlayeredLegacyFile(abs) ? css : wrapLegacyCss(css));
  }
  return parts.join("\n");
}

/** Bun.build plugin that strips `tailwind.css` imports so Bun does not choke on Tailwind v4 at-rules. */
export const skipTailwindCssPlugin = {
  name: "ovis-skip-tailwind-css",
  setup(build: { onLoad(options: { filter: RegExp }, callback: () => { contents: string; loader: "css" }): void }) {
    build.onLoad({ filter: /tailwind\.css$/ }, () => ({ contents: "", loader: "css" }));
  },
};

function webComponentSourceFiles(): string[] {
  const dir = join(REPO, "apps", "web", "src", "components");
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((file) => /\.(?:ts|tsx)$/.test(file) && !/\.test\./.test(file))
    .map((file) => join(dir, file));
}

/**
 * Wraps a Bun.build-emitted fixture stylesheet in `@layer legacy` and prepends compiled Tailwind
 * v4 utilities for all web components, matching the cascade produced by `apps/web/vite.config.ts`.
 */
export async function applyFixtureTailwindToCss(cssPath: string, extraFiles: readonly string[] = []): Promise<void> {
  const legacyCss = readFileSync(cssPath, "utf8");
  const tailwindCss = await compileFixtureTailwind({ files: [...webComponentSourceFiles(), ...extraFiles] });
  writeFileSync(cssPath, `${tailwindCss}\n${wrapLegacyCss(legacyCss)}`);
}
