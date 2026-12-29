import { afterEach, describe, expect, it } from "bun:test";
import { tempFolders } from "../../../packages/protocol/fs-test-helpers.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { folderClaims, OFFER_KEPT_MS, STOPPED_GRACE_MS, STOPPED_SETTLE_MS, StoppedSessions, stoppedSessionsFile, type PaneNow, type StoppedSessionPorts } from "./stopped-sessions.ts";

const SEEN = 1_000_000;

const pane = (pane_id: string, agent: string | null, cwd = `/work/${pane_id}`, extra: Partial<HerdrPane> = {}): HerdrPane =>
  ({ pane_id, workspace_id: "w1", tab_id: "t1", terminal_id: `term-${pane_id}`, revision: 1, focused: false, agent_status: "idle", agent, cwd, ...extra }) as HerdrPane;

const newDir = tempFolders();
afterEach(newDir.removeAll);

/** Answers kept between two servers of one runtime: what one restored or set aside, the other offers no more. */
const sharedClaims = () => {
  const taken = new Set<string>();
  const key = (origin: string, paneId: string) => `${origin}\u0000${paneId}`;
  return { claim: (origin: string, paneId: string) => !taken.has(key(origin, paneId)) && !!taken.add(key(origin, paneId)), answered: (origin: string, paneId: string) => taken.has(key(origin, paneId)), prune: () => {} };
};

/** A runtime the test restarts by naming another lifetime, and the panes it shows meanwhile. */
function runtime(claims = sharedClaims()) {
  const dir = newDir("ovis-stopped-");
  const state = {
    lifetime: "life-1",
    panes: [] as HerdrPane[],
    now: SEEN,
    shells: new Map<string, PaneNow | null>(),
    launches: [] as { paneId: string; agent: { kind: string; args?: string[] } }[],
    answer: (): Promise<{ agent_started: true } | { agent_started: false; error: { code: string; message: string } }> => Promise.resolve({ agent_started: true }),
  };
  const file = stoppedSessionsFile(dir, "/run/herdr.sock");
  const ports: StoppedSessionPorts = {
    file: () => file,
    roster: async () => ({ lifetime: state.lifetime, panes: state.panes }),
    claims,
    pane: async (paneId) => {
      if (state.shells.has(paneId)) return state.shells.get(paneId)!;
      const shown = state.panes.find((candidate) => candidate.pane_id === paneId);
      return shown === undefined ? null : { agent: shown.agent ?? null, cwd: shown.cwd ?? null, shellInFront: !shown.agent };
    },
    launch: async (paneId, agent) => {
      state.launches.push({ paneId, agent });
      return state.answer();
    },
    current: (lifetime) => lifetime === state.lifetime ? () => lifetime === state.lifetime : null,
    now: () => state.now,
  };
  const service = () => new StoppedSessions(ports);
  /** the runtime comes back under `lifetime` with `panes`, a server finds it, and its own resume had time to settle */
  const restart = async (lifetime: string, panes: HerdrPane[]) => {
    state.lifetime = lifetime;
    state.panes = panes;
    await service().sweep();
    state.now += STOPPED_SETTLE_MS;
  };
  return { state, ports, file, service, restart };
}

/** A runtime with Claude, Cline and a plain shell, restarted. */
async function restarted() {
  const run = runtime();
  run.state.panes = [pane("p1", "claude"), pane("p2", "cline"), pane("p3", null)];
  await run.service().sweep();
  run.state.now += 5_000;
  await run.restart("life-2", [pane("p1", null), pane("p2", null), pane("p3", null)]);
  return run;
}

