import { afterEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "./page.fixture.ts";
import {
  HIDDEN_MACHINES_KEY,
  parseHiddenMachines,
  readHiddenMachines,
  setHiddenMachines,
  subscribeHiddenMachines,
} from "./hiddenMachines.ts";
import {
  MACHINE_ORDER_KEY,
  machineOrderKey,
  parseMachineOrder,
  readMachineOrder,
  setMachineOrder,
  subscribeMachineOrder,
} from "./machineOrder.ts";
import {
  ALERT_FILTERS_KEY,
  alertFiltersChanged,
  parseAlertFilters,
  readAlertFilters,
  useAlertFilters,
  updateAlertFilters,
  withAlertFilters,
} from "../../../../next/bridge/lib/alertFilters.ts";

let page: Page | null = null;

afterEach(async () => {
  await page?.close();
  page = null;
});

describe("hidden machines", () => {
  it("parses only unique, bounded ids and keeps a local edit", async () => {
    expect(parseHiddenMachines(JSON.stringify(["pc-1", "pc-1", "", 3]))).toEqual(["pc-1"]);
    page = openPage();
    page.window.localStorage.setItem(HIDDEN_MACHINES_KEY, JSON.stringify(["pc-1"]));
    expect(readHiddenMachines()).toEqual(["pc-1"]);
    setHiddenMachines(["pc-2"]);
    expect(readHiddenMachines()).toEqual(["pc-2"]);
  });

  it("notifies listeners for an edit and a storage event", async () => {
    page = openPage();
    let changes = 0;
    const remove = subscribeHiddenMachines(() => { changes += 1; });
    setHiddenMachines(["pc-1"]);
    page.window.dispatchEvent(new page.window.StorageEvent("storage", { key: HIDDEN_MACHINES_KEY }));
    remove();
    expect(changes).toBe(2);
  });
});

describe("machine order", () => {
  it("parses and stores a unique bounded order", async () => {
    expect(parseMachineOrder(JSON.stringify(["pc-1", "pc-1", "", false]))).toEqual(["pc-1"]);
    page = openPage("http://localhost/");
    page.window.localStorage.setItem(MACHINE_ORDER_KEY, JSON.stringify(["pc-1"]));
    expect(readMachineOrder()).toEqual(["pc-1"]);
    setMachineOrder(["pc-2", "pc-2"]);
    expect(readMachineOrder()).toEqual(["pc-2"]);
  });

  it("separates relay pages by server id", () => {
    expect(machineOrderKey({ relayShell: false, pathname: "/" })).toBe(MACHINE_ORDER_KEY);
    const server = "a".repeat(32);
    expect(machineOrderKey({ relayShell: true, pathname: `/s/${server}/` })).toBe(`${MACHINE_ORDER_KEY}:${server}`);
  });

  it("notifies listeners for an edit and a storage event", async () => {
    page = openPage();
    let changes = 0;
    const remove = subscribeMachineOrder(() => { changes += 1; });
    setMachineOrder(["pc-1"]);
    page.window.dispatchEvent(new page.window.StorageEvent("storage", { key: MACHINE_ORDER_KEY }));
    remove();
    expect(changes).toBe(2);
  });
});

describe("alert filters", () => {
  it("parses valid flags and rejects malformed stored data", () => {
    expect(parseAlertFilters(JSON.stringify({ permission: true, error: false, pcsOff: ["pc-1"] }))).toEqual({ permission: true, error: false, pcsOff: ["pc-1"] });
    expect(parseAlertFilters(JSON.stringify({ workers: true, pcsOff: [] }))).toEqual({ workers: true, pcsOff: [] });
    expect(parseAlertFilters(JSON.stringify({ workers: "yes" }))).toEqual({ pcsOff: [] });
    expect(parseAlertFilters("not json")).toEqual({ pcsOff: [] });
  });

  it("sends the choice of a task for another agent only where one was made, and counts it as changed only while on", () => {
    const prefs = { input: true, done: "long" } as const;
    expect(withAlertFilters(prefs, { pcsOff: [] })).toEqual({ ...prefs, error: true });
    expect(withAlertFilters(prefs, { workers: true, pcsOff: [] })).toEqual({ ...prefs, error: true, workers: true });
    expect([true, false, undefined].map((workers) => alertFiltersChanged({ workers, pcsOff: [] }, true))).toEqual([1, 0, 0]);
  });

  it("patches the local filters and notifies listeners", async () => {
    page = openPage();
    let current!: ReturnType<typeof useAlertFilters>;
    await page.render(createElement(() => { current = useAlertFilters(); return null; }));
    await act(async () => { updateAlertFilters({ permission: false }); });
    expect(page.window.localStorage.getItem(ALERT_FILTERS_KEY)).toContain('"permission":false');
    expect(readAlertFilters()).toEqual({ permission: false, pcsOff: [] });
    expect(current).toEqual({ permission: false, pcsOff: [] });
    await act(async () => { page!.window.dispatchEvent(new page!.window.StorageEvent("storage", { key: ALERT_FILTERS_KEY })); });
  });
});
