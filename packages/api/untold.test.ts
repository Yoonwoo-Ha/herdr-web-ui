import { expect, it, setSystemTime } from "bun:test";
import { gemini } from "../agents/gemini/agent.ts";
import { arrange, stateOf } from "./core.ts";
import { Untolds } from "./untold.ts";

const READY = "◇  Ready (shop)", WORKS = "✦  Working… (shop)", ASKS = "✋  Action Required (shop)";

it("knows by the titles of an agent that tells no runtime of itself what it does, and that it has finished once it was seen at work", () => {
  const untolds = new Untolds(), of = (title: string | null, program = "t1.1") => untolds.of("t1", gemini, program, title);
  setSystemTime(1_000);
  expect(of(READY)).toEqual({ status: "idle", mark: "t1.1.1", since: 1_000 });
  setSystemTime(2_000);
  expect(of(WORKS)).toEqual({ status: "working", mark: "t1.1.2", since: 2_000 });
  setSystemTime(3_000);
  // the same again is no change, and a title that is gone for a moment is none either
  expect([of(WORKS), of(null)].map(({ mark, since }) => [mark, since])).toEqual([["t1.1.2", 2_000], ["t1.1.2", 2_000]]);
  expect(of(ASKS).status).toBe("blocked");
  expect(of(READY)).toMatchObject({ status: "done", since: 3_000 });
  // started anew it has done nothing yet, and nobody is told of the end of the one before
  expect(of(READY, "t1.2")).toMatchObject({ status: "idle", mark: "t1.2.1" });
  untolds.keep(new Set());
  expect(of(READY, "t1.2")).toMatchObject({ status: "idle" });
  setSystemTime();
});

it("shows such an agent on herdr-core by what runs there, and never by a title alone", () => {
  const terminal = (address: string, argv: string[] | null, title: string, more = {}) => ({ address, state: "live", cwd: "/shop", title, labels: {}, records: {}, foreground: argv && { name: "node", pid: 7, cwd: "/shop", argv }, ...more });
  const untolds = new Untolds(), read = (title: string) => arrange([
    terminal("t1", ["node", "/usr/bin/gemini"], title), terminal("t2", ["vim", "notes"], title), terminal("t3", null, title),
    terminal("t4", ["node", "/usr/bin/gemini"], title, { status: { app: "claude-code", state: "working" } }),
  ], null, null, new Map(), undefined, untolds);
  expect(read(READY).panes.map(({ agent, status }) => [agent?.id ?? null, status])).toEqual([["gemini", "idle"], [null, "unknown"], [null, "unknown"], ["claude", "working"]]);
  read(WORKS);
  const { panes, marks } = read(READY), mark = marks.get("t1")!;
  expect(panes[0]).toMatchObject({ status: "done", since: expect.any(Number) });
  expect(stateOf(terminal("t1", ["node", "/usr/bin/gemini"], READY), new Map(), untolds)).toMatchObject({ agent: "gemini", status: "done", mark });
});

it("knows an agent on herdr-core before it says anything, also where its program's file has another name", () => {
  const { panes } = arrange([["muse-bin-1.5.5", ["/home/sam/.local/bin/muse-bin-1.5.5-R11585.1"]], ["kimi-code", ["kimi-code", ""]], ["cat", ["cat", "muse-bin-1.5.5-R11585.1"]]].map(([name, argv], at) =>
    ({ address: `t${at + 1}`, state: "live", cwd: "/shop", labels: {}, records: {}, foreground: { name: name as string, pid: at + 1, cwd: "/shop", argv: argv as string[] } })), null, null);
  expect(panes.map(({ agent }) => agent?.id ?? null)).toEqual(["muse", "kimi", null]);
});