describe("agents a runtime restart stopped", () => {
  it("offers each agent whose pane came back with only a shell, with when it was last seen running", async () => {
    const { service } = await restarted();
    expect(await service().list()).toEqual({ restart: "life-2", sessions: [
      { pane_id: "p1", agent: "claude", cwd: "/work/p1", last_seen_at: SEEN },
      { pane_id: "p2", agent: "cline", cwd: "/work/p2", last_seen_at: SEEN },
    ] });
  });

  it("tells the new client's list the same without a look, once its runtime had time to resume, and no pane that was answered", async () => {
    const { ports, state } = runtime(), service = new StoppedSessions(ports), offered = () => service.offers().sessions.map(({ pane_id }) => pane_id);
    state.panes = [pane("p1", "claude"), pane("p2", "cline")];
    await service.sweep();
    Object.assign(state, { lifetime: "life-2", panes: [pane("p1", null), pane("p2", null)] });
    await service.sweep();
    expect(offered()).toEqual([]);
    state.now += STOPPED_SETTLE_MS;
    expect(offered()).toEqual(["p1", "p2"]);
    expect(service.offers()).toEqual(await service.list());
    await service.restore("life-2", ["p1"]);
    expect(offered()).toEqual(["p2"]);
    await service.dismiss("life-2", ["p2"]);
    expect(offered()).toEqual([]);
  });

  it("starts every agent fresh in its own pane, a Claude too: never on a conversation it may have left", async () => {
    const { state, service } = await restarted();
    expect(await service().restore("life-2", ["p1", "p2"])).toEqual({ results: [{ pane_id: "p1", outcome: "started" }, { pane_id: "p2", outcome: "started" }] });
    expect(state.launches).toEqual([{ paneId: "p1", agent: { kind: "claude" } }, { paneId: "p2", agent: { kind: "cline" } }]);
    expect((await service().list()).sessions).toEqual([]);
  });

  it("offers nothing when only this server restarted under the same runtime", async () => {
    const run = runtime();
    run.state.panes = [pane("p1", "claude")];
    await run.service().sweep();
    run.state.now += 5_000;
    expect(await run.service().list()).toEqual({ restart: null, sessions: [] });
  });

  it("leaves out a pane the runtime resumed itself, one that is gone, one in another folder and one it could not restore", async () => {
    const run = runtime();
    run.state.panes = ["p1", "p2", "p3", "p4"].map((id) => pane(id, "codex"));
    await run.service().sweep();
    await run.restart("life-2", [pane("p1", "codex"), pane("p3", null, "/elsewhere"), pane("p4", null, "/work/p4", { restore_error: "no such folder" })]);
    expect((await run.service().list()).sessions).toEqual([]);
  });

  it("counts an agent that ended just before the restart, never one that ended well before it", async () => {
    const run = runtime();
    run.state.panes = [pane("early", "codex"), pane("late", "codex")];
    const service = run.service();
    await service.sweep();
    run.state.now += 1_000;
    run.state.panes = [pane("early", null), pane("late", "codex")];
    await service.sweep();
    run.state.now += STOPPED_GRACE_MS + 1;
    run.state.panes = [pane("early", null), pane("late", null)];
    await service.sweep();
    await run.restart("life-2", run.state.panes);
    expect((await service.list()).sessions.map((entry) => entry.pane_id)).toEqual(["late"]);
  });

  it("keeps the offer in the state folder across a restart of this server", async () => {
    const run = await restarted();
    await run.service().sweep();
    expect((await run.service().list()).sessions.map((entry) => entry.pane_id)).toEqual(["p1", "p2"]);
  });

  it("starts nothing in a pane that is not a bare shell in its folder now, nor after another restart, and keeps offering it", async () => {
    const { state, service } = await restarted();
    state.shells.set("p1", { agent: null, cwd: "/work/p1", shellInFront: false });
    state.shells.set("p2", { agent: null, cwd: "/tmp", shellInFront: true });
    expect((await service().restore("life-2", ["p1", "p2"])).results.map((result) => result.error?.code)).toEqual(["pane_busy", "folder_changed"]);
    expect((await service().restore("life-1", ["p1"])).results.map((result) => result.error?.code)).toEqual(["restart_changed"]);
    expect(state.launches).toEqual([]);
    expect((await service().list()).sessions.map((entry) => entry.pane_id)).toEqual(["p1", "p2"]);
  });

  it("offers again a start refused before anything was typed, never one whose answer was lost or that may have typed", async () => {
    const run = runtime();
    run.state.panes = [pane("p1", "claude"), pane("p2", "cline"), pane("p3", "codex")];
    await run.service().sweep();
    await run.restart("life-2", [pane("p1", null), pane("p2", null), pane("p3", null)]);
    const restore = run.service();
    run.state.answer = async () => ({ agent_started: false, error: { code: "agent_pane_busy", message: "The pane's shell is not up yet." } });
    expect((await restore.restore("life-2", ["p1"])).results[0]?.outcome).toBe("refused");
    run.state.answer = () => Promise.reject(new Error("the connection closed"));
    expect((await restore.restore("life-2", ["p2"])).results[0]?.outcome).toBe("unconfirmed");
    // herdr-core answers it after typing the line when the agent is slow to come up
    run.state.answer = async () => ({ agent_started: false, error: { code: "agent_start_failed", message: "codex did not start within 10 seconds" } });
    expect((await restore.restore("life-2", ["p3"])).results[0]?.outcome).toBe("unconfirmed");
    expect((await restore.list()).sessions.map((entry) => entry.pane_id)).toEqual(["p1"]);
  });

  it("offers again the only offered agent whose start was refused before anything was typed", async () => {
    const run = runtime();
    run.state.panes = [pane("p1", "claude")];
    await run.service().sweep();
    await run.restart("life-2", [pane("p1", null)]);
    run.state.answer = async () => ({ agent_started: false, error: { code: "agent_pane_busy", message: "The pane's shell is not up yet." } });
    expect((await run.service().restore("life-2", ["p1"])).results).toEqual([{ pane_id: "p1", outcome: "refused", error: { code: "agent_pane_busy", message: "The pane's shell is not up yet." } }]);
    expect((await run.service().list()).sessions.map((entry) => entry.pane_id)).toEqual(["p1"]);
  });

  it("starts nothing for a restore still under way when the server stops, nor for one asked after", async () => {
    const run = await restarted();
    const service = run.service();
    const reached = Promise.withResolvers<void>();
    const held = Promise.withResolvers<PaneNow | null>();
    run.ports.pane = async () => { reached.resolve(); return held.promise; };
    const restoring = service.restore("life-2", ["p1"]);
    await reached.promise;
    service.stop();
    held.resolve({ agent: null, cwd: "/work/p1", shellInFront: true });
    expect((await restoring).results[0]?.outcome).toBe("refused");
    expect((await service.restore("life-2", ["p2"])).results[0]?.outcome).toBe("refused");
    expect(run.state.launches).toEqual([]);
  });

  it("starts and sets aside nothing for who has no access any more by then, and offers it still", async () => {
    const run = await restarted(), service = run.service(), access = new AbortController(), reached = Promise.withResolvers<void>(), held = Promise.withResolvers<PaneNow | null>();
    run.ports.pane = async () => { reached.resolve(); return held.promise; };
    const restoring = service.restore("life-2", ["p1"], access.signal), dismissing = service.dismiss("life-2", ["p1"], access.signal);
    await reached.promise;
    access.abort();
    held.resolve({ agent: null, cwd: "/work/p1", shellInFront: true });
    for (const { results } of await Promise.all([restoring, dismissing])) expect(results).toMatchObject([{ pane_id: "p1", outcome: "refused", error: { code: "access_ended" } }]);
    expect(run.state.launches).toEqual([]);
    expect((await service.list()).sessions.map(({ pane_id }) => pane_id)).toContain("p1");
  });

  it("starts an agent once when two restores of it arrive together", async () => {
    const { state, service } = await restarted();
    const restore = service();
    const [first, second] = await Promise.all([restore.restore("life-2", ["p1"]), restore.restore("life-2", ["p1"])]);
    expect([first.results[0]?.outcome, second.results[0]?.error?.code]).toEqual(["started", "not_offered"]);
    expect(state.launches).toHaveLength(1);
  });

  it("claims a pane in the state file before its start, so a server that stops during the start never offers it again", async () => {
    const run = await restarted();
    const claimed = Promise.withResolvers<void>();
    const release = Promise.withResolvers<{ agent_started: true }>();
    run.state.answer = () => { claimed.resolve(); return release.promise; };
    const restoring = run.service().restore("life-2", ["p1"]);
    await claimed.promise;
    expect((await run.service().list()).sessions.map((entry) => entry.pane_id)).toEqual(["p2"]);
    release.resolve({ agent_started: true });
    await restoring;
  });

  it("sets panes aside on dismiss without starting anything", async () => {
    const { state, service } = await restarted();
    await service().dismiss("life-2", ["p2"]);
    expect((await service().list()).sessions.map((entry) => entry.pane_id)).toEqual(["p1"]);
    expect(state.launches).toEqual([]);
  });

  it("writes nothing to the state folder while no agent ran, and nothing again while the agents stay as recorded", async () => {
    const run = runtime();
    run.state.panes = [pane("p1", null)];
    await run.service().sweep();
    expect(existsSync(run.file)).toBe(false);
    run.state.panes = [pane("p1", "codex")];
    const service = run.service();
    await service.sweep();
    const written = statSync(run.file).mtimeMs;
    const text = readFileSync(run.file, "utf8");
    run.state.now += 30_000;
    await service.sweep();
    expect([readFileSync(run.file, "utf8"), statSync(run.file).mtimeMs]).toEqual([text, written]);
  });

  it("never writes over a file a newer Ovis wrote, and offers nothing from it", async () => {
    const run = runtime();
    const newer = JSON.stringify({ v: 2, lifetime: "life-0", seen_at: 0, agents: [] });
    writeFileSync(run.file, newer);
    run.state.panes = [pane("p1", "codex")];
    expect(await run.service().list()).toEqual({ restart: null, sessions: [] });
    expect(readFileSync(run.file, "utf8")).toBe(newer);
  });
});

