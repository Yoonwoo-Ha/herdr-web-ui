import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { connectionData, type Client } from "../core/connections.ts";
import { createPendingDelivery } from "../core/pending.ts";
import { useStatusFixtures } from "../core/status.fake.ts";
import * as herdr from "../herdr/client.ts";
import * as runtimeCapabilities from "../runtime/capabilities.ts";
import { PermissionManager } from "../services/access/permission-manager.ts";
import type { Access } from "../services/access/access.ts";
import { localRoutes } from "./local-routes.ts";
import type { RouteRequest } from "./route-request.ts";

const { hub } = useStatusFixtures();
const READY = {
  attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true,
  claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 80,
};

function makeSessionRoute(
  path: string,
  access: Access,
  core: { clientSnapshot: () => Promise<SessionSnapshot>; passiveSnapshot: () => Promise<SessionSnapshot> },
): RouteRequest {
  const url = new URL(path, "http://127.0.0.1:17421");
  const request = new Request(url.toString(), { method: "GET" });
  const permissions = new PermissionManager(access, { loopback: true, forwarded: false, untilRefused: undefined });
  return {
    request,
    url,
    pathname: url.pathname,
    headers: new Headers(),
    ctx: {
      services: {
        options: {},
        identityOf: async () => ({ owner: null, tagged: false, soleLogin: null, dnsName: null, tailnetIp: null }),
        browserSnapshot: (snapshot: SessionSnapshot) => snapshot,
        core,
      },
    } as never,
    relayPeer: undefined,
    target: { kind: "host" },
    permissions,
    access,
    loopback: true,
    forwarded: false,
    funnel: false,
    requestHost: "127.0.0.1:17421",
    client: "127.0.0.1",
    pairedDevice: null, tailnetNode: null,
    requestIngress: () => "direct",
    ownWindow: permissions.ownWindow,
    joinViewer: { ownWindow: permissions.ownWindow, since: undefined },
    tailscaleControl: false,
    authenticated: true,
    profileRoster: false,
    engineRefusal: undefined,
    actor: null,
    readOnly: permissions.readOnly,
    loginOwner: permissions.loginOwner,
  };
}

