/**
 * Persistent Node.js worker for TypeScript-native TLA-ts formal models (`formal/*.tla.ts`).
 *
 * `tla@0.0.22`'s `compile()` explicitly requires Node.js (`prepare-fast.js` rejects Bun's host realm),
 * and caches the prepared `JS.tla` runtime in-process. Running every selected `.tla.ts` file inside
 * one Node process amortizes the ~4-5s Node realm preparation across the whole suite.
 *
 * Protocol: emits one JSON line per model to stdout.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// tla@0.0.22's prepare-fast.js reads `Intl.DurationFormat.supportedLocalesOf`, which is absent on
// Node 22 (CI's pinned Node major). Provide a minimal spec-shaped shim when missing so models
// touching locale-aware builtins compile cleanly on both Node 22 and Node 24+.
if (typeof Intl.DurationFormat === "undefined") {
  Object.defineProperty(Intl, "DurationFormat", {
    value: class DurationFormat {
      static supportedLocalesOf() {
        return [];
      }
    },
    configurable: true,
    writable: true,
  });
}

function parseArgs(argv) {
  let tlaIndex = "";
  let workers = 4;
  const files = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--tla") {
      tlaIndex = argv[++i] ?? "";
    } else if (arg === "--workers") {
      workers = Number(argv[++i] ?? "4");
    } else if (arg) {
      files.push(arg);
    }
  }
  if (!tlaIndex) throw new Error("--tla <path-to-tla/dist/index.js> is required");
  if (!Number.isInteger(workers) || workers < 1) throw new Error("--workers must be a positive integer");
  return { tlaIndex, workers, files };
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

async function main() {
  const { tlaIndex, workers, files } = parseArgs(process.argv.slice(2));
  const { compile, check, formatValue } = await import(pathToFileURL(resolve(tlaIndex)).href);

  for (const file of files) {
    const fullPath = resolve(file);
    const compileStart = performance.now();
    try {
      const source = readFileSync(fullPath, "utf8");
      const compiled = await compile({ source, fileName: fullPath });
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
        process.stdout.write(
          `${JSON.stringify({
            file,
            status: "skipped-exports",
            distinctStates: null,
            generatedStates: null,
            depth: null,
            compileMs,
            checkMs: 0,
            notes,
            exportCounts,
            violation: null,
            failure: "One or more exported functions were skipped by tla-ts.",
          })}\n`,
        );
        continue;
      }

      const checkStart = performance.now();
      const result = await check({
        ...compiled,
        workers,
        onPrint: () => {},
      });
      const checkMs = performance.now() - checkStart;

      process.stdout.write(
        `${JSON.stringify({
          file,
          status: result.status,
          distinctStates: result.distinctStates ?? null,
          generatedStates: result.generatedStates ?? null,
          depth: result.depth ?? null,
          compileMs,
          checkMs,
          notes,
          exportCounts,
          violation: result.violation
            ? {
                name: result.violation.name ?? null,
                loopStart: result.violation.loopStart ?? null,
                trace: formatTrace(result.violation, formatValue),
              }
            : null,
          failure: result.failure ? String(result.failure.message ?? result.failure) : null,
        })}\n`,
      );
    } catch (error) {
      const compileMs = performance.now() - compileStart;
      process.stdout.write(
        `${JSON.stringify({
          file,
          status: "compile-error",
          distinctStates: null,
          generatedStates: null,
          depth: null,
          compileMs,
          checkMs: 0,
          notes: [],
          exportCounts: null,
          violation: null,
          failure: error instanceof Error ? error.message : String(error),
        })}\n`,
      );
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
