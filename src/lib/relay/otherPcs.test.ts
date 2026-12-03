import { expect, it, spyOn } from "bun:test";

import type { Machine } from "../../../shared/machines.ts";
import type { SessionSnapshot } from "../../../shared/protocol.ts";
import { CarrierDownError, type Transport } from "../transport.ts";
import { shareSeen } from "../api.ts";
import { FOLD_CLOSE_MS, machineTitle, otherPcId, OtherPcs, RETRY_MS, routedTransport, type OtherPcEvents, type OtherPcsDeps, type OtherPcTransport } from "./otherPcs.ts";

interface FakePc { transport: OtherPcTransport; closed: boolean; events?: OtherPcEvents; fatal: () => void; requests: string[] }

function harness(account?: OtherPcsDeps["account"]) {
  const opened: string[] = [];
  const pcs = new Map<string, FakePc>();
  const refuse = new Set<string>();
  const timers = new Map<number, { run: () => void; ms: number }>();
  let health: Record<string, unknown> = { herdr: { version: "0.7.0", protocol: 22 } };
  let nextTimer = 0;
  let hidden = false;
  let visibility = (): void => {};
  const storage = new Map<string, string>();
  const list = new OtherPcs({
    open: async (serverId, _signal, fatal) => {
      opened.push(serverId);
      if (refuse.has(serverId)) throw new Error("off");
      const pc: FakePc = { closed: false, fatal, requests: [], transport: null as unknown as OtherPcTransport };
      pc.transport = {
        kind: "relay", route: "relay",
        fetch: async (input) => {
          pc.requests.push(`fetch ${String(input)}`);
          return Response.json(String(input) === "/api/health" ? health : {});
        },
        openSocket: (url) => { pc.requests.push(`socket ${url}`); return {} as never; },
        openEventSource: (url) => { pc.requests.push(`events ${url}`); return {} as never; },
        resourceUrl: (path) => { pc.requests.push(`resource ${path}`); return path; },
        close: () => { pc.closed = true; },
      };
      pcs.set(serverId, pc);
      return pc.transport;
    },
    events: (machineId, _transport, events) => {
      pcs.get(machineId.replace("shell-pc-", ""))!.events = events;
      return () => {};
    },
    hidden: () => hidden,
    onVisibility: (listener) => { visibility = listener; return () => {}; },
    setTimeout: (run, ms) => { const id = nextTimer++; timers.set(id, { run, ms }); return () => { timers.delete(id); }; },
    storage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value); } },
    foldKey: (machineId) => `fold:${machineId}`,
    ...(account ? { account } : {}),
  });
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  return {
    list, opened, pcs, refuse, storage,
    runTimers: () => { const due = [...timers.values()]; timers.clear(); for (const { run } of due) run(); },
    delays: () => [...timers.values()].map(({ ms }) => ms),
    setHealth: (next: Record<string, unknown>) => { health = next; },
    setHidden: (value: boolean) => { hidden = value; visibility(); },
    settle,
    open: () => [...pcs.entries()].filter(([, pc]) => !pc.closed).map(([id]) => id),
  };
}

const snapshot = (workspace: string): SessionSnapshot => ({ workspaces: [{ workspace_id: workspace, label: workspace }], tabs: [], panes: [], agents: [] } as unknown as SessionSnapshot);
const self = (workspace: string): Machine => ({ id: "local", name: "Home", kind: "local", enabled: true, state: "connected", error: null, snapshot: snapshot(workspace) });
const pc = (id: string, check?: { kind: string }) => ({ server_id: id, name: `PC ${id}`, relay: "wss://relay.ovis.sh", ...(check ? { check } : {}) });
const row = (h: ReturnType<typeof harness>, id: string) => h.list.rows().find((machine) => machine.id === otherPcId(id));

