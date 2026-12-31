import { describe, expect, it } from "bun:test";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseParallelArgs, runParallelTests, testCommand } from "./ci-parallel-test.ts";

describe("ci-parallel-test", () => {
  it("parses --workers and positional files, rejecting invalid options or empty lists", () => {
    expect(parseParallelArgs(["a.test.ts", "b.test.ts"])).toEqual({ workers: 4, files: ["a.test.ts", "b.test.ts"] });
    expect(parseParallelArgs(["--workers", "2", "a.test.ts"])).toEqual({ workers: 2, files: ["a.test.ts"] });
    expect(parseParallelArgs(["--workers=6", "--", "-weird.test.ts"])).toEqual({ workers: 6, files: ["-weird.test.ts"] });
    expect(() => parseParallelArgs([])).toThrow("Usage:");
    expect(() => parseParallelArgs(["--workers", "0", "a.test.ts"])).toThrow("positive integer");
    expect(() => parseParallelArgs(["--unknown", "a.test.ts"])).toThrow("Unknown option");
  });

  it("gives each test a minute, as the other CI runner does, and not Bun's 5 s", () => {
    expect(testCommand("./a.test.ts")).toEqual([process.execPath, "test", "--timeout", "60000", "./a.test.ts"]);
    expect(readFileSync(new URL("./ci-tests.ts", import.meta.url), "utf8")).toContain('"test", "--timeout", "60000"');
  });

  it("runs workers concurrently up to --workers, preserves input order, and aggregates failures", () => withTempDir("ci-parallel-test-", async (dir) => {
    const log = join(dir, "events.log");
    const workerScript = join(dir, "worker.ts");
    // Workers "one" and "two" both log start before writing their flags, then wait for each other's flag
    // (failing explicitly on timeout), mathematically guaranteeing peak === 2 regardless of OS scheduling.
    writeFileSync(workerScript, [
      'import { appendFileSync, existsSync, writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      "const [file, dir, log] = process.argv.slice(2);",
      'appendFileSync(log, `+${file}\\n`);',
      'writeFileSync(join(dir, `started-${file}`), "1");',
      'if (file === "one" || file === "two") {',
      '  const peer = join(dir, file === "one" ? "started-two" : "started-one");',
      "  const deadline = Date.now() + 5_000;",
      "  while (!existsSync(peer)) {",
      '    if (Date.now() >= deadline) { console.error(`barrier timeout waiting for ${peer}`); process.exit(99); }',
      "  }",
      "}",
      'appendFileSync(log, `-${file}\\n`);',
      'if (file === "three") { console.error("boom-three"); process.exit(7); }',
      'console.log(`ok-${file}`);',
    ].join("\n"));
    const files = ["one", "two", "three", "four", "five"];
    const results = await runParallelTests(files, {
      workers: 2,
      command: (file) => [process.execPath, workerScript, file, dir, log],
    });
    expect(results.map((r) => [r.file, r.code])).toEqual([
      ["one", 0],
      ["two", 0],
      ["three", 7],
      ["four", 0],
      ["five", 0],
    ]);
    expect(results[2]!.output).toContain("boom-three");
    let active = 0;
    let peak = 0;
    for (const line of readFileSync(log, "utf8").trim().split("\n")) {
      active += line.startsWith("+") ? 1 : -1;
      if (active > peak) peak = active;
    }
    expect(peak).toBe(2);
  }));
});