describe("GET /api/session passive roster projection (A3-1)", () => {
  const spies: { mockRestore(): void }[] = [];
  afterEach(() => {
    for (const spy of spies.splice(0).reverse()) spy.mockRestore();
  });
  const ownerAccess: Access = { level: "full", via: "token", role: "drive" };
  const watchAccess: Access = { level: "full", via: "device", role: "watch" };

  /** A Letta pane seen working, with one message queued behind its turn, on the runtime `identify` names. */
  async function lettaQueued(identify: () => string | null) {
    const baseCaps = runtimeCapabilities.capabilities();
    spies.push(spyOn(runtimeCapabilities, "capabilities").mockReturnValue({ ...baseCaps, agents: "reported" }));

    const frames: { type: string; id?: number; ok?: boolean; pending?: { state: string } }[] = [];
    const client: Client = {
      data: connectionData({ readOnly: false, deviceId: undefined }),
      readyState: WebSocket.OPEN,
      getBufferedAmount: () => 0,
      send: (encoded: string) => { frames.push(JSON.parse(encoded) as typeof frames[number]); return 1; },
      close: () => {},
    };
    const dispatched: string[] = [];
    const firstDispatched = Promise.withResolvers<string>();
    let lane: Promise<unknown> = Promise.resolve();
    const serialize = <T>(_paneId: string, task: () => T | Promise<T>): Promise<T> => {
      const next = lane.catch(() => undefined).then(task);
      lane = next;
      return next;
    };

    let h!: ReturnType<typeof hub<Client, unknown>>;
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 },
      clients: new Set([client]),
      attachments: new Map(),
      serialize,
      lastTyped: new Map(),
      sight: () => ({ origin: null, pty: null, claim: null, windows: false, facts: () => READY, write: () => {} }) as never,
      submitText: (async () => { throw new Error("unexpected immediate submit"); }) as never,
      authorizeSocket: () => {},
      clientSnapshot: () => h.status.deliverySnapshot(),
      omo: { sessionOf: () => null },
      queueHeld: (paneId, fresh) => h.status.queueHeld(paneId, fresh),
      SUBMIT_DEADLINE_MS: 45_000,
      SUBMIT_DELAY_MS: 0,
      TYPED_SETTLE_MS: 0,
    });

    h = hub(undefined, delivery.pending as never, delivery.drainPending, identify);

    spies.push(
      spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as never),
      spyOn(herdr, "paneProcessInfo").mockResolvedValue({
        foreground_processes: [{ pid: 42, name: "letta", argv: ["letta"] }],
        shell_pid: 41,
      } as never),
      spyOn(herdr, "paneSendText").mockImplementation(async (_paneId, text) => {
        dispatched.push(text);
        firstDispatched.resolve(text);
      }),
      spyOn(herdr, "paneSendKeys").mockResolvedValue(undefined),
    );

    const lettaPane: HerdrPane = {
      pane_id: "w1:p1",
      terminal_id: "t1",
      workspace_id: "w1",
      tab_id: "w1:t1",
      agent: "letta",
      agent_status: "unknown",
      terminal_title: "⠋ Tutor",
      focused: true,
      revision: 1,
    };

    // 1. Hub observes the Letta pane working via its busy braille spinner title.
    h.herdrSays(lettaPane);
    const initial = await h.status.clientSnapshot();
    expect(initial.panes[0]?.agent_status).toBe("working");

    // 2. Queue a pending message behind the active Letta turn.
    await delivery.pendingFrames.submit(client, {
      type: "submit",
      id: 1,
      pane_id: "w1:p1",
      text: "queued letta prompt",
      payload: "queued letta prompt",
      delivery: "queue",
    });
    const submitResult = frames.find((frame) => frame.type === "submit-result" && frame.id === 1);
    expect(submitResult).toMatchObject({ ok: true, pending: { state: "queued" } });
    expect(dispatched).toEqual([]);
    const core = {
      clientSnapshot: () => h.status.clientSnapshot(),
      passiveSnapshot: () => h.status.passiveSnapshot(),
    };
    // the serialized delivery lane: a case that lets a delivery start awaits it before its mocks are restored
    const settled = () => lane;
    return { h, delivery, dispatched, firstDispatched, lettaPane, core, settled };
  }

  it("includes send targets only on the SDK's explicit passive request and leaves queued input alone", async () => {
    const { h, lettaPane, core, dispatched, delivery, settled } = await lettaQueued(() => "herdr-letta-targets");
    h.herdrSays({ ...lettaPane, terminal_title: "Tutor" });
    const read = async (path: string) => {
      const response = await localRoutes(makeSessionRoute(path, ownerAccess, core));
      if (!(response instanceof Response) || !response.ok) throw new Error(`Could not read ${path}`);
      return await response.json() as { targets?: Record<string, string>; refusals?: Record<string, unknown> };
    };
    // A Letta pane has no confirmed send target. Only the SDK request gets the empty maps.
    const { targets, refusals } = await read("/api/session/passive?targets=1");
    expect(targets).toEqual({});
    expect(refusals).toEqual({});
    for (const path of ["/api/session/passive", "/api/session?passive=1&targets=1"]) {
      const body = await read(path);
      expect(body).not.toHaveProperty("targets");
      expect(body).not.toHaveProperty("refusals");
    }
    await settled();
    expect(dispatched).toEqual([]);
    expect(delivery.pending.waiting("w1:p1")).toBe(true);
  });

  it("returns the SessionSnapshot roster on ?passive=1 and for watch callers without dispatching queued pane input on a Letta title ready transition", async () => {
    const { h, delivery, dispatched, firstDispatched, lettaPane, core, settled } = await lettaQueued(() => "herdr-letta-passive-test");

    // 3. Letta's title transitions from busy ("⠋ Tutor") to ready ("Tutor").
    h.herdrSays({ ...lettaPane, terminal_title: "Tutor" });

    // 4a. GET /api/session?passive=1 (as owner) returns the full SessionSnapshot shape and dispatches ZERO input.
    const passiveOwnerResponse = await localRoutes(makeSessionRoute("/api/session?passive=1", ownerAccess, core));
    expect(passiveOwnerResponse).toBeInstanceOf(Response);
    expect((passiveOwnerResponse as Response).status).toBe(200);
    const passiveOwnerBody = await (passiveOwnerResponse as Response).json() as { snapshot: SessionSnapshot };
    expect(passiveOwnerBody.snapshot.panes).toHaveLength(1);
    expect(passiveOwnerBody.snapshot.panes[0]).toMatchObject({ pane_id: "w1:p1", agent: "letta" });
    expect(typeof passiveOwnerBody.snapshot.finish_epoch).toBe("string");
    expect(typeof passiveOwnerBody.snapshot.herdr_lifetime).toBe("string");
    expect(Array.isArray(passiveOwnerBody.snapshot.workspaces)).toBe(true);
    expect(Array.isArray(passiveOwnerBody.snapshot.tabs)).toBe(true);
    expect(dispatched).toEqual([]);
    expect(delivery.pending.waiting("w1:p1")).toBe(true);

    // 4b. GET /api/session (as watch device, without ?passive=1) also stays strictly passive and dispatches ZERO input.
    const watchResponse = await localRoutes(makeSessionRoute("/api/session", watchAccess, core));
    expect(watchResponse).toBeInstanceOf(Response);
    expect((watchResponse as Response).status).toBe(200);
    const watchBody = await (watchResponse as Response).json() as { snapshot: SessionSnapshot };
    expect(watchBody.snapshot.panes).toHaveLength(1);
    expect(watchBody.snapshot.panes[0]).toMatchObject({ pane_id: "w1:p1", agent: "letta" });
    expect(typeof watchBody.snapshot.finish_epoch).toBe("string");
    expect(dispatched).toEqual([]);
    expect(delivery.pending.waiting("w1:p1")).toBe(true);

    // 5. Positive control: active GET /api/session (as owner, without ?passive=1) observes the Letta title transition and drains the queue.
    const activeOwnerResponse = await localRoutes(makeSessionRoute("/api/session", ownerAccess, core));
    expect(activeOwnerResponse).toBeInstanceOf(Response);
    expect((activeOwnerResponse as Response).status).toBe(200);
    expect(await firstDispatched.promise).toContain("queued letta prompt");
    expect(dispatched).toHaveLength(1);
    // the paste is out; the rest of that delivery (its reads and Enter) finishes under this case's mocks
    await settled();
  });

  it("leaves the queue to the active observer when a passive read is the first to see the runtime replaced", async () => {
    let identity = "herdr-before";
    const { delivery, dispatched, core } = await lettaQueued(() => identity);
    expect(delivery.pending.waiting("w1:p1")).toBe(true);

    // the terminal server is replaced; no active read has observed it yet
    identity = "herdr-after";
    const watched = await localRoutes(makeSessionRoute("/api/session", watchAccess, core)) as Response;
    expect(watched.status).toBe(200);
    const body = await watched.json() as { snapshot: SessionSnapshot };
    // the plain roster, with none of the replaced runtime's overlays
    expect(body.snapshot.panes[0]).toMatchObject({ pane_id: "w1:p1" });
    expect(body.snapshot.herdr_lifetime).toBeUndefined();
    // the read ran no reset: the message is still queued, nothing sent
    expect(delivery.pending.waiting("w1:p1")).toBe(true);
    expect(dispatched).toEqual([]);

    // the next active read observes the replacement and retires the old runtime's queue
    await core.clientSnapshot();
    expect(delivery.pending.waiting("w1:p1")).toBe(false);
    expect(dispatched).toEqual([]);
  });

  it("shows a wait herdr reports now over an older recorded working status, in panes and agents", async () => {
    const baseCaps = runtimeCapabilities.capabilities();
    spies.push(spyOn(runtimeCapabilities, "capabilities").mockReturnValue({ ...baseCaps, agents: "reported" }));
    const h = hub(undefined, undefined, undefined, () => "herdr-blocked-test");
    const codex: HerdrPane = { pane_id: "w1:p1", terminal_id: "t1", workspace_id: "w1", tab_id: "w1:t1", agent: "codex", agent_status: "working", focused: true, revision: 1 };
    const row = (pane: HerdrPane) => ({ pane_id: pane.pane_id, workspace_id: pane.workspace_id, tab_id: pane.tab_id, agent: pane.agent, agent_status: pane.agent_status });
    h.herdrSays(codex);
    h.herdrAgents(row(codex));
    // an active read records the turn as working
    expect((await h.status.clientSnapshot()).panes[0]?.agent_status).toBe("working");

    // the agent now waits on an approval; no event has told the hub yet
    const waiting = { ...codex, agent_status: "blocked" as const, revision: 2 };
    h.herdrSays(waiting);
    h.herdrAgents(row(waiting));
    const core = { clientSnapshot: () => h.status.clientSnapshot(), passiveSnapshot: () => h.status.passiveSnapshot() };
    const watched = await localRoutes(makeSessionRoute("/api/session", watchAccess, core)) as Response;
    const body = await watched.json() as { snapshot: SessionSnapshot };
    expect(body.snapshot.panes.map((pane) => [pane.pane_id, pane.agent_status])).toEqual([["w1:p1", "blocked"]]);
    expect(body.snapshot.agents.map((agent) => [agent.pane_id, agent.agent_status])).toEqual([["w1:p1", "blocked"]]);
  });
});