it("lists each PC folded and unconnected until it is unfolded, then shows its own workspaces", async () => {
  const h = harness();
  h.list.setCandidates([pc("a"), pc("b")]);
  expect(h.list.rows().map((machine) => [machine.id, machine.state, machine.kind, machine.server_id])).toEqual([
    ["shell-pc-a", "disconnected", "relay", "a"], ["shell-pc-b", "disconnected", "relay", "b"],
  ]);
  expect(h.list.folded(otherPcId("a"))).toBe(true);
  expect(h.opened).toEqual([]);

  h.list.setFolded(otherPcId("a"), false);
  await h.settle();
  expect(h.opened).toEqual(["a"]);
  expect(row(h, "a")?.state).toBe("connecting");
  h.pcs.get("a")!.events!.live(true);
  h.pcs.get("a")!.events!.machines([self("ovis"), { ...self("other"), id: "ssh-1" }]);
  expect(row(h, "a")).toMatchObject({ state: "connected", route: "relay", name: "PC a", snapshot: snapshot("ovis"), herdr: { version: "0.7.0", protocol: 22 } });
  expect(h.storage.get("fold:shell-pc-a")).toBe("0");
});

it("closes a folded PC's session two minutes after it is folded, unless it is unfolded again first", async () => {
  const h = harness();
  h.list.setCandidates([pc("a")]);
  h.list.setFolded(otherPcId("a"), false);
  await h.settle();
  h.list.setFolded(otherPcId("a"), true);
  expect(h.open()).toEqual(["a"]);
  h.list.setFolded(otherPcId("a"), false);
  h.runTimers();
  expect(h.open()).toEqual(["a"]);

  h.list.setFolded(otherPcId("a"), true);
  expect(h.delays()).toEqual([120_000]);
  expect(FOLD_CLOSE_MS).toBe(2 * 60_000);
  h.runTimers();
  expect(h.open()).toEqual([]);
  expect(row(h, "a")?.state).toBe("disconnected");
});

it("drops every other PC's session while the page is hidden and opens the unfolded ones again when it shows", async () => {
  const h = harness();
  h.list.setCandidates([pc("a"), pc("b")]);
  h.list.setFolded(otherPcId("a"), false);
  h.list.setFolded(otherPcId("b"), false);
  await h.settle();
  expect(h.open().sort()).toEqual(["a", "b"]);
  h.setHidden(true);
  expect(h.open()).toEqual([]);
  h.setHidden(false);
  await h.settle();
  expect(h.open().sort()).toEqual(["a", "b"]);
  expect(h.opened.length).toBe(4);
});

it("keeps at most three other PCs open: unfolding a fourth folds the one unfolded longest ago", async () => {
  const h = harness();
  h.list.setCandidates([pc("a"), pc("b"), pc("c"), pc("d")]);
  for (const id of ["a", "b", "c", "d"]) h.list.setFolded(otherPcId(id), false);
  await h.settle();
  expect(h.open().sort()).toEqual(["b", "c", "d"]);
  expect(h.list.folded(otherPcId("a"))).toBe(true);
  expect(h.storage.get("fold:shell-pc-a")).toBe("1");
});

it("counts a folded PC still in its two minutes toward the three: unfolding another ends it first", async () => {
  const h = harness();
  h.list.setCandidates([pc("a"), pc("b"), pc("c"), pc("d")]);
  for (const id of ["a", "b", "c"]) h.list.setFolded(otherPcId(id), false);
  await h.settle();
  h.list.setFolded(otherPcId("a"), true);
  expect(h.open().sort()).toEqual(["a", "b", "c"]);
  h.list.setFolded(otherPcId("d"), false);
  await h.settle();
  expect(h.open().sort()).toEqual(["b", "c", "d"]);
});

it("folds an unfolded PC the limit leaves without a session, as the PC in use takes its place", async () => {
  const h = harness();
  h.list.setCandidates([pc("a"), pc("b"), pc("c"), pc("d")]);
  for (const id of ["a", "b", "c"]) h.list.setFolded(otherPcId(id), false);
  await h.settle();
  h.list.setInUse(otherPcId("d"));
  await h.settle();
  expect(h.open().sort()).toEqual(["b", "c", "d"]);
  expect(h.list.folded(otherPcId("a"))).toBe(true);
});

it("opens a PC kept unfolded from an earlier page as soon as it is listed", async () => {
  const h = harness();
  h.storage.set("fold:shell-pc-a", "0");
  h.list.setCandidates([pc("a")]);
  await h.settle();
  expect(h.opened).toEqual(["a"]);
});

