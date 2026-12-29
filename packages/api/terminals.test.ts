import { afterEach, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "./live.fixture.ts";
import type { Runtime } from "./runtime.ts";
import type { Grid, Terminal } from "./terminal.ts";
import { AGAIN, Terminals } from "./terminals.ts";
import { Turns } from "./turns.ts";

const folder = mkdtempSync(join(tmpdir(), "ovis-sizes-")), file = join(folder, "sizes.json");
afterEach(() => { rmSync(folder, { recursive: true, force: true }); });

/** A runtime with the pane "p", which is up from the `up`th opening on, and the sizes it was asked to open that in. */
function scripted(up = 1) {
  const opened: (Grid | null)[] = [], left: Terminal[] = [];
  const terminal: Terminal = { look(reader) { reader.screen({ columns: 80, rows: 24 }); reader.shown(); return { read() {}, leave() {} }; }, type: async () => {}, size() {}, leave: async () => { left.push(terminal); } };
  const runtime = {
    kind: "herdr", watched: async () => false, read: async () => ({ panes: [{ id: "p" }] }),
    async open(pane: string, grid: Grid | null) { if (pane !== "p" || opened.push(grid) < up) throw new Error("not there"); return terminal; },
  } as unknown as Runtime;
  return { opened, left, terminals: new Terminals(runtime, new Turns(), undefined, file) };
}
function look(terminals: Terminals, pane: string, viewer: string, columns: number, more: Record<string, string> = {}) {
  const seen = { closed: undefined as number | undefined, words: "" };
  const wired = terminals.connect(pane, new URLSearchParams({ viewer, columns: String(columns), rows: "30", fit: "always", ...more }), true)!;
  wired.bind({ send(message) { if (typeof message === "string") seen.words += message; }, close(code) { seen.closed = code; } });
  return Object.assign(seen, { leave: () => wired.close(1000) });
}

it("opens a terminal whatever the file of the sizes says, and a pane whatever its name", async () => {
  for (const text of ["", "null", '{"p":5}', '{"p":[{}]}', '{"p":[null]}']) {
    rmSync(folder, { recursive: true, force: true });
    await Bun.write(file, text);
    const { terminals } = scripted(), one = look(terminals, "p", "pc", 90);
    await until(() => one.words.includes('"shown"'));
    for (const name of ["constructor", "__proto__"]) {
      const none = look(terminals, name, "pc", 90);
      await until(() => none.closed !== undefined);
    }
    one.leave();
  }
});

it("knows who had the size also when its runtime comes up later, and when all have gone as this server ended", async () => {
  await Bun.write(file, "");
  const first = scripted(), narrow = look(first.terminals, "p", "phone", 50);
  await until(() => narrow.words.includes('"shown"'));
  const wide = look(first.terminals, "p", "pc", 90);
  await until(() => readFileSync(file, "utf8").includes("pc"));
  const kept = readFileSync(file, "utf8");
  first.terminals.stop();
  for (const one of [narrow, wide]) one.leave();

  const { opened, terminals } = scripted(2), early = look(terminals, "p", "phone", 50);
  await until(() => early.closed === AGAIN);
  const again = look(terminals, "p", "phone", 50);
  await until(() => again.words.includes('"shown"'));
  expect(opened).toEqual([{ columns: 90, rows: 30 }, { columns: 90, rows: 30 }]);
  // by now what those who left had changed would be written
  await until(() => readFileSync(file, "utf8") !== "");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(JSON.parse(kept));
  again.leave();
});

it("gives a terminal its own size again that nobody has come back to since a server before this one ended", async () => {
  const kept = { key: "true p phone", wish: 0, grid: { columns: 45, rows: 30 }, alone: false, behind: false, sizing: true };
  for (const back of [true, false]) {
    await Bun.write(file, JSON.stringify({ p: [kept] }));
    const timers = spyOn(globalThis, "setTimeout"), { opened, left, terminals } = scripted(), [late] = timers.mock.calls.find(([, ms]) => ms === 15_000)!;
    timers.mockRestore();
    const one = back ? look(terminals, "p", "phone", 45) : null;
    // also who is only just on their way in has come back
    late();
    await until(() => one ? one.words.includes('"shown"') : left.length === 1);
    expect(opened).toEqual([one ? kept.grid : null]);
    expect(left).toHaveLength(one ? 0 : 1);
    one?.leave();
  }
});

it("says whether somebody else looks at a terminal, as they come and go, to who asks for that alone", async () => {
  await Bun.write(file, "");
  const { terminals } = scripted(), one = look(terminals, "p", "pc", 90, { company: "1" }), said = (): boolean[] => [...one.words.matchAll(/"company","is":(true|false)/g)].map(([, is]) => is === "true");
  await until(() => one.words.includes('"shown"'));
  expect(said()).toEqual([false]);
  const two = look(terminals, "p", "phone", 50);
  await until(() => two.words.includes('"shown"'));
  expect(said().at(-1)).toBe(true);
  two.leave();
  await until(() => said().at(-1) === false);
  expect(two.words).not.toContain("company");
  one.leave();
});
