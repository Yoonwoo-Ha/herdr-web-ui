import { expect } from "bun:test";

import { FRAME_AUTOMATIC_INPUT, FRAME_DATA, HcConnection } from "../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { OVIS_LAYOUT_DOC } from "../../../packages/hc/layout-doc.ts";

import { REATTACH_DEADLINE } from "../core/pane-set.ts";

import { FRAME_PASS_MS } from "../model/deadlines.ts";

import { place } from "./fixtures/fixture.ts";

import { Run, type RunOptions } from "./run.ts";


/** every test drives the loop on the injected clock; only the socket's own turns are real */
export const TEST_MS = 120_000;
export const SOAK_MS = 600_000;
/** the most the screen's own heap may grow over the soak's last 480 simulated seconds (measured: well under 1 MB) */
export const OWN_HEAP_GROWTH_BYTES = 2 * 1024 * 1024;
/** the link's code once its line was cut and a retry found no core listening (apps/tui/core/link.ts) */
export const OFFLINE_CODE = "no_core";
/** the most event-loop turns a test waits for the socket's own work, as apps/tui/testing/run.ts settles */
export const SETTLE_TURNS = 2_000;


export const runs: Run[] = [];


export async function start(options: RunOptions): Promise<Run> {
  const run = await Run.start(options);
  runs.push(run);
  return run;
}

/** A core with `count` terminals in one tab (split side by side), the first zoomed when `zoomed`. */
export function oneTab(count: number, zoomed = false): FakeHcCore {
  const core = new FakeHcCore();
  const panes: string[] = [];
  for (let n = 0; n < count; n++) panes.push(place(core, { space: "w", spaceName: "w", tab: "t", tabName: "t" }, `pane ${n}\r\n`));
  if (zoomed) {
    const root = panes.slice(1).reduce<unknown>((tree, leaf) => ({ split: "right", ratio: 0.5, first: tree, second: { leaf } }), { leaf: panes[0] });
    core.docs.set(OVIS_LAYOUT_DOC, { value: { schema: 1, workspaces: [{ id: "w", tabs: [{ id: "t", root, zoomed: panes[0] }] }] }, version: 1 });
  }
  return core;
}

/** Two agents side by side in one tab, neither with a read turn yet. */
export function agentPair(): FakeHcCore {
  const core = oneTab(2);
  for (const terminal of ["t1", "t2"]) core.reportStatus(terminal, { state: "idle", app: "claude" });
  return core;
}

/** One pane in workspace a (t1) and, in workspace b, t2 beside t3 with the zoom on t2; t3's agent needs the user. */
export function zoomedElsewhere(): FakeHcCore {
  const core = new FakeHcCore();
  place(core, { space: "a", spaceName: "a", tab: "atab", tabName: "atab" }, "a\r\n");
  for (const n of [0, 1]) place(core, { space: "b", spaceName: "b", tab: "btab", tabName: "btab" }, `b ${n}\r\n`);
  core.reportStatus("t3", { state: "blocked", app: "claude" });
  const beside = { split: "right", ratio: 0.5, first: { leaf: "t2" }, second: { leaf: "t3" } };
  core.docs.set(OVIS_LAYOUT_DOC, { value: { schema: 1, workspaces: [{ id: "a", tabs: [{ id: "atab", root: { leaf: "t1" }, zoomed: null }] }, { id: "b", tabs: [{ id: "btab", root: beside, zoomed: "t2" }] }] }, version: 1 });
  return core;
}

/** The agent in `terminal` works, then rests: its turn ends. */
export async function endTurn(run: Run, terminal: string): Promise<void> {
  run.core.reportStatus(terminal, { state: "working", app: "claude" });
  run.core.reportStatus(terminal, { state: "idle", app: "claude" });
  await run.advance(20);
}

/** Each terminal's `herdr.seen` as any client of the core reads it (null: no label). */
export async function seenLabels(run: Run): Promise<Record<string, string | null>> {
  const client = new HcConnection(() => run.core.transport());
  try {
    const { terminals } = await client.call("terminal.list", { all: true });
    return Object.fromEntries(terminals.map((terminal) => [terminal.address, terminal.labels?.["herdr.seen"] ?? null]));
  } finally {
    client.close();
  }
}

export const channelOf = (run: Run, terminal: string): number => run.core.viewers(terminal).at(-1)!.channel;
/** every byte the screen sent a terminal's program, as hex, read from the fake's log: kept after the terminal is removed */
export const sentTo = (run: Run, terminal: string): string => Buffer.concat(run.core.log.flatMap((entry) =>
  entry.what === "frame" && entry.from === "viewer" && entry.terminal === terminal && (entry.kind === FRAME_DATA || entry.kind === FRAME_AUTOMATIC_INPUT) ? [entry.payload] : [])).toString("hex");


/** what the screen sent each terminal's program, by terminal, for every terminal it sent anything (one a split or a new
 * tab made too), so a destination outside the fixture's own terminals is seen */
export const received = (run: Run): Record<string, string> => Object.fromEntries([...new Set(run.core.log.flatMap((entry) =>
  entry.what === "frame" && entry.from === "viewer" && (entry.kind === FRAME_DATA || entry.kind === FRAME_AUTOMATIC_INPUT) && entry.terminal !== null ? [entry.terminal] : []))].sort().map((terminal) => [terminal, sentTo(run, terminal)]));
/** each read once the screen settled from the one before: the core answers a write, then tells of what it did, and the
 * screen draws it over its own clock; a read after the instant a pane went live */
export async function settled(run: Run): Promise<void> {
  await run.advance(200);
  await run.settle();
  // and every shown pane has its picture, with no attach again still due (a pane a zoom uncovered at another rectangle
  // attaches again at it REATTACH_SETTLE_MS later, unless typing took the terminal first), within a bound
  const drawn = () => !run.loop.panes.deadlines().has(REATTACH_DEADLINE) &&
    run.loop.panes.views().filter((view) => !view.covered).every((view) => view.state.kind !== "Opening" && view.state.kind !== "Painting");
  for (let waited = 0; !drawn() && waited < 2_000; waited += FRAME_PASS_MS) {
    await run.advance(FRAME_PASS_MS);
    await run.settle();
  }
  expect(drawn()).toBe(true);
  await run.advance(FRAME_PASS_MS);
  await run.settle();
  await run.advance(1);
}
/** what the screen copied to the host's clipboard (OSC 52), in order */
export const clipsOf = (run: Run): string[] => [...run.host.output().matchAll(new RegExp(String.raw`\x1b\]52;c;([A-Za-z0-9+/=]+)\x1b\\`, "g"))].map((match) => Buffer.from(match[1]!, "base64").toString());
export const framesOf = (run: Run, kind: number, from = 0) => run.sent.slice(from).filter((frame) => frame.kind === kind && frame.channel !== 0);
export const megabyte = (fill: string) => fill.repeat(1024 * 1024 / fill.length);

export async function resetRuns(): Promise<void> {
  for (const run of runs.splice(0)) await run.close();
}