it("unfolds the PC whose pane is shown unless the person folded it on this page, keeps it connected folded or not, and counts it in the three", async () => {
  const h = harness();
  h.list.setCandidates([pc("a"), pc("b"), pc("c"), pc("d")]);
  // the person folds b on this page (memory alone, as on a page without storage, would do as well)
  h.list.setFolded(otherPcId("b"), true);
  h.list.setInUse(otherPcId("a"));
  await h.settle();
  expect(h.open()).toEqual(["a"]);
  expect(h.list.folded(otherPcId("a"))).toBe(false);
  // the person's own folds stay theirs: nothing is written for a row only shown
  expect(h.storage.has("fold:shell-pc-a")).toBe(false);

  h.list.setInUse(otherPcId("b"));
  await h.settle();
  expect(h.list.folded(otherPcId("b"))).toBe(true);
  expect(h.open().sort()).toEqual(["a", "b"]);
  for (const id of ["c", "d"]) h.list.setFolded(otherPcId(id), false);
  await h.settle();
  expect(h.open().sort()).toEqual(["b", "c", "d"]);
  expect(h.list.folded(otherPcId("a"))).toBe(true);
  h.list.setInUse("local");
  h.runTimers();
  expect(h.open().sort()).toEqual(["c", "d"]);
  // a fold the limit made is no fold of the person's: picked again, a shows its workspaces
  h.list.setInUse(otherPcId("a"));
  expect(h.list.folded(otherPcId("a"))).toBe(false);
});

it("unfolds a PC the person unfolded and the limit then folded, once it is picked", () => {
  const h = harness();
  h.list.setCandidates([pc("a"), pc("b"), pc("c"), pc("d")]);
  for (const id of ["a", "b", "c", "d"]) h.list.setFolded(otherPcId(id), false);
  expect(h.list.folded(otherPcId("a"))).toBe(true);
  h.list.setInUse(otherPcId("a"));
  expect(h.list.folded(otherPcId("a"))).toBe(false);
});

it("lists the account's PCs this device has no pairing for, read again on request, and tells the change once", async () => {
  let rows = [{ server_id: "a", name: "Desk", relay: "wss://relay.ovis.sh", open: true, off: false }];
  let reads = 0;
  const list = new OtherPcs({
    open: async () => { throw new Error("unused"); }, events: () => () => {}, hidden: () => false, onVisibility: () => () => {},
    setTimeout: () => () => {}, storage: null, foldKey: (machineId) => machineId,
    account: { rows: () => rows, read: async () => { reads += 1; } },
  });
  let told = 0;
  list.subscribe(() => { told += 1; });
  expect(list.accountPcs()).toEqual([]);
  await list.readAccount();
  expect(list.accountPcs()).toEqual(rows);
  expect(told).toBe(1);
  await list.readAccount();
  expect([reads, told]).toEqual([2, 1]);
  rows = [{ ...rows[0]!, off: true }];
  await list.readAccount();
  expect(list.accountPcs()[0]?.off).toBe(true);
  expect(told).toBe(2);
});

it("tries a PC that does not open twice more, then gives it back to its link until a newer check answers", async () => {
  const h = harness();
  const first = { kind: "answered" };
  h.refuse.add("a");
  h.list.setCandidates([pc("a", first)]);
  h.list.setFolded(otherPcId("a"), false);
  await h.settle();
  for (const wait of RETRY_MS) {
    expect(h.delays()).toEqual([wait]);
    expect(row(h, "a")?.state).toBe("disconnected");
    h.runTimers();
    await h.settle();
  }
  expect(h.opened).toEqual(["a", "a", "a"]);
  expect(h.list.rows()).toEqual([]);
  h.list.setCandidates([pc("a", first)]);
  expect(h.list.rows()).toEqual([]);
  h.refuse.delete("a");
  h.list.setCandidates([pc("a", { kind: "answered" })]);
  await h.settle();
  expect(row(h, "a")?.state).toBe("connecting");
  h.pcs.get("a")!.fatal();
  expect(h.list.rows()).toEqual([]);
  expect(h.open()).toEqual([]);
});