describe("offers across restarts and servers", () => {
  it("keeps the agents still offered when the runtime restarts again before anyone answered", async () => {
    const { state, service, restart } = await restarted();
    await service().list();
    await restart("life-3", state.panes);
    expect((await service().list()).sessions.map((entry) => entry.pane_id)).toEqual(["p1", "p2"]);
  });

  it("drops an offer nobody answered for a week, across any number of restarts", async () => {
    const { state, service, restart } = await restarted();
    state.now += OFFER_KEPT_MS + 1;
    await restart("life-3", state.panes);
    expect((await service().list()).sessions).toEqual([]);
  });

  it("offers nothing until the runtime's own resume had time to fill its panes, then leaves out the ones it filled", async () => {
    const run = runtime();
    run.state.panes = [pane("p1", "claude"), pane("p2", "cline")];
    await run.service().sweep();
    run.state.lifetime = "life-2";
    run.state.panes = [pane("p1", null), pane("p2", null)];
    const service = run.service();
    expect(await service.list()).toEqual({ restart: null, sessions: [], ready_in_ms: STOPPED_SETTLE_MS });
    expect((await service.restore("life-2", ["p2"])).results[0]?.error?.code).toBe("restart_changed");
    run.state.now += STOPPED_SETTLE_MS;
    run.state.panes = [pane("p1", "claude"), pane("p2", null)];
    expect((await service.list()).sessions.map((entry) => entry.pane_id)).toEqual(["p2"]);
    expect(run.state.launches).toEqual([]);
  });

  it("lets one of two servers on the same runtime answer each pane, and the other offers it no more", async () => {
    const claims = sharedClaims();
    const one = runtime(claims);
    const two = runtime(claims);
    for (const run of [one, two]) {
      run.state.panes = [pane("p1", "claude"), pane("p2", "cline")];
      await run.service().sweep();
      await run.restart("life-2", [pane("p1", null), pane("p2", null)]);
    }
    expect((await one.service().restore("life-2", ["p1"])).results[0]?.outcome).toBe("started");
    await two.service().dismiss("life-2", ["p2"]);
    expect((await two.service().restore("life-2", ["p1"])).results[0]?.error?.code).toBe("not_offered");
    expect([(await one.service().list()).sessions, (await two.service().list()).sessions]).toEqual([[], []]);
    expect([one.state.launches.length, two.state.launches.length]).toEqual([1, 0]);
  });
});

describe("the claims every server of a runtime shares", () => {
  it("takes a pane once, and lets go of claims older than an offer is kept", () => {
    const dir = newDir("ovis-claims-");
    const claims = folderClaims(() => join(dir, "claims"));
    expect([claims.claim("r1", "p1"), claims.claim("r1", "p1"), claims.answered("r1", "p1")]).toEqual([true, false, true]);
    mkdirSync(join(dir, "claims"), { recursive: true });
    for (const name of readdirSync(join(dir, "claims"))) utimesSync(join(dir, "claims", name), new Date(0), new Date(0));
    claims.prune(OFFER_KEPT_MS);
    expect(claims.answered("r1", "p1")).toBe(false);
  });
});
