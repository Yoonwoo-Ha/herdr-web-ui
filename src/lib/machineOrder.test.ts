import { describe, expect, it } from "bun:test";
import { MACHINE_ORDER_KEY, MACHINE_ORDER_MAX, machineOrderDropped, machineOrderKey, machineOrderMoved, orderMachines, parseMachineOrder } from "./machineOrder.ts";

const pcs = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (machines: { id: string }[]) => machines.map((machine) => machine.id);

describe("the PC order kept on this device", () => {
  it("reads only a list of distinct names, and nothing from a damaged record", () => {
    expect(parseMachineOrder(null)).toEqual([]);
    expect(parseMachineOrder("{")).toEqual([]);
    expect(parseMachineOrder(JSON.stringify({ a: 1 }))).toEqual([]);
    expect(parseMachineOrder(JSON.stringify(["work", 3, "", "work", "local"]))).toEqual(["work", "local"]);
    expect(parseMachineOrder(JSON.stringify(Array.from({ length: MACHINE_ORDER_MAX + 50 }, (_, index) => `pc-${index}`)))).toHaveLength(MACHINE_ORDER_MAX);
  });

  it("keeps the roster's order when none is stored", () => {
    expect(ids(orderMachines(pcs("local", "work", "home"), []))).toEqual(["local", "work", "home"]);
  });

  it("draws the PCs in the stored order, and one added since after them", () => {
    expect(ids(orderMachines(pcs("local", "new", "work", "home"), ["home", "local", "work"]))).toEqual(["home", "local", "work", "new"]);
  });

  it("forgets nothing about a PC the roster no longer has, and draws only the roster's", () => {
    expect(ids(orderMachines(pcs("local", "work"), ["gone", "work", "local"]))).toEqual(["work", "local"]);
  });
});

describe("moving a PC one place", () => {
  it("swaps it with its neighbour among the PCs shown", () => {
    expect(machineOrderMoved(pcs("local", "work", "home"), [], pcs("local", "work", "home"), "home", -1)).toEqual(["local", "home", "work"]);
    expect(machineOrderMoved(pcs("local", "work", "home"), [], pcs("local", "work", "home"), "local", 1)).toEqual(["work", "local", "home"]);
  });

  it("does nothing at either end", () => {
    expect(machineOrderMoved(pcs("local", "work"), [], pcs("local", "work"), "local", -1)).toBeNull();
    expect(machineOrderMoved(pcs("local", "work"), [], pcs("local", "work"), "work", 1)).toBeNull();
  });

  it("steps over a hidden PC, which keeps its place among the others", () => {
    // "work" is hidden here: "home" moves past "local", the PC shown above it
    expect(machineOrderMoved(pcs("local", "work", "home"), [], pcs("local", "home"), "home", -1)).toEqual(["home", "local", "work"]);
  });
});

describe("dropping a PC on another", () => {
  it("places it before or after the PC it was dropped on", () => {
    expect(machineOrderDropped(pcs("a", "b", "c", "d"), [], "d", "b", "before")).toEqual(["a", "d", "b", "c"]);
    expect(machineOrderDropped(pcs("a", "b", "c", "d"), [], "a", "c", "after")).toEqual(["b", "c", "a", "d"]);
  });

  it("starts from the stored order", () => {
    expect(machineOrderDropped(pcs("a", "b", "c"), ["c", "b", "a"], "a", "c", "before")).toEqual(["a", "c", "b"]);
  });

  it("does nothing on itself, on a place it already has, or for a PC not in the roster", () => {
    expect(machineOrderDropped(pcs("a", "b"), [], "a", "a", "after")).toBeNull();
    expect(machineOrderDropped(pcs("a", "b"), [], "a", "b", "before")).toBeNull();
    expect(machineOrderDropped(pcs("a", "b"), [], "gone", "b", "after")).toBeNull();
  });

  it("keeps the place of a PC the order names that is away now", () => {
    expect(machineOrderDropped(pcs("a", "c", "d"), ["a", "off", "c", "d"], "d", "a", "before")).toEqual(["d", "a", "off", "c"]);
  });
});

describe("the key of the order", () => {
  it("is one of its own on each PC's hosted page, whose ids are that page's own", () => {
    const page = (server: string) => ({ relayShell: true, pathname: `/s/${server.repeat(32)}/` });
    expect(machineOrderKey(page("a"))).not.toBe(machineOrderKey(page("b")));
    expect(machineOrderKey({ relayShell: false, pathname: "/" })).toBe(MACHINE_ORDER_KEY);
  });
});