it("says what the PC says of itself: its herdr's error, a roster from before a reconnect, a device it lets only watch", async () => {
  const h = harness();
  h.setHealth({ herdr: { version: "0.7.0", protocol: 22 }, auth: { role: "watch" } });
  h.list.setCandidates([pc("a")]);
  h.list.setFolded(otherPcId("a"), false);
  await h.settle();
  const events = h.pcs.get("a")!.events!;
  events.live(true);
  events.machines([{ ...self("ovis"), state: "error", error: "herdr is not running" }]);
  expect(row(h, "a")).toMatchObject({ state: "error", error: "herdr is not running", view_only: true });
  events.live(false);
  events.live(true);
  expect(row(h, "a")?.state).toBe("reconnecting");
  const pushed: string[] = [];
  h.list.onPush((machine) => pushed.push(machine.state));
  events.machines([self("ovis")]);
  expect(row(h, "a")?.state).toBe("connected");
  expect(pushed).toEqual(["connected"]);
});

it("applies the PC's pane statuses to its row and tells them as that row's", async () => {
  const h = harness();
  const told: { machine_id: string; type: string }[] = [];
  h.list.onMachineMessage((event) => told.push({ machine_id: event.machine_id, type: event.message.type }));
  h.list.setCandidates([pc("a")]);
  h.list.setFolded(otherPcId("a"), false);
  await h.settle();
  const events = h.pcs.get("a")!.events!;
  events.live(true);
  const panes = { ...snapshot("ovis"), panes: [{ pane_id: "p1", workspace_id: "ovis", agent_status: "idle" }] } as unknown as SessionSnapshot;
  events.machines([{ ...self("ovis"), snapshot: panes }]);
  events.message({ type: "machine-message", machine_id: "local", message: { type: "pane-status", pane_id: "p1", agent_status: "blocked" } as never });
  events.message({ type: "machine-message", machine_id: "ssh-1", message: { type: "pane-status", pane_id: "p9", agent_status: "blocked" } as never });
  expect(row(h, "a")?.snapshot?.panes[0]?.agent_status).toBe("blocked");
  expect(told).toEqual([{ machine_id: "shell-pc-a", type: "pane-status" }]);
});

it("sends another PC's requests, sockets and streams on its own session, as that PC's own", async () => {
  const h = harness();
  const base: string[] = [];
  const page: Transport = {
    kind: "relay", route: "direct",
    fetch: async (input) => { base.push(`fetch ${String(input)}`); return new Response("{}"); },
    openSocket: (url) => { base.push(`socket ${url}`); return {} as never; },
    openEventSource: (url) => { base.push(`events ${url}`); return {} as never; },
    resourceUrl: (path) => { base.push(`resource ${path}`); return path; },
  };
  const routed = routedTransport(page, h.list);
  h.list.setCandidates([pc("a"), pc("b")]);
  h.list.setFolded(otherPcId("a"), false);
  await h.settle();

  await routed.fetch("/api/machines/shell-pc-a/pane/read?pane_id=p1&lines=5", { method: "GET" });
  routed.openSocket("wss://app.ovis.sh/ws?machine_id=shell-pc-a&surface=web");
  routed.openEventSource("/api/machines/shell-pc-a/pane/events?x=1");
  routed.resourceUrl("/api/machines/shell-pc-a/file?path=a.png");
  expect(h.pcs.get("a")!.requests).toEqual([
    "fetch /api/health",
    "fetch /api/pane/read?pane_id=p1&lines=5",
    "socket wss://app.ovis.sh/ws?machine_id=local&surface=web",
    "events /api/pane/events?x=1",
    "resource /api/file?path=a.png",
  ]);
  routed.openSocket("wss://app.ovis.sh/api/machines/shell-pc-a/browser/live?tab=t1");
  expect(h.pcs.get("a")!.requests.at(-1)).toBe("socket wss://app.ovis.sh/api/browser/live?tab=t1");
  // the page's own PC and its own machines: asked of the page's PC as ever
  await routed.fetch("/api/session");
  await routed.fetch("/api/machines/ssh-1/session");
  routed.openSocket("wss://app.ovis.sh/ws?machine_id=local&surface=web");
  expect(base).toEqual(["fetch /api/session", "fetch /api/machines/ssh-1/session", "socket wss://app.ovis.sh/ws?machine_id=local&surface=web"]);
  // an ID of this list with no session now (or none at all) is a carrier that is down: never the page's PC
  await expect(routed.fetch("/api/machines/shell-pc-b/session")).rejects.toBeInstanceOf(CarrierDownError);
  await expect(routed.fetch("/api/machines/shell-pc-zz/session")).rejects.toBeInstanceOf(CarrierDownError);
  const lost = routed.openSocket("wss://app.ovis.sh/ws?machine_id=shell-pc-b&surface=web");
  const closed = await new Promise<number>((resolve) => { lost.onclose = (event) => resolve(event.code); });
  expect(closed).toBe(1006);
  expect(lost.readyState).toBe(lost.CLOSED);
  expect(base.length).toBe(3);
  expect(routed.route).toBe("direct");
});

