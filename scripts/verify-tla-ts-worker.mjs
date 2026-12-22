/**
 * Persistent Node.js worker for TypeScript-native TLA-ts formal models (`formal/*.tla.ts`).
 *
 * `tla`'s `compile()` explicitly requires Node.js (`prepare-fast.js` rejects Bun's host realm),
 * and caches the prepared `JS.tla` runtime in-process. Checking many `.tla.ts` files inside
 * one Node process amortizes the ~4-5s Node realm preparation across them.
 *
 * Protocol: each line of stdin is one run (`TsRun` in verify-tla.ts), and each gets one line on stdout
 * (`TsModelWorkerResult`) before the next is read; the end of stdin ends the worker. A run with a `mutant` checks the model
 * over its target as the mutant changes it. With `--full` a run without one searches the larger bounds
 * (`formal/bounds.ts`). A changed file lives in a temporary folder of its own: no file of the repository is written.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

// tla's prepare-fast.js reads `Intl.DurationFormat.supportedLocalesOf` and, since 0.0.24, an instance's
// `resolvedOptions`. Node 22 (CI's pinned Node major) has no such class. Provide a minimal spec-shaped shim when
// missing so models touching locale-aware builtins compile cleanly on both Node 22 and Node 24+.
if (typeof Intl.DurationFormat === "undefined") {
  Object.defineProperty(Intl, "DurationFormat", {
    value: class DurationFormat {
      static supportedLocalesOf() {
        return [];
      }
      resolvedOptions() {
        return { locale: "en-US", numberingSystem: "latn", style: "short" };
      }
    },
    configurable: true,
    writable: true,
  });
}

function parseArgs(argv) {
  let tlaIndex = "";
  let workers = 4;
  let full = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--tla") {
      tlaIndex = argv[++i] ?? "";
    } else if (arg === "--workers") {
      workers = Number(argv[++i] ?? "4");
    } else if (arg === "--full") {
      full = true;
    } else {
      throw new Error(`Unknown argument "${arg}"`);
    }
  }
  if (!tlaIndex) throw new Error("--tla <path-to-tla/dist/index.js> is required");
  if (!Number.isInteger(workers) || workers < 1) throw new Error("--workers must be a positive integer");
  return { tlaIndex, workers, full };
}

const RELATIVE_IMPORT = /(?:from|import)\s*\(?\s*"(\.{1,2}\/[^"]+\.ts)"/g;

const LARGER_BOUNDS = { name: "--full", target: "formal/bounds.ts", before: "FULL: boolean = false", after: "FULL: boolean = true" };

/** Every file of the repository `model` reads, by absolute path, with one site changed in `target`. */
function changedFiles(model, { name, target: changed, before, after }) {
  const files = new Map(["formal/tsconfig.json", "tsconfig.json", "package.json"].map((config) => [resolve(config), readFileSync(resolve(config), "utf8")]));
  const queue = [resolve(model)];
  for (const path of queue) {
    // a comment can name a file that is not there; `compile` reports an import that is
    if (files.has(path) || !existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    files.set(path, text);
    for (const [, specifier] of text.matchAll(RELATIVE_IMPORT)) queue.push(resolve(dirname(path), specifier));
  }
  const target = resolve(changed);
  const parts = files.get(target)?.split(before) ?? [];
  if (parts.length !== 2) throw new Error(`${name}: its text must occur once in ${changed}, which ${model} must import`);
  return files.set(target, parts.join(after));
}

/**
 * The changed model's files in `root`, laid out like the repository, with its packages linked. `compile` can take files in
 * memory, but it then finds a package by its `exports` alone, and no file named without its extension.
 */
function writeFiles(root, files) {
  for (const [path, text] of files) {
    const copy = join(root, relative(process.cwd(), path));
    mkdirSync(dirname(copy), { recursive: true });
    writeFileSync(copy, text);
  }
  // Windows lets anyone make a junction, and a directory symlink only with a right of its own
  symlinkSync(resolve("node_modules"), join(root, "node_modules"), process.platform === "win32" ? "junction" : "dir");
}

function formatTrace(violation, formatValue) {
  if (!violation?.trace) return [];
  return violation.trace.map((step, index) => {
    const state = {};
    for (const [key, val] of Object.entries(step.state ?? {})) {
      try {
        state[key] = formatValue(val);
      } catch {
        state[key] = String(val);
      }
    }
    return {
      step: index + 1,
      action: step.action ?? "<Initial predicate>",
      label: step.label ?? "",
      state,
    };
  });
}

const NOTHING = { distinctStates: null, generatedStates: null, depth: null, checkMs: 0, notes: [], exportCounts: null, violation: null, failure: null };

async function checkRun({ file, mutant }, { compile, check, formatValue }, { workers, full }) {
  const fullPath = resolve(file);
  const compileStart = performance.now();
  let root;
  try {
    const source = readFileSync(fullPath, "utf8");
    const change = mutant ?? (full && source.includes('"./bounds.ts"') ? LARGER_BOUNDS : undefined);
    if (change) {
      const changed = changedFiles(file, change);
      root = mkdtempSync(join(realpathSync(tmpdir()), "ovis-model-"));
      writeFiles(root, changed);
    }
    const compiled = await compile({ source, fileName: root ? join(root, file) : fullPath });
    const compileMs = performance.now() - compileStart;
    const notes = Array.isArray(compiled.notes) ? compiled.notes.map(String) : [];
    const exportCounts = compiled.exportCounts ?? null;
    const skipped =
      notes.length > 0 ||
      (exportCounts !== null &&
        typeof exportCounts.called === "number" &&
        typeof exportCounts.functions === "number" &&
        exportCounts.called < exportCounts.functions);
    if (skipped) {
      return { ...NOTHING, status: "skipped-exports", compileMs, notes, exportCounts, failure: "One or more exported functions were skipped by tla-ts." };
    }

    const checkStart = performance.now();
    const result = await check({
      ...compiled,
      workers,
      onPrint: () => {},
    });
    return {
      status: result.status,
      distinctStates: result.distinctStates ?? null,
      generatedStates: result.generatedStates ?? null,
      depth: result.depth ?? null,
      compileMs,
      checkMs: performance.now() - checkStart,
      notes,
      exportCounts,
      violation: result.violation
        ? {
            name: result.violation.name ?? null,
            loopStart: result.violation.loopStart ?? null,
            // a mutant is judged by the rule's name alone, and its trace can be many megabytes
            trace: mutant ? [] : formatTrace(result.violation, formatValue),
          }
        : null,
      failure: result.failure ? String(result.failure.message ?? result.failure) : null,
    };
  } catch (error) {
    return { ...NOTHING, status: "compile-error", compileMs: performance.now() - compileStart, failure: error instanceof Error ? error.message : String(error) };
  } finally {
    if (root) rmSync(root, { recursive: true, force: true });
  }
}

async function main() {
  const { tlaIndex, ...options } = parseArgs(process.argv.slice(2));
  const tla = await import(pathToFileURL(resolve(tlaIndex)).href);
  for await (const line of createInterface({ input: process.stdin })) {
    const run = JSON.parse(line);
    const result = await checkRun(run, tla, options);
    process.stdout.write(`${JSON.stringify({ name: run.name, ...result, heapUsed: process.memoryUsage().heapUsed })}\n`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
