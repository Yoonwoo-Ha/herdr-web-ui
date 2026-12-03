import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act, createElement, useRef } from "react";
import { windowPcId, type Machine } from "../../shared/machines.ts";
import type { AppLink, CreateDraft, LinkNote } from "./deepLink.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { useMachineGone, WINDOW_PC_BACK_MS } from "./useSelection.ts";

const local: Machine = { id: "local", name: "This PC", kind: "local", enabled: true, state: "connected", error: null, snapshot: null };
const windowPc: Machine = { id: windowPcId("desk"), name: "Desk", kind: "relay", enabled: true, state: "connected", error: null, snapshot: null, view_only: true, own_window_drives: true };
const watchedWindowPc: Machine = { ...windowPc, id: windowPcId("studio"), own_window_drives: undefined };
const pairedPc: Machine = { id: "paired-desk", name: "Desk", kind: "relay", enabled: true, state: "connected", error: null, snapshot: null };

let page: Page;
let hidden = false;
let now = 0;
let picked: string[];
let notes: (LinkNote | "copied" | null)[];
let rosters = 0;
const backTimers: { ms: number; run: () => void }[] = [];
const restores: (() => void)[] = [];

beforeEach(() => {
  page = openPage();
  hidden = false;
  now = 1_000_000;
  picked = [];
  notes = [];
  rosters = 0;
  backTimers.length = 0;
  const doc = page.window.document;
  Object.defineProperty(doc, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
  // the clock and the wait for a window's PC to come back move when the test says; every other timer runs as it would
  const original = globalThis.setTimeout;
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms === undefined || ms <= 0 || ms > WINDOW_PC_BACK_MS) return original(callback, ms, ...rest);
    backTimers.push({ ms, run: callback });
    return original(() => {}, 0);
  }) as typeof setTimeout);
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  restores.push(() => timers.mockRestore(), () => clock.mockRestore());
});
afterEach(async () => {
  for (const restore of restores.splice(0)) restore();
  await page.close();
});

function Probe({ machines, selected, link, tick }: { machines: Machine[]; selected: string; link: AppLink | null; tick: number }) {
  const pendingLink = useRef<AppLink | null>(link);
  const pendingFile = useRef<string | null>(null);
  const pendingCreate = useRef<CreateDraft | null>(null);
  const selectedMachineRef = useRef(selected);
  const linkSince = useRef(0);
  const selectionSince = useRef(0);
  const rosterSeq = useRef(0);
  rosterSeq.current = tick;
  const selectTargetRef = useRef((machineId: string) => { picked.push(machineId); });
  useMachineGone({ machines, pendingLink, pendingFile, pendingCreate, selectedMachineRef, linkSince, selectionSince, rosterSeq,
    setLinkLanded: () => {}, setHeaderNote: (note) => { notes.push(typeof note === "function" ? null : note); }, selectTargetRef, rosterTick: tick, linkTick: 0 });
  return null;
}

const roster = (machines: Machine[], selected: string, link: AppLink | null = null) =>
  page.render(createElement(Probe, { machines, selected, link, tick: ++rosters }));
const show = (next: boolean) => act(async () => {
  hidden = !next;
  page.window.document.dispatchEvent(new page.window.Event("visibilitychange"));
});
const waitRunsOut = () => act(async () => {
  const wait = backTimers.at(-1);
  if (!wait) return;
  now += wait.ms;
  wait.run();
});

it("keeps the pane of a PC the window opened selected while that PC is away, and it shows again under the same id", async () => {
  await roster([local, windowPc], windowPc.id);
  await show(false);
  // the window was away long enough for its server to drop the PC (desktopPcs.ts AWAY_KEEP_MS)
  await roster([local], windowPc.id);
  await show(true);
  expect([picked, notes]).toEqual([[], []]);
  await roster([local, windowPc], windowPc.id);
  await waitRunsOut();
  expect([picked, notes]).toEqual([[], []]);
});

it("waits for a PC the window opened only to watch, and for a link to the window's PC, as for a driven one", async () => {
  await roster([local, watchedWindowPc], watchedWindowPc.id);
  await roster([local], watchedWindowPc.id);
  expect(picked).toEqual([]);
  const link: AppLink = { machine: windowPc.id, workspace: null, pane: "w1:p1", view: null, settings: null };
  await roster([local], "local", link);
  expect([picked, notes]).toEqual([[], []]);
});

it("moves to this PC with the missing-PC note when the window's PC is not back in time once the page shows", async () => {
  await roster([local, windowPc], windowPc.id);
  await roster([local], windowPc.id);
  expect(backTimers.at(-1)?.ms).toBe(WINDOW_PC_BACK_MS);
  // hiding and showing the window again gives the PC no new wait
  now += WINDOW_PC_BACK_MS - 500;
  await show(false);
  await show(true);
  expect(backTimers.at(-1)?.ms).toBe(500);
  expect(picked).toEqual([]);
  await waitRunsOut();
  expect([picked, notes]).toEqual([["local"], ["machine-missing"]]);
});

it("moves to this PC at once when a PC this window did not open leaves the roster", async () => {
  await roster([local, pairedPc], pairedPc.id);
  await roster([local], pairedPc.id);
  expect([picked, notes]).toEqual([["local"], ["machine-missing"]]);
});
