import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeTestWorkspaces } from "../../scripts/test-herdr.ts";
import { UPDATE_HEADER } from "../../packages/wire/preferences.ts";
import type { Awake } from "../../packages/wire/v1.ts";
import { herdrRpc, sessionSnapshot, workspaceCreate } from "./herdr/client.ts";
import { createServer, type ServerInstance } from "./index.ts";

const open: { app: ServerInstance; root: string }[] = [];
afterEach(async () => { for (const { app, root } of open.splice(0)) { await app.stop(); rmSync(root, { recursive: true, force: true }); } });
const until = async (is: () => boolean | Promise<boolean>): Promise<void> => { for (const end = Date.now() + 15_000; !await is();) { if (Date.now() > end) throw new Error("It did not come to that"); await Bun.sleep(10); } };

function serve(awake?: NonNullable<Parameters<typeof createServer>[0]>["awake"]) {
  const root = mkdtempSync(join(tmpdir(), "awake-contract-")), app = createServer({ port: 0, hostname: "127.0.0.1", token: "", stateDir: join(root, "state"), awake });
  open.push({ app, root });
  const ask = (path: string, init?: RequestInit): Promise<Response> => fetch(`http://127.0.0.1:${app.port}${path}`, init);
  return { app, ask, is: async (): Promise<Awake> => await (await ask("/v1/awake")).json() as Awake };
}

it("keeps the PC awake while a page says that somebody uses it, until that is turned off for all devices, and not past its own end", async () => {
  let held = 0;
  const { app, ask, is } = serve({ take: async () => { held += 1; return { release: () => { held -= 1; }, ended: new Promise(() => {}) }; }, power: async () => ({ battery: true, onBattery: false, percent: 50 }) });
  expect(await is()).toEqual({ battery: true, is: "rests", working: 0 });
  expect((await ask("/v1/here?page=one", { method: "POST" })).status).toBe(204);
  await until(() => held === 1);
  expect((await is()).is).toBe("holds");
  const choose = (settings: object): Promise<Response> => ask("/api/preferences", { method: "PUT", headers: { "content-type": "application/json", [UPDATE_HEADER]: "1" }, body: JSON.stringify({ settings }) });
  expect((await choose({ keepAwake: false })).status).toBe(200);
  await until(async () => (await is()).is === "off");
  expect(held).toBe(0);
  await choose({ keepAwake: true });
  await until(() => held === 1);
  await app.stop();
  expect(held).toBe(0);
});

it("has nothing to say of it on a PC that nothing keeps awake", async () => {
  const { ask } = serve();
  expect((await ask("/v1/awake")).status).toBe(404);
});

it("keeps the PC awake while herdr tells of an agent at work, also of one that was before Ovis was started, and not for one that rests or waits for its person", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "awake-herdr-")), workspace = await workspaceCreate({ cwd, label: "ovis-test-awake" }), pane_id = workspace.root_pane.pane_id;
  const reports = (state: "working" | "blocked" | "idle"): Promise<unknown> => herdrRpc("pane.report_agent", { pane_id, source: "ovis-test", agent: "claude", state });
  try {
    await reports("working");
    // what a test before this one left at work in the same herdr
    const others = (await sessionSnapshot()).panes.filter((pane) => pane.pane_id !== pane_id && pane.agent_status === "working").length;
    let held = 0;
    const { app, is } = serve({ take: async () => { held += 1; return { release: () => { held -= 1; }, ended: new Promise(() => {}) }; }, power: async () => ({ battery: false, onBattery: null, percent: null }) });
    await until(() => held === 1);
    expect(await is()).toEqual({ battery: false, is: "holds", working: others + 1 });
    // from here on herdr's events are heard: what it finds itself as it starts it tells nobody, and that is read a minute later
    await app.statusReady;
    for (const [state, working] of [["idle", 0], ["working", 1], ["blocked", 0]] as const) {
      await reports(state);
      await until(async () => (await is()).working === others + working);
    }
    // it is held for a minute more, through all of that
    expect(held).toBe(1);
  } finally {
    try { await closeTestWorkspaces([workspace.workspace.workspace_id]); } finally { rmSync(cwd, { recursive: true, force: true }); }
  }
}, 60_000);
