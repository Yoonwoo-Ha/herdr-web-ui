/** What web push hears of a remote PC over a lost link: the real push service behind a real status socket. */
import { afterEach, expect, it } from "bun:test";
import type { ServerWebSocket } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { AgentStatus, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { CompletionTracker } from "../../panes/completion.ts";
import { jsonResponse } from "../../platform/http.ts";
import { createPushService } from "../notify/push.ts";
import { MachineManager } from "./machines.ts";

type Runtime = { machine: Machine; endpoint?: { url: string; token: string } | undefined; ssh?: { close(): void } | undefined };
type Drive = { machines: Map<string, Runtime>; runtime(machine: Machine): Runtime; observe(runtime: Runtime): Promise<void>; refresh(runtime: Runtime): Promise<void>; disconnect(runtime: Runtime): void };
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); });

/** One remote PC with one agent, whose herdr counts each change of its status. */
async function remotePc() {
  let id = "w1:p1", status: AgentStatus = "working", changes = 1, open = true;
  let socket: ServerWebSocket<undefined> | undefined;
  let opened = Promise.withResolvers<void>();
  const row = () => ({ pane_id: id, agent: "claude", agent_status: status, focused: false, revision: 0, tab_id: "w1:t1", terminal_id: "term", workspace_id: "w1" });
  const session = (): SessionSnapshot => ({ protocol: 22, version: "fixture", herdr_lifetime: "run", workspaces: [], tabs: [], layouts: [],
    panes: open ? [row()] : [], agents: open ? [{ ...row(), state_change_seq: changes }] : [] });
  const bridge = Bun.serve<undefined>({
    port: 0, hostname: "127.0.0.1",
    fetch: (request, server) => new URL(request.url).pathname === "/ws" ? server.upgrade(request) ? undefined : new Response(null, { status: 400 }) : jsonResponse({ snapshot: session() }),
    websocket: { open(next) { socket = next; opened.resolve(); }, message() {} },
  });
  const root = mkdtempSync(join(tmpdir(), "ovis-machine-questions-"));
  const told: string[] = [];
  const push = createPushService({ stateDir: join(root, "push"), timing: { short: 30, long: 30, longTurn: 0 }, webhook: {
    prefs: () => ({ input: true, done: "always" }), wants: () => true, generation: () => 0, destination: () => "hook",
    send: ({ kind, pane_id, delivered }) => { told.push(`${kind} ${pane_id}`); delivered?.(); },
  } });
  const manager = new MachineManager(join(root, "state"), push, new CompletionTracker(null), async () => ({ ...session(), panes: [], agents: [] }));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }), () => bridge.stop(true), () => manager.stop());
  const drive = manager as unknown as Drive;
  const runtime = drive.runtime({ id: "remote", name: "Fixture PC", kind: "ssh", enabled: true, state: "connecting", error: null, snapshot: null });
  drive.machines.set("remote", runtime);
  const link = async (): Promise<void> => {
    runtime.endpoint = { url: `http://127.0.0.1:${bridge.port}`, token: "fixture-token" };
    runtime.ssh = { close() {} };
    opened = Promise.withResolvers<void>();
    await drive.observe(runtime);
    await opened.promise;
    await drive.refresh(runtime);
  };
  const frame = async (type: string, fields: Record<string, unknown>): Promise<void> => {
    const heard = new Promise<void>((resolve) => { const stop = manager.subscribe((event) => { if (event.type === "machine-message" && event.message.type === type) { stop(); resolve(); } }); });
    socket!.send(JSON.stringify({ type, ...fields }));
    await heard;
    await drive.refresh(runtime);
  };
  const says = async (next: AgentStatus, heard = true): Promise<void> => { status = next; changes++; if (heard) await frame("pane-status", { pane_id: id, agent_status: next }); };
  await link();
  return {
    told, says, link, drop: () => { drive.disconnect(runtime); },
    moves: async (to: string, heard = true): Promise<void> => { const from = id; id = to; if (heard) await frame("pane-moved", { from, to }); },
    /** a pane it had not named yet is in a roster on the socket as waiting, and its finish comes before any other roster */
    finishesAfterRoster: async (next: string): Promise<void> => {
      id = next; status = "blocked"; changes++;
      socket!.send(JSON.stringify({ type: "snapshot", snapshot: session() }));
      await says("done");
    },
    closes: async (): Promise<void> => { open = false; await drive.refresh(runtime); },
    quiet: (): Promise<void> => push.settled(),
  };
}

it("tells a question asked while the link was down once it is back, and once", async () => {
  const pc = await remotePc();
  pc.drop();
  await pc.says("blocked", false);
  await pc.quiet();
  expect(pc.told).toEqual([]);
  await pc.link();
  await pc.quiet();
  pc.drop();
  await pc.link();
  await pc.quiet();
  expect(pc.told).toEqual(["input w1:p1"]);
});

it("tells the next question where the answer went by with the link down", async () => {
  const pc = await remotePc();
  await pc.says("blocked");
  await pc.quiet();
  pc.drop();
  await pc.says("working", false);
  await pc.says("blocked", false);
  await pc.link();
  await pc.quiet();
  expect(pc.told).toEqual(["input w1:p1", "input w1:p1"]);
});

it("tells a question under the ID its pane moved to inside the wait, and never one of a pane that closed", async () => {
  const pc = await remotePc();
  await pc.says("blocked");
  await pc.moves("w2:p1");
  await pc.quiet();
  expect(pc.told).toEqual(["input w2:p1"]);
  await pc.says("working");
  await pc.says("blocked");
  await pc.closes();
  await pc.quiet();
  expect(pc.told).toEqual(["input w2:p1"]);
});

it("tells the finish of a pane that only the socket's own roster had shown waiting", async () => {
  const pc = await remotePc();
  await pc.finishesAfterRoster("w3:p1");
  await pc.quiet();
  expect(pc.told).toEqual(["done w3:p1"]);
});
