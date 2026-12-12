import { describe, expect, it } from "bun:test";
import { act } from "react";
import { manualClock, TYPIST } from "./terminalInput/predict.test-support.ts";
import { sessionLeases } from "./terminalInput/typingLease.ts";
import type { HerdrSocket } from "./ws.ts";
import { PANE, terminalMountHarness } from "./useTerminalMount.fixture.ts";

const P2 = "w1:p2";

/** another pane's terminal on the same connection (a cached one PaneCanvas keeps mounted), its guess on screen until told */
function siblingPane(socket: HerdrSocket) {
  const waiting: ((() => void) | undefined)[] = [];
  const leases = sessionLeases(socket);
  const detach = leases.attach({ pane: () => P2, lose: (then) => { waiting.push(then); } });
  return { lease: leases.lease(P2), erased: () => { for (const then of waiting.splice(0)) then?.(); }, detach };
}

describe("typing drawn ahead of its echo under the PC's typing lease", () => {
  const { mountTerminal, flushRaf } = terminalMountHarness();

  /** a PC that grants the lease: "l" asked for it (that line given up), Enter drew a new prompt, "s" began the epoch there, "x" is drawn */
  async function leasedLine() {
    const clock = manualClock();
    const mounted = await mountTerminal({ deps: { predictiveEchoRef: { current: { mode: "always", underline: true } }, leaseTimers: clock.timers } });
    const { term, ws, host, receivePty } = mounted;
    const snapshot = { workspaces: [], panes: [], agents: [], layouts: [] };
    await act(async () => { ws.receive({ type: "snapshot", snapshot, features: ["input-receipt", "input-ledger", "typing-lease"] }); });
    const shown = () => [...host.querySelectorAll(".ghostty-predicted")].map((span) => span.textContent);
    const leaseFrames = () => ws.sent.filter((frame) => frame.type.startsWith("lease-"));
    await receivePty("\x1b[?2004h$ ");
    term.input("l");
    const asked = leaseFrames().at(-1);
    expect(asked).toEqual({ type: "lease-request", pane_id: PANE, id: expect.any(Number) });
    await act(async () => { ws.receive({ type: "lease-grant", pane_id: PANE, seq: 1, ttl_ms: 1_500, id: asked!.id }); });
    await receivePty("l");
    term.input("\r");
    await receivePty("\x1b[?2004l\r\n\x1b[?2004h$ ");
    term.input("s");
    flushRaf();
    expect(shown()).toEqual([]);
    await receivePty("s");
    term.input("x");
    flushRaf();
    expect(shown()).toEqual(["x"]);
    return { ...mounted, clock, shown, leaseFrames };
  }

  it("a revoke erases in the next frame, and the ack leaves only once that frame is drawn", async () => {
    const { ws, shown, leaseFrames } = await leasedLine();
    await act(async () => { ws.receive({ type: "lease-revoke", pane_id: PANE, seq: 1 }); });
    expect([shown(), leaseFrames().filter((frame) => frame.type === "lease-ack")]).toEqual([["x"], []]);
    flushRaf();
    expect([shown(), leaseFrames().at(-1)]).toEqual([[], { type: "lease-ack", pane_id: PANE, seq: 1 }]);
  });

  it("output stamped as another writer's ends the epoch as it arrives, though it echoes the guess, and the next key stays hidden", async () => {
    const { term, ws, shown } = await leasedLine();
    await act(async () => { ws.receive({ type: "pty-data", pane_id: PANE, data: "x", writes: { through: 9, foreign: true } }); });
    flushRaf();
    expect(shown()).toEqual([]);
    await new Promise<void>((resolve) => term.write("", resolve));
    term.input("y");
    flushRaf();
    expect(shown()).toEqual([]);
  });

  it("input this page sends outside its typing (an input row's Enter) ends the line though the lease holds", async () => {
    const { term, deps, shown } = await leasedLine();
    expect(deps.socketRef.current!.sendInput(PANE, "\r")).toBe(true);
    term.input("y");
    flushRaf();
    expect(shown()).toEqual([]);
  });

  it("another pane's grant on the same connection is that pane's: this terminal never gives it back", async () => {
    const { ws, deps, leaseFrames } = await leasedLine();
    const sibling = siblingPane(deps.socketRef.current!);
    sibling.lease.typing(TYPIST, true);
    const asked = leaseFrames().filter((frame) => frame.type === "lease-request" && frame.pane_id === P2).at(-1);
    expect(asked).toEqual({ type: "lease-request", pane_id: P2, id: expect.any(Number) });
    await act(async () => { ws.receive({ type: "lease-grant", pane_id: P2, seq: 3, ttl_ms: 1_500, id: asked!.id }); });
    expect([sibling.lease.held(), leaseFrames().filter((frame) => frame.type === "lease-release")]).toEqual([true, []]);
    sibling.detach();
  });

  it("another pane's revoke waits for that pane's erase: this terminal never acks it, and keeps its own guess", async () => {
    const { ws, deps, shown, leaseFrames } = await leasedLine();
    const sibling = siblingPane(deps.socketRef.current!);
    sibling.lease.typing(TYPIST, true);
    const asked = leaseFrames().filter((frame) => frame.type === "lease-request" && frame.pane_id === P2).at(-1);
    await act(async () => { ws.receive({ type: "lease-grant", pane_id: P2, seq: 3, ttl_ms: 1_500, id: asked?.id }); });
    await act(async () => { ws.receive({ type: "lease-revoke", pane_id: P2, seq: 3 }); });
    flushRaf();
    expect([shown(), leaseFrames().filter((frame) => frame.type === "lease-ack")]).toEqual([["x"], []]);
    sibling.erased();
    expect(leaseFrames().filter((frame) => frame.type === "lease-ack")).toEqual([{ type: "lease-ack", pane_id: P2, seq: 3 }]);
    sibling.detach();
  });

  it("output stamped unknown (no other writer recorded, the holder's own echo) ends nothing while the lease holds: the lease is the proof", async () => {
    const { term, ws, shown } = await leasedLine();
    await act(async () => { ws.receive({ type: "pty-data", pane_id: PANE, data: "x", writes: { through: 4, foreign: true, unknown: true } }); });
    await new Promise<void>((resolve) => term.write("", resolve));
    term.input("y");
    flushRaf();
    expect(shown()).toEqual(["y"]);
  });

  it("a replay (the attach's screen sent again) ends the epoch as it arrives, before it is parsed", async () => {
    const { ws, shown } = await leasedLine();
    await act(async () => { ws.receive({ type: "pty-data", pane_id: PANE, data: "x", replay: true, writes: { through: 4, foreign: true, unknown: true } }); });
    flushRaf();
    expect(shown()).toEqual([]);
  });

  it("a paint's pieces on an unchanged stream start no line, though a later piece turns bracketed paste on", async () => {
    const { term, ws, shown, receivePty } = await leasedLine();
    term.input("\r");
    for (const data of ["\x1b[?2004l\r\n", "\x1b[?2004h$ "]) {
      await act(async () => { ws.receive({ type: "pty-data", pane_id: PANE, data, paint: true, writes: { through: 4, foreign: true, unknown: true } }); });
      await new Promise<void>((resolve) => term.write("", resolve));
    }
    term.input("a");
    flushRaf();
    await receivePty("a");
    term.input("b");
    flushRaf();
    expect(shown()).toEqual([]);
  });

  it("a paint piece ends the epoch as it arrives", async () => {
    const { ws, shown } = await leasedLine();
    await act(async () => { ws.receive({ type: "pty-data", pane_id: PANE, data: "", paint: true, writes: { through: 4, foreign: true, unknown: true } }); });
    flushRaf();
    expect(shown()).toEqual([]);
  });

  // an attach restarting: the PC ends the lease (terminal-process.ts endPane), then takes input away
  for (const signal of [
    { type: "lease-end", pane_id: PANE, seq: 1, reason: "ended" },
    { type: "input-ready", pane_id: PANE, ready: false },
  ]) {
    it(`an attach restarting ends the epoch at its ${signal.type} signal`, async () => {
      const { ws, shown } = await leasedLine();
      await act(async () => { ws.receive(signal); });
      flushRaf();
      expect(shown()).toEqual([]);
    });
  }

  it("a write the PC never saw (hc-direct) that contradicts a guess is corrected by the frame that shows it, and nothing is typed for it", async () => {
    const { term, ws, shown } = await leasedLine();
    const typed = ws.sent.filter((frame) => frame.type === "input").length;
    await act(async () => { ws.receive({ type: "pty-data", pane_id: PANE, data: "Q", writes: { through: 4, foreign: true, unknown: true } }); });
    await new Promise<void>((resolve) => term.write("", resolve));
    flushRaf();
    expect([shown(), (term.element!.querySelectorAll(".ghostty-row")[1]?.textContent ?? "").trimEnd()]).toEqual([[], "$ sQ"]);
    expect(ws.sent.filter((frame) => frame.type === "input").length).toBe(typed);
  });

  it("a page frozen drops the lease: the next frame erases, and the lease goes back after it", async () => {
    const { shown, leaseFrames } = await leasedLine();
    document.dispatchEvent(new Event("freeze"));
    flushRaf();
    expect([shown(), leaseFrames().at(-1)]).toEqual([[], { type: "lease-release", pane_id: PANE, seq: 1 }]);
  });

  it("a lost connection drops the lease, and the next frame erases", async () => {
    const { ws, shown } = await leasedLine();
    await act(async () => { ws.lose(); });
    flushRaf();
    expect(shown()).toEqual([]);
  });

  it("the grant's time runs out at its use, though no timer ran", async () => {
    const { term, clock, shown } = await leasedLine();
    clock.skip(1_500);
    term.refresh();
    flushRaf();
    expect(shown()).toEqual([]);
  });

  it("a PC that grants no lease is asked for none", async () => {
    const { term, ws, receivePty } = await mountTerminal({ deps: { predictiveEchoRef: { current: { mode: "always", underline: true } } } });
    await receivePty("\x1b[?2004h$ ");
    term.input("l");
    await receivePty("l");
    term.input("s");
    flushRaf();
    expect(ws.sent.filter((frame) => frame.type.startsWith("lease-"))).toEqual([]);
  });
});
