// Holds the web app's initial JS under the limits in size-budgets.json.
//   bun scripts/size-budgets.ts web [dist]          after `bun --bun vite build apps/web/client --config apps/web/bridge/vite.config.ts --manifest`
// Prints each measure against its limit, and exits 1 over a limit or when the build output is missing, 2 when a limit in
// the budget file is missing or not a positive whole number.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

export const BUDGETS = join(import.meta.dir, "size-budgets.json");

export type Budgets = {
  initialJs: { comment: string; rawBytes: number; gzipBytes: number };
};
export type Manifest = Record<string, { file: string; isEntry?: boolean; isDynamicEntry?: boolean; imports?: string[]; dynamicImports?: string[]; css?: string[] }>;
type Row = { name: string; measured: number; limit: number };
export type Result = { rows: Row[]; over: string[]; lines: string[] };

/** A budget file that cannot be compared against: the command exits 2 on it, not 1, since nothing was measured. */
export class BudgetsError extends Error {}

const LIMITS = [["initialJs", "rawBytes"], ["initialJs", "gzipBytes"]] as const;

/** The budgets, once every limit is a positive whole number: a misspelled or missing one would compare false and pass anything. */
export function loadBudgets(path: string = BUDGETS): Budgets {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  for (const [item, key] of LIMITS) {
    const section: unknown = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>)[item] : undefined;
    const limit: unknown = typeof section === "object" && section !== null ? (section as Record<string, unknown>)[key] : undefined;
    if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit <= 0) throw new BudgetsError(`${item}.${key} is missing or not a positive whole number of bytes`);
  }
  return parsed as Budgets;
}

/**
 * Each entry chunk and every chunk it imports statically, transitively: the module JavaScript the page loads before it
 * runs. A manifest with no JavaScript entry is refused, so a build whose entry went missing never measures as 0 bytes.
 */
export function initialChunks(manifest: Manifest): string[] {
  const entries = Object.entries(manifest).filter(([, chunk]) => chunk.isEntry && chunk.file.endsWith(".js"));
  if (entries.length === 0) throw new Error("the manifest has no JavaScript entry: the build did not write the page's entry chunk");
  const seen = new Set<string>();
  const visit = (key: string): void => {
    if (seen.has(key)) return;
    const chunk = manifest[key];
    if (!chunk) throw new Error(`the manifest names ${key} as an import but holds no such chunk`);
    seen.add(key);
    for (const next of chunk.imports ?? []) visit(next);
  };
  for (const [key] of entries) visit(key);
  return [...seen].map((key) => manifest[key]!.file).sort();
}

function verdict(rows: Row[], keys: Record<string, string>): Result {
  const over = rows.filter((row) => row.measured > row.limit).map((row) => row.name);
  const lines = rows.map((row) => {
    const status = row.measured > row.limit ? "OVER" : "ok";
    return `${status.padEnd(4)} ${row.name}: ${row.measured} bytes, limit ${row.limit} (${((row.measured / row.limit) * 100).toFixed(1)}%)`;
  });
  for (const name of over) {
    lines.push(`${name} is over its budget. Cut the growth, or raise ${keys[name]} in scripts/size-budgets.json in a pull request that says why.`);
  }
  return { rows, over, lines };
}

export function checkInitialJs(dist: string, budgets: Budgets): Result {
  const manifestPath = join(dist, ".vite", "manifest.json");
  if (!existsSync(manifestPath)) throw new Error(`${manifestPath} is missing: build the web app with \`bun --bun vite build apps/web/client --config apps/web/bridge/vite.config.ts --manifest\` first`);
  const files = initialChunks(JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest);
  let raw = 0;
  let gzip = 0;
  for (const file of files) {
    const path = join(dist, file);
    if (!existsSync(path)) throw new Error(`${path} is missing: the manifest names it as an initial chunk`);
    const bytes = readFileSync(path);
    raw += bytes.length;
    gzip += gzipSync(bytes).length;
  }
  return verdict(
    [
      { name: "initial JS (raw)", measured: raw, limit: budgets.initialJs.rawBytes },
      { name: "initial JS (gzip)", measured: gzip, limit: budgets.initialJs.gzipBytes },
    ],
    { "initial JS (raw)": "initialJs.rawBytes", "initial JS (gzip)": "initialJs.gzipBytes" },
  );
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--budgets");
  const budgetsPath = at === -1 ? BUDGETS : args.splice(at, 2)[1];
  const [kind, path] = args;
  if (kind !== "web" || args.length > 2 || !budgetsPath) {
    console.error("Usage: bun scripts/size-budgets.ts web [dist] [--budgets <file>]");
    process.exit(2);
  }
  try {
    const budgets = loadBudgets(budgetsPath);
    const result = checkInitialJs(path ?? join(import.meta.dir, "..", "dist"), budgets);
    if (result.over.length === 0) {
      console.log(result.lines.join("\n"));
    } else {
      console.error(result.lines.join("\n"));
      process.exit(1);
    }
  } catch (error) {
    console.error(`size budgets: ${(error as Error).message}${error instanceof BudgetsError ? ` in ${budgetsPath}` : ""}`);
    process.exit(error instanceof BudgetsError ? 2 : 1);
  }
}
