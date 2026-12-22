import { describe, expect, it } from "bun:test";
import type { OmoForegroundSession } from "../agents/omo/omo.ts";
import type { PendingIdentity } from "../panes/pending-input.ts";
import { hasVerifiedOmoPin, omoRequiresLivePin, omoSwitchedFrom, omoUnpinned, ownsOmoPin, otherReaderBeside } from "./omo-target.ts";

const pinned = (extra: Partial<PendingIdentity> = {}): PendingIdentity =>
  ({ agent: "omo", terminalId: "t", session: null, processPid: 42, processBirth: 1_000, omoSession: "A", omoSessionHeld: true, ...extra });
const held = (extra: Partial<Extract<OmoForegroundSession, { state: "held" }>> = {}): OmoForegroundSession =>
  ({ state: "held", pid: 42, started: 1_000, sessionId: "A", agentDir: "/a", ...extra });
const livePinned = process.platform !== "win32";

describe("ownsOmoPin", () => {
  it("holds while the same process holds the pinned session", () => {
    expect(ownsOmoPin(held(), pinned(), 42)).toBe(true);
  });
  it.each<[string, OmoForegroundSession]>([
    ["another session", held({ sessionId: "B" })],
    ["another process", held({ pid: 43 })],
    ["a holder whose start cannot be read", held({ started: null })],
    ["a holder started at another time", held({ started: 5_000 })],
    ["an ambiguous holder", { state: "ambiguous", pid: 42, started: 1_000 }],
    ["no holder", { state: "none" }],
  ])("refuses %s", (_, live) => {
    expect(ownsOmoPin(live, pinned(), 42)).toBe(false);
  });
  it("leaves the process and its start unchecked where the message knows neither", () => {
    expect(ownsOmoPin(held({ pid: 43, started: 5_000 }), pinned({ processPid: null, processBirth: null }), null)).toBe(true);
    expect(ownsOmoPin(held({ pid: 43 }), pinned(), undefined)).toBe(true);
  });
});

describe("the live pin", () => {
  it("is needed by OmO only, and not on Windows", () => {
    expect(omoRequiresLivePin("omo")).toBe(livePinned);
    for (const agent of ["claude", "codex", "gjc", null, undefined]) expect(omoRequiresLivePin(agent)).toBe(false);
  });
  it("counts only a session read from a live holder record", () => {
    expect(hasVerifiedOmoPin(pinned())).toBe(true);
    expect(hasVerifiedOmoPin(pinned({ omoSessionHeld: undefined }))).toBe(false);
    expect(hasVerifiedOmoPin(pinned({ omoSession: null }))).toBe(false);
  });
  it("holds an OmO message that needs a live pin and has none", () => {
    expect(omoUnpinned(pinned({ omoSessionHeld: undefined }))).toBe(livePinned);
    expect(omoUnpinned(pinned())).toBe(false);
    expect(omoUnpinned(pinned({ agent: "claude", omoSessionHeld: undefined }))).toBe(false);
  });
});

describe("omoSwitchedFrom", () => {
  it("is a switch only when a session was shown and another one is read", () => {
    expect(omoSwitchedFrom(null, { omoSession: "B" })).toBe(false);
    expect(omoSwitchedFrom("A", { omoSession: "A" })).toBe(false);
    expect(omoSwitchedFrom("A", { omoSession: "B" })).toBe(true);
    expect(omoSwitchedFrom("A", { omoSession: null })).toBe(true);
    expect(omoSwitchedFrom("A", {})).toBe(true);
  });
});

describe.skipIf(process.platform === "win32")("another program that may take an OmO's keys (#7020)", () => {
  it("is an agent's program a person started, and not one the OmO started itself", async () => {
    const child = Bun.spawn(["sleep", "60"], { stdin: "ignore", stdout: "ignore" });
    const beside = { pid: child.pid, name: "codex", argv: ["codex"] };
    try {
      expect(otherReaderBeside(process.pid, [{ pid: process.pid, argv: ["omo"] }, beside])).toBeFalse();
      expect(otherReaderBeside(2 ** 22 + 1, [{ pid: 2 ** 22 + 1, argv: ["omo"] }, beside])).toBeTrue();
    } finally {
      child.kill();
      await child.exited;
    }
  });

  it.each<[string, string[], boolean]>([
    ["a Claude another program feeds", ["claude", "--input-format", "stream-json"], false],
    ["a Claude that reads the terminal", ["claude"], true],
    ["a Claude whose command line cannot be read", [], true],
    ["a Claude that prints, not started by the OmO", ["claude", "-p", "hi"], true],
    ["a Claude MCP server, not started by the OmO", ["claude", "mcp", "serve"], true],
    ["a shell tool", ["bash", "-c", "ls"], false],
  ])("%s", (_what, argv, expected) => {
    const name = argv[0] === "bash" ? "bash" : "claude";
    expect(otherReaderBeside(process.pid, [{ pid: 2 ** 22 + 2, name, argv }])).toBe(expected);
  });

  it.each<[string[], boolean]>([
    [["omo"], false], [["/opt/team-ai/bin/run", "--profile", "work"], false],
    [["bash"], true], [["-zsh"], true], [["/bin/sh", "-i"], true], [["pi"], true], [["codex"], true], [[], true],
  ])("the holder's own PID running %j", (argv, expected) => {
    expect(otherReaderBeside(2 ** 22 + 1, [{ pid: 2 ** 22 + 1, argv }])).toBe(expected);
  });
});
