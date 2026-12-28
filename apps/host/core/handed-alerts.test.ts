import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import * as herdr from "../herdr/client.ts";
import * as collector from "../herdr-host/collector.ts";
import { createServer } from "../index.ts";
import * as served from "../runtime/capabilities.ts";
import { BrowserControls } from "../services/browser/browser-control.ts";
import { startFakePushService, type FakePushService } from "../services/notify/push.fake.ts";

/**
 * A whole server on a runtime of one agent, which has handed a web page over to its person and is itself at rest: what a
 * phone hears of it. Both runtimes hand the collector the same events.
 */
const AGENT = "w1:p1";
/** whether the agent waits for its person in a page (browser-control.ts `askedBy`) */
let handed = false;
let row: { pane_id: string; workspace_id: string; tab_id: string; terminal_id: string; agent: string; agent_status: AgentStatus; terminal_title: string; focused: boolean; revision: number };
let handlers: collector.StatusCollectorHandlers;
let stubs: { mockRestore(): void }[];
let stateDir: string;
let phone: FakePushService;
let app: ReturnType<typeof createServer>;
const snapshot = () => ({ agents: [], layouts: [], panes: [{ ...row }], protocol: 1, tabs: [], version: "test", workspaces: [] });

beforeEach(async () => {
  row = { pane_id: AGENT, workspace_id: "w1", tab_id: "w1:t1", terminal_id: "term_1", agent: "claude", agent_status: "working", terminal_title: "Claude", focused: false, revision: 0 };
  stateDir = mkdtempSync(join(tmpdir(), "ovis-handed-"));
  handed = false;
  stubs = [
    spyOn(BrowserControls.prototype, "askedBy").mockImplementation(() => handed ? { at: 1, reason: "Sign in, please" } : undefined),
    spyOn(herdr, "sessionSnapshot").mockImplementation(async () => snapshot() as never),
    spyOn(herdr, "paneGet").mockImplementation(async () => ({ ...row }) as never),
    spyOn(herdr, "paneProcessInfo").mockResolvedValue(undefined),
    spyOn(herdr, "agentGet").mockRejectedValue(new herdr.HerdrError("agent_not_found", "none")),
    spyOn(collector, "startStatusCollector").mockImplementation((given) => {
      handlers = given;
      return { ready: Promise.resolve(), structureReady: Promise.resolve(), focusReady: Promise.resolve(), trackPane() {}, refresh() {}, stop() {} } as never;
    }),
  ];
  phone = await startFakePushService();
});
afterEach(async () => {
  await phone.stop();
  await app.stop();
  for (const stub of stubs) stub.mockRestore();
  rmSync(stateDir, { recursive: true, force: true });
});

/** A server on this state folder that has read its runtime. */
async function start() {
  app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", sidecar: false, tailscaleOwner: null, accountService: { url: "off" }, pushLoopbackHttp: true,
    alertTiming: { short: 0, long: 0, longTurn: 0 }, cardTimer: () => () => {} } as Parameters<typeof createServer>[0]);
  const { push, clientSnapshot, handedChanged } = app.context.services.core;
  await clientSnapshot();
  handlers.onBaseline(snapshot().panes as never, new Set(), Date.now(), new Map(), []);
  return {
    is: (...next: AgentStatus[]): void => { for (const status of next) { row.agent_status = status; handlers.onStatus(row.pane_id, status, "claude"); } },
    hands: (): void => { handed = true; handedChanged(row.pane_id, true); },
    takesBack: (): void => { handed = false; handedChanged(row.pane_id, false); },
    /** What the phone heard since the last look. */
    heard: async (): Promise<string[]> => { await push.settled(); return phone.received.splice(0).map(({ payload }) => `${payload.pane_id} ${payload.body}`); },
    subscribe: () => push.subscribe(phone.subscription, { input: true, done: "always" }),
  };
}
const ASKS = `${AGENT} waiting for your input`, FINISHED = `${AGENT} work finished`;

for (const runtime of ["herdr", "herdr-core"] as const) describe(runtime, () => {
  beforeEach(() => { stubs.push(spyOn(served, "capabilities").mockReturnValue(runtime === "herdr" ? served.HERDR : served.HERDR_CORE)); });

  it("tells a phone that the agent waits for its person, once, and not that it finished", async () => {
    const { is, hands, heard, subscribe } = await start();
    subscribe();
    hands();
    is("done");
    expect(await heard()).toEqual([ASKS]);
    is("idle");
    expect(await heard()).toEqual([]);
  });

  it("tells nothing when the page is given back, and the next finish as ever", async () => {
    const { is, hands, takesBack, heard, subscribe } = await start();
    subscribe();
    hands();
    is("done");
    expect(await heard()).toEqual([ASKS]);
    takesBack();
    expect(await heard()).toEqual([]);
    is("working", "done");
    expect(await heard()).toEqual([FINISHED]);
  });

  it("tells a prompt of the agent itself beside the page, as another question", async () => {
    const { is, hands, heard, subscribe } = await start();
    subscribe();
    hands();
    is("done");
    expect(await heard()).toEqual([ASKS]);
    is("working", "blocked");
    expect(await heard()).toEqual([ASKS]);
    is("blocked");
    expect(await heard()).toEqual([]);
    is("working", "done");
    expect(await heard()).toEqual([]);
  });

  it("shows the pages that the agent waits, until the page is given back", async () => {
    const { is, hands, takesBack } = await start();
    const shown = async () => (await app.context.services.core.clientSnapshot()).panes.map((pane) => pane.agent_status);
    is("done");
    hands();
    expect(await shown()).toEqual(["blocked"]);
    takesBack();
    expect(await shown()).toEqual(["done"]);
  });
});
