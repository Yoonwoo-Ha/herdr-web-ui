import { beforeEach, expect, it } from "bun:test";
import { MACHINE_ACTIONS_QUERY, type Machine } from "../../shared/machines.ts";
import type { EventSourceLike } from "./transport.ts";
import { keepStreamOrReads } from "./rosterFeed.ts";

const desk = (name = "Desk"): Machine => ({ id: "local", name, kind: "local", enabled: true, state: "connected", error: null, snapshot: null });

interface Read { readonly path: string; answer(response: Response): Promise<void> }

let source: EventSourceLike & { readyState: number };
let reads: Read[];
let said: string[];
let rosters: string[][];
let tick: (() => void) | null;
let stop: () => void;
let streams: number;
let polling: boolean[];

const start = (use?: "sse" | "poll"): void => {
  source = { readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener: () => {}, close: () => {} };
  reads = []; said = []; rosters = []; tick = null; streams = 0; polling = [];
  let told: () => void = () => {};
  stop = keepStreamOrReads({
    openEventSource: () => { streams += 1; return source; },
    // each read waits for the test's answer, and the answer returns once the feed has acted on it
    fetch: (input) => new Promise<Response>((resolve) => {
      reads.push({ path: String(input), answer: (response) => new Promise<void>((acted) => { told = acted; resolve(response); setTimeout(() => told(), 0); }) });
    }),
  }, {
    opened: () => { said.push("opened"); }, lost: () => { said.push("lost"); }, closed: () => { said.push("closed"); },
    message: (event) => { rosters.push((JSON.parse(event.data) as { machines: Machine[] }).machines.map((machine) => machine.name)); told(); },
    polling: (on) => { polling.push(on); },
  }, use, 5_000, (run) => { tick = run; return () => { tick = null; }; });
};

beforeEach(() => { start(); });

const refuse = (): void => { source.readyState = 2; source.onerror?.(new Event("error")); };
const open = (): void => { source.readyState = 1; source.onopen?.(new Event("open")); };
const roster = (name: string): Response => Response.json({ machines: [desk(name)] });
const localOnly = (): Response => Response.json({ error: { code: "local_only" } }, { status: 403 });

it("says the row is fed by reads from the first read that works until the stream opens, or a read fails", async () => {
  refuse();
  await reads[0]!.answer(roster("Desk"));
  expect(polling).toEqual([true]);
  tick!();
  await reads[1]!.answer(localOnly());
  expect(polling).toEqual([true, false]);
  tick!();
  await reads[2]!.answer(roster("Desk"));
  open();
  expect(polling).toEqual([true, false, true, false]);
  stop();
  expect(polling).toEqual([true, false, true, false]);
});

it("reads the roster of a PC that refuses its event stream (an account-joined device's local_only), until the stream opens", async () => {
  refuse();
  expect(reads.map((read) => read.path)).toEqual([`/api/machines?compact_agents=1&${MACHINE_ACTIONS_QUERY}`]);
  await reads[0]!.answer(roster("Desk"));
  expect(said).toEqual(["closed", "opened"]);
  expect(rosters).toEqual([["Desk"]]);
  tick!();
  await reads[1]!.answer(roster("Desk 2"));
  expect(rosters).toEqual([["Desk"], ["Desk 2"]]);
  open();
  expect(tick).toBeNull();
  expect(said).toEqual(["closed", "opened", "opened"]);
  stop();
});

it("tells the row its roster is lost when a read that worked is refused, and opened again when one works", async () => {
  refuse();
  await reads[0]!.answer(roster("Desk"));
  tick!();
  await reads[1]!.answer(localOnly());
  expect(said).toEqual(["closed", "opened", "lost"]);
  tick!();
  await reads[2]!.answer(roster("Desk"));
  expect(said).toEqual(["closed", "opened", "lost", "opened"]);
  stop();
});

it("reads the roster at once and every five seconds, never asking for the stream, when the PC said to poll (use: poll)", async () => {
  stop();
  start("poll");
  expect(streams).toBe(0);
  expect(reads.map((read) => read.path)).toEqual([`/api/machines?compact_agents=1&${MACHINE_ACTIONS_QUERY}`]);
  await reads[0]!.answer(roster("Desk"));
  expect(said).toEqual(["opened"]);
  tick!();
  await reads[1]!.answer(roster("Desk 2"));
  expect(rosters).toEqual([["Desk"], ["Desk 2"]]);
  stop();
  expect(tick).toBeNull();
  expect(streams).toBe(0);
});

it("drops a read answered after the stream opened, though the stream was refused again since, or after the row stopped", async () => {
  refuse();
  open();
  refuse();
  expect(reads.length).toBe(2);
  await reads[0]!.answer(roster("Before the stream opened"));
  expect(rosters).toEqual([]);
  await reads[1]!.answer(roster("Desk"));
  expect(rosters).toEqual([["Desk"]]);
  tick!();
  stop();
  expect(tick).toBeNull();
  await reads[2]!.answer(roster("After stop"));
  expect(rosters).toEqual([["Desk"]]);
});
