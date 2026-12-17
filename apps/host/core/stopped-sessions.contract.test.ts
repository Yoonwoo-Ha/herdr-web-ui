import { afterAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import type { StoppedSessionsOutcome, StoppedSessionsResponse } from "../../../packages/protocol/stopped-sessions.ts";
import { privateTestHerdr } from "../../../scripts/test-herdr.ts";
import { herdrRpc, paneProcessInfo, workspaceCreate } from "../herdr/client.ts";
import { createServer } from "../index.ts";

const SECRET = "test-stopped-sessions-secret";
const TEST_MS = 90_000;
const root = realpathSync(mkdtempSync(join(tmpdir(), "ss-")));
const folder = join(root, "work");
mkdirSync(folder);
const entered = process.env["HERDR_SOCKET"];
let herdr: Awaited<ReturnType<typeof privateTestHerdr>> | null = null;
let server: ReturnType<typeof createServer> | null = null;

afterAll(async () => {
  await server?.stop();
  await herdr?.stop();
  if (entered === undefined) delete process.env["HERDR_SOCKET"]; else process.env["HERDR_SOCKET"] = entered;
  rmSync(root, { recursive: true, force: true });
}, TEST_MS);

const api = async <T>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> => {
  const response = await fetch(`http://127.0.0.1:${server!.port}${path}`, { ...init, headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" } });
  return { status: response.status, body: await response.json() as T };
};

async function lifetimeOtherThan(not: string | undefined): Promise<string> {
  for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
    const read = await api<{ snapshot?: SessionSnapshot }>("/api/session").catch(() => null);
    const lifetime = read?.body.snapshot?.herdr_lifetime;
    if (lifetime && lifetime !== not) return lifetime;
    await Bun.sleep(100);
  }
  throw new Error(`the server never read a herdr other than ${not}`);
}

/** The offer once the server let herdr's own resume settle: before, it answers only when to ask again. */
async function offer(): Promise<StoppedSessionsResponse> {
  for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
    const read = (await api<StoppedSessionsResponse>("/api/sessions/stopped")).body;
    if (read.ready_in_ms === undefined) return read;
    await Bun.sleep(Math.min(read.ready_in_ms, 250));
  }
  throw new Error("the offer never settled");
}

/** Until the shell herdr started in the pane after its restart is in front: before it, a restore is refused as busy. */
async function shellUp(pane: string, socket: string): Promise<void> {
  for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
    const info = await paneProcessInfo(pane, socket).catch(() => null);
    if (info?.shell_pid != null && info.foreground_process_group_id === info.shell_pid) return;
    await Bun.sleep(100);
  }
  throw new Error(`the shell of ${pane} never came up`);
}

it("offers the agent a herdr restart stopped, starts it again in its pane on Restore, and offers it no more", async () => {
  const dir = join(root, "h");
  herdr = await privateTestHerdr(dir);
  process.env["HERDR_SOCKET"] = herdr.socket;
  const created = await workspaceCreate({ cwd: folder, label: "stopped" }, herdr.socket);
  const pane = created.root_pane.pane_id;
  await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "muse", state: "idle" }, herdr.socket);
  server = createServer({ port: 0, hostname: "127.0.0.1", token: SECRET, stateDir: join(root, "state") });
  const before = await lifetimeOtherThan(undefined);
  // the read records the agent running under this herdr; nothing was restarted yet
  expect((await api<StoppedSessionsResponse>("/api/sessions/stopped")).body).toEqual({ restart: null, sessions: [] });

  await herdr.stop();
  herdr = await privateTestHerdr(dir);
  const after = await lifetimeOtherThan(before);
  const listed = { body: await offer() };
  expect(listed.body).toEqual({ restart: after, sessions: [{ pane_id: pane, agent: "muse", cwd: folder, last_seen_at: expect.any(Number) }] });

  const stale = await api<StoppedSessionsOutcome>("/api/sessions/stopped", { method: "POST", body: JSON.stringify({ restart: before, action: "restore", pane_ids: [pane] }) });
  expect(stale.body).toEqual({ results: [{ pane_id: pane, outcome: "refused", error: { code: "restart_changed", message: expect.any(String) } }] } as never);
  await shellUp(pane, herdr.socket);
  const restored = await api<StoppedSessionsOutcome>("/api/sessions/stopped", { method: "POST", body: JSON.stringify({ restart: after, action: "restore", pane_ids: [pane] }) });
  expect(restored.body.results).toEqual([{ pane_id: pane, outcome: "started" }]);
  expect((await offer()).sessions).toEqual([]);
}, TEST_MS);
