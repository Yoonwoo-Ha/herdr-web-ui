import { expect, it } from "bun:test";
import { knownMachineActions, MACHINE_ACTIONS, machinePath } from "./machines.ts";

it("scopes a suffix to the selected PC, its own machines/... routes too, and leaves an explicit /api/machines path to this PC", () => {
  expect(machinePath("pc", "machines/relay/account/check")).toBe("/api/machines/pc/machines/relay/account/check");
  expect(machinePath("pc", "pane/read")).toBe("/api/machines/pc/pane/read");
  expect(machinePath("pc", "/api/session")).toBe("/api/machines/pc/session");
  expect(machinePath("pc", "/api/machines?x=1")).toBe("/api/machines?x=1");
  expect(machinePath("a b", "pane/read")).toBe("/api/machines/a%20b/pane/read");
  expect(machinePath("local", "machines")).toBe("/api/machines");
  expect(machinePath("local", "pane/read")).toBe("/api/pane/read");
});

it("takes an empty list of actions as a client that named none, which words 0.5.15's actions", () => {
  const legacy = MACHINE_ACTIONS.filter((action) => action !== "tailscale_check");
  for (const named of [undefined, null, "", [], 7]) expect([...knownMachineActions(named)]).toEqual(legacy);
  expect([...knownMachineActions("connect,tailscale_check,nope")]).toEqual(["connect", "tailscale_check"]);
  expect([...knownMachineActions(["tailscale_check", 1])]).toEqual(["tailscale_check"]);
});
