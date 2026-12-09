import { expect, it } from "bun:test";
import { knownMachineActions, MACHINE_ACTIONS } from "./machines.ts";

it("takes an empty list of actions as a client that named none, which words 0.5.15's actions", () => {
  const legacy = MACHINE_ACTIONS.filter((action) => action !== "tailscale_check");
  for (const named of [undefined, null, "", [], 7]) expect([...knownMachineActions(named)]).toEqual(legacy);
  expect([...knownMachineActions("connect,tailscale_check,nope")]).toEqual(["connect", "tailscale_check"]);
  expect([...knownMachineActions(["tailscale_check", 1])]).toEqual(["tailscale_check"]);
});
