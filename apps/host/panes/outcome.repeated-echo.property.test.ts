import { expect, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { commandInvocations, commandOutcome, CommandReservations, type CommandSend } from "./outcome.ts";
import { paneCommands } from "./command-catalog.ts";
import { registry } from "../dialogs/registry.ts";
import recording from "../fixtures/hermes-results/status-repeat-120.json";

test("rowless intervening sends do not hide proven history from an identical repeated echo (#1804)", () => {
  const screen = recording.sends[4]?.sent.screen;
  if (screen === undefined) throw new Error("The recording is missing the identical repeating screen");
  const readers = registry.readersFor("hermes");
  const invocations = commandInvocations("hermes", "/status", paneCommands("hermes", null, "/nonexistent-home"));
  fc.assert(fc.property(fc.nat(1_000_000), fc.integer({ min: 20, max: 1000 }), (row, spacing) => {
    const ledger = new CommandReservations();
    const submit = (offset: number, top?: number): CommandSend => {
      const sent: CommandSend = {
        id: `send-${offset}`, at: offset * spacing, text: "/status", agent: "hermes", identity: "fixture",
        invocations, form: invocations[0]?.form ?? null, screen, ...(top === undefined ? {} : { top }),
      };
      ledger.add(sent, readers);
      return sent;
    };
    const observe = (sent: CommandSend, top: number, nextAt?: number) =>
      (sent.outcome = commandOutcome("pane", sent, { now: sent.at + 10, top, readers, screen, ...(nextAt === undefined ? {} : { nextAt }) }));
    const known = submit(0, row);
    expect(observe(known, row + 12).state).toBe("result-observed");
    const lost = submit(1);
    expect(observe(lost, row + 24).state).toBe("accepted");
    const next = submit(2, row + 24);
    observe(lost, row + 24, next.at);
    expect(observe(next, row + 36).state).toBe("result-observed");
  }));
});
