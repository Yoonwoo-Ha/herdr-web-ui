import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordOf } from "./flake-runs.ts";
import { sightingsOf } from "./flake-ledger.ts";
import { PARTS, seedRecord, settleAll, shardFrom, shardOf, stepOf, TUI_SEEDED, uiSuites, ZOOM_COPIES, zoomDir, zoomLanes, ZOOM_SCRIPT } from "./soak-part.ts";
import { recordLines } from "./queue-flakes.ts";

const repo = join(import.meta.dir, "..");
const ciYaml = readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8");

describe("the soak's parts", () => {
  const ui = uiSuites(ciYaml);

  it("are exactly unit, the three integration shards, the UI suites and the six other browser shards, the seeds and the zoom card", () => {
    const yaml = Bun.YAML.parse(readFileSync(join(repo, ".github/workflows/soak.yml"), "utf8")) as { jobs: { soak: { strategy: { matrix: { part: string[] } } } } };
    expect(yaml.jobs.soak.strategy.matrix.part).toEqual([...PARTS]);
    expect(new Set(PARTS).size).toBe(PARTS.length);
    for (const part of PARTS) expect(() => stepOf(part, ui)).not.toThrow();
    expect(() => stepOf("browser 7/6", ui)).toThrow();
    expect(() => stepOf("browser 5/5", ui)).toThrow();
    expect(PARTS.filter((part) => part.startsWith("integration ")).map((part) => stepOf(part, ui).env["INTEGRATION_SHARD"])).toEqual(["1/3", "2/3", "3/3"]);
    expect(PARTS.filter((part) => /^browser \d/.test(part)).map((part) => stepOf(part, ui).env["BROWSER_SHARD"])).toEqual(["1/6", "2/6", "3/6", "4/6", "5/6", "6/6"]);
    expect(PARTS.filter((part) => part.startsWith("tui seeds ")).map((part) => stepOf(part, ui).env["SOAK_SHARD"])).toEqual(["1/2", "2/2"]);
    expect(PARTS.filter((part) => part.startsWith("zoom card ")).map((part) => stepOf(part, ui).env["SOAK_SHARD"])).toEqual(["1/3", "2/3", "3/3"]);
    for (const whole of ["tui seeds", "zoom card", "tui seeds 3/2", "zoom card 4/3"]) expect(() => stepOf(whole, ui)).toThrow();
  });

  it("split the seeded files and the zoom rounds so that every one is run by exactly one shard", () => {
    const halves = [1, 2].map((k) => shardOf(TUI_SEEDED, k, 2));
    expect(halves.flat().sort((a, b) => a.file.localeCompare(b.file))).toEqual([...TUI_SEEDED].sort((a, b) => a.file.localeCompare(b.file)));
    // fewer items than shards: a shard left empty runs nothing, the others still hold each item once
    expect([1, 2, 3].map((k) => shardOf(["only"], k, 3))).toEqual([["only"], [], []]);
    const rounds = Array.from({ length: 10 }, (_, index) => index + 1);
    const thirds = [1, 2, 3].map((k) => shardOf(rounds, k, 3));
    expect(thirds).toEqual([[1, 4, 7, 10], [2, 5, 8], [3, 6, 9]]);
  });

  it("settle the zoom card's lanes all before a rejection, so that none outlives the build they share", async () => {
    const order: string[] = [];
    // lane 2 ends on a real file read, which settles only after every promise reaction already queued has run: a
    // settleAll that rejected with lane 1 would settle before it
    const dir = mkdtempSync(join(tmpdir(), "soak-settle-"));
    try {
      writeFileSync(join(dir, "lane-2"), "0");
      const lane2 = readFile(join(dir, "lane-2"), "utf8").then((text) => { order.push("lane 2 finishes"); return Number(text); });
      const lane1 = Promise.reject(new Error("lane 1 could not start"));
      const outcome = settleAll([lane1, lane2]).then(() => "resolved", (error: Error) => { order.push("settled"); return error.message; });
      expect(await outcome).toBe("lane 1 could not start");
      expect(order).toEqual(["lane 2 finishes", "settled"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(await settleAll([Promise.resolve(1), Promise.resolve(2)])).toEqual([1, 2]);
  });

  it("read the shard from SOAK_SHARD: the whole when it is unset, an error for one that names no shard", () => {
    expect(shardFrom(undefined)).toEqual({ k: 1, n: 1 });
    expect(shardFrom("")).toEqual({ k: 1, n: 1 });
    expect(shardFrom("2/3")).toEqual({ k: 2, n: 3 });
    for (const bad of ["0/2", "1/0", "3/2", "oops", "1/2/3", " 1/2", "10/12"]) expect(() => shardFrom(bad)).toThrow("names no shard");
  });

  it("take ci.yml's UI suites as its browser-main job lists them, and leave them out of the other browser shards", () => {
    expect(ui.split(",")).toContain("scripts/ui-regression.ts");
    expect(stepOf("browser ui", ui).env).toEqual({ BROWSER_SCRIPTS: ui, BROWSER_WORKERS: "2" });
    expect(stepOf("browser 3/6", ui).env).toMatchObject({ BROWSER_EXCLUDE: ui, BROWSER_SHARD: "3/6" });
  });

  it("seed each TUI property test through the variable the file reads, and record a failing seed with the file as its key", () => {
    for (const { file, variable } of TUI_SEEDED) expect(readFileSync(join(repo, file), "utf8")).toContain(`process.env["${variable}"]`);
    const record = seedRecord("apps/tui/model/keymap.property.test.ts", "MODEL_SEED", "1234", "(fail) keymap > a binding holds [seed 1234] [2.0ms]\n", {}, null);
    expect(record).toMatchObject({ retry: "not-rerun", seed: "MODEL_SEED=1234", tests: ["keymap > a binding holds [seed 1234]"] });
    const read = recordLines(record).map(recordOf);
    expect(read).toEqual([record]);
    const origin = { run: null, attempt: 1, event: "workflow_dispatch", sha: null, runner: null, at: "2026-12-11T00:00:00Z" };
    const twoSeeds = [read[0]!, { ...read[0]!, seed: "MODEL_SEED=99" }].flatMap((one) => sightingsOf(one, "soak", origin));
    expect(twoSeeds.map(({ test, seed }) => [test, seed])).toEqual([["apps/tui/model/keymap.property.test.ts", "MODEL_SEED=1234"], ["apps/tui/model/keymap.property.test.ts", "MODEL_SEED=99"]]);
  });

  it("run the zoom card in four copies at once, each round of each in a folder of its own", async () => {
    expect(readFileSync(join(repo, ZOOM_SCRIPT), "utf8")).toContain("zoom");
    expect(ZOOM_COPIES).toBe(4);
    const started: string[] = [];
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let allIn!: () => void;
    const fourIn = new Promise<void>((resolve) => { allIn = resolve; });
    const lanes = zoomLanes([1, 2], "/ci", async (dir) => {
      started.push(dir);
      if (started.length === ZOOM_COPIES) allIn();
      await gate;
      return dir.endsWith("round-2") && dir.includes("zoom-3") ? 1 : 0;
    });
    // all four copies are running before any one ends: the gate opens only once they are
    await fourIn;
    expect(started.length).toBe(ZOOM_COPIES);
    open();
    expect(await lanes).toBe(1);
    expect(new Set(started).size).toBe(started.length);
    expect(started.sort()).toEqual([1, 2, 3, 4].flatMap((copy) => [1, 2].map((round) => zoomDir("/ci", copy, round))).sort());
  });
});