it("tells another PC that its pane's finish was seen on that PC's own session, as its own PC's", async () => {
  const sent: { url: string; body: unknown }[] = [];
  const fetched = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: new URL(String(input), "http://localhost").pathname, body: JSON.parse(String(init?.body)) });
    return new Response(null, { status: 204 });
  }, { preconnect: globalThis.fetch.preconnect }));
  try {
    await shareSeen({ pc: otherPcId("a"), epoch: "e1", pane: "p1", id: 3 }, "new");
    await shareSeen({ pc: "local", epoch: "e2", pane: "p2", id: 4 });
  } finally {
    fetched.mockRestore();
  }
  expect(sent).toEqual([
    { url: "/api/machines/shell-pc-a/seen", body: { pc: "local", epoch: "e1", pane: "p1", id: 3, presented: "new" } },
    { url: "/api/seen", body: { pc: "local", epoch: "e2", pane: "p2", id: 4 } },
  ]);
});

it("names a PC in the header by its own name, and a row of this list not drawn yet by nothing rather than its id", () => {
  expect(machineTitle({ name: "Desk" }, otherPcId("a"))).toBe("Desk");
  expect(machineTitle(undefined, otherPcId("a"))).toBe("");
  expect(machineTitle(undefined, "local")).toBe("local");
});

it("offers an account PC that failed to open again after the next read of the account, which is its only newer look", async () => {
  const h = harness({ rows: () => [{ server_id: "a", name: "PC a", relay: "wss://relay.ovis.sh", open: true, off: false }], read: async () => {} });
  h.refuse.add("a");
  h.list.setCandidates([pc("a")]);
  h.list.setFolded(otherPcId("a"), false);
  await h.settle();
  h.runTimers();
  await h.settle();
  h.runTimers();
  await h.settle();
  expect(h.opened).toEqual(["a", "a", "a"]);
  expect(row(h, "a")).toBeUndefined();
  h.refuse.delete("a");
  await h.list.readAccount();
  await h.settle();
  expect(row(h, "a")).toBeDefined();
  expect(h.opened).toEqual(["a", "a", "a", "a"]);
});

it("opens nothing again for a read of the account that ends after the list was disposed", async () => {
  const h = harness({ rows: () => [{ server_id: "a", name: "PC a", relay: "wss://relay.ovis.sh", open: true, off: false }], read: async () => {} });
  h.refuse.add("a");
  h.list.setCandidates([pc("a")]);
  h.list.setFolded(otherPcId("a"), false);
  await h.settle();
  h.runTimers();
  await h.settle();
  h.runTimers();
  await h.settle();
  expect(h.opened).toEqual(["a", "a", "a"]);
  h.refuse.delete("a");
  const read = h.list.readAccount();
  h.list.dispose();
  await read;
  await h.settle();
  expect(h.opened).toEqual(["a", "a", "a"]);
});

it("shows the account's rows as they are after a read that failed: none of an account signed out since", async () => {
  let rows = [{ server_id: "a", name: "PC a", relay: "wss://relay.ovis.sh", open: true, off: false }];
  let fail = false;
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  const list = new OtherPcs({
    open: async () => { throw new Error("unused"); }, events: () => () => {}, hidden: () => false, onVisibility: () => () => {},
    setTimeout: () => () => {}, storage: null, foldKey: (machineId) => machineId,
    account: { rows: () => rows, read: async () => { if (fail) { rows = []; throw new Error("offline"); } } },
  });
  try {
    await list.readAccount();
    expect(list.accountPcs().map((row) => row.server_id)).toEqual(["a"]);
    fail = true;
    await list.readAccount();
    expect(list.accountPcs()).toEqual([]);
  } finally { warned.mockRestore(); }
});
