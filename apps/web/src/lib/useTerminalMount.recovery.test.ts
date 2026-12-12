import { describe, expect, it } from "bun:test";
import { PANE, terminalMountHarness } from "./useTerminalMount.fixture.ts";

describe("useTerminalMount output recovery", () => {
  const { mountTerminal } = terminalMountHarness();

  async function mountPane() {
    let ready = false;
    let target: string | undefined;
    const mounted = await mountTerminal({ deps: {
      setOutputReady: (next) => { ready = typeof next === "function" ? next(ready) : next; },
      setParsedTarget: (next) => { target = typeof next === "function" ? next(target) : next; },
    } });
    const { deps, ws, term } = mounted;
    const replay = async () => {
      ws.receive({ type: "pty-data", pane_id: PANE, data: "screen", replay: true });
      await new Promise<void>((resolve) => term.write("", resolve));
    };
    const expectCurrent = (current: boolean) => {
      expect(ready).toBe(current);
      expect(target).toBe(current ? deps.outputTargetRef.current : undefined);
    };
    await mounted.receivePty("original");
    expectCurrent(true);
    return { ...mounted, replay, expectCurrent };
  }

  it("parses a masked prompt queued during recovery without counting it as output after input-ready", async () => {
    const { ws, term, deps, expectCurrent, receivePty } = await mountPane();
    ws.receive({ type: "input-ready", pane_id: PANE, ready: false });
    expectCurrent(false);
    ws.receive({ type: "pty-data", pane_id: PANE, data: "\r\nPassword: " });
    ws.receive({ type: "input-ready", pane_id: PANE });
    await new Promise<void>((resolve) => term.write("", resolve));
    expect(deps.secretRef.current).not.toBeNull();
    expectCurrent(false);
    await receivePty("new output");
    expectCurrent(true);
  });

  it("keeps the replay promised by output-recovering stale even if the same pane retired before it arrived", async () => {
    const { ws, deps, replay, expectCurrent } = await mountPane();
    ws.receive({ type: "output-recovering", pane_id: PANE });
    deps.retireOutputRef.current();
    await replay();
    expectCurrent(false);
    await replay();
    expectCurrent(true);
  });

  it("accepts an unannounced replay only after rejoining the same pane", async () => {
    const { ws, deps, replay, expectCurrent } = await mountPane();
    ws.receive({ type: "input-ready", pane_id: PANE, ready: false });
    await replay();
    expectCurrent(false);
    deps.retireOutputRef.current();
    await replay();
    expectCurrent(true);
  });

  it("waits for new output after another recovery notice on rejoin", async () => {
    const { ws, deps, replay, expectCurrent, receivePty } = await mountPane();
    ws.receive({ type: "input-ready", pane_id: PANE, ready: false });
    deps.retireOutputRef.current();
    ws.receive({ type: "output-recovering", pane_id: PANE });
    await replay();
    await replay();
    expectCurrent(false);
    ws.receive({ type: "input-ready", pane_id: PANE, ready: true });
    expectCurrent(false);
    await receivePty("new stream");
    expectCurrent(true);
  });

  it("forgets recovery when leaving the pane", async () => {
    const { ws, deps, receivePty, expectCurrent } = await mountPane();
    ws.receive({ type: "output-recovering", pane_id: PANE });
    deps.paneRef.current = null;
    deps.retireOutputRef.current();
    deps.paneRef.current = PANE;
    await receivePty("fresh attach");
    expectCurrent(true);
  });
});
