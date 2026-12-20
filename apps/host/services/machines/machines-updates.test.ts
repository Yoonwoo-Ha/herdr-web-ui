// Pins of MachineManager's updates group (offers, the own-update queue, bridge updates, automatic updates, settings,
// cancel), on a real manager over a temp dir. Only the group's edges are stood in for: setup, install and cancelJob
// (their own groups), the installer, and fetch to a PC's own Ovis.
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Machine, MachineEvent, PcInstallJob, PcUpdateOffer, RemoteOvis, SetupJob } from "../../../../packages/protocol/machines.ts";
import type { CompletionTracker } from "../../panes/completion.ts";
import type { PushService } from "../notify/push-payload.ts";
import { appBuild } from "../updates/app-revision.ts";
import { CHANGED_OFFER, MachineActionRequired } from "./machine-setup.ts";
import { MachineManager } from "./machines.ts";
import { ADDRESS_PC_UPDATES, DEFAULT_SESSION_ONLY, HC_MACHINE_MANAGED, INSTALL_FROM_CARD, NOT_BRIDGE_APPROVED, NOT_CONNECT_APPROVED, PcUpdateRefused, type JobState, type Runtime } from "./machines-parts.ts";
import { appRelease } from "./pc-install.ts";
import { cancelledWords } from "./pc-update.ts";

const R = (c: string) => c.repeat(40);
const NEWER = /newer than this app/;
const OWN_URL = "http://own.invalid";

type Inside = {
  machines: Map<string, Runtime>; jobs: Map<string, JobState>; updateQueued: Map<string, symbol>; autoQueued: Set<string>; ownViaSetup: Set<string>;
  ownWaiting: { id: string; shown?: string | undefined; token: symbol }[]; autoChain: Promise<void>; stopped: boolean;
  profileState: { connectionApproved(id: string, target: unknown): boolean; approved(id: string, target: unknown): boolean };
  installer: { runningFor(id: string): unknown; cancel(id: string): void };
  runtime(machine: Machine): Runtime; updateOffer(runtime: Runtime): PcUpdateOffer | null; watchOwnOffer(runtime: Runtime, generation: number): void;
  updateOwn(runtime: Runtime, shown?: string): string; nextOwn(): void; queueAutoUpdate(id: string): void; cancelJob(id: string, timedOut?: boolean, asked?: boolean): void;
};

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  // every cleanup runs, so a fixture whose folder cannot be removed still has its shared mocks restored
  const failures: unknown[] = [];
  for (const cleanup of cleanups.splice(0).reverse()) {
    try { await cleanup(); } catch (error) { failures.push(error); }
  }
  if (failures.length > 0) throw new AggregateError(failures, "a fixture's cleanup failed");
});
function restored<T extends { mockRestore(): void }>(spy: T): T { cleanups.push(() => spy.mockRestore()); return spy; }

async function within<T>(event: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([event, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(what)), 5000); })]); }
  finally { clearTimeout(timer); }
}
async function turns(done: () => boolean): Promise<void> { for (let i = 0; i < 50 && !done(); i++) await Promise.resolve(); }

const ovis = (over: Partial<RemoteOvis> = {}): RemoteOvis => ({ version: "0.5.8", latest_version: "0.5.9", updatable: true, reason: null, address: "lab.invalid:7317", url: null, ...over });
const offered = (over: Partial<PcUpdateOffer> = {}): PcUpdateOffer => ({ how: "own", current_version: "0.5.8", latest_version: "0.5.9", updatable: true, reason: null, ...over });

function fixture(options: ConstructorParameters<typeof MachineManager>[4] = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ovis-updates-pin-"));
  const version = spyOn(appBuild, "version").mockReturnValue("0.5.10");
  // a local read that never ends: no refresh of this PC's own panes emits during a pin
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, () => new Promise(() => {}), options);
  const inside = manager as unknown as Inside;
  const events: MachineEvent[] = [];
  manager.subscribe((event) => events.push(event), { internal: true });
  events.length = 0;
  cleanups.push(async () => { inside.jobs.clear(); await manager.stop(); version.mockRestore(); rmSync(dir, { recursive: true, force: true }); });
  const add = (id: string, machine: Partial<Machine> & Pick<Machine, "kind">, extra: Partial<Runtime> = {}): Runtime => {
    const runtime = inside.runtime({ id, name: id, enabled: true, state: "disconnected", error: null, snapshot: null, ...(machine.kind === "ssh" ? { target: { destination: `me@${id}.invalid` } } : {}), ...machine } as Machine);
    Object.assign(runtime, extra);
    inside.machines.set(id, runtime);
    return runtime;
  };
  const herdr = (connect: boolean, bridge: boolean) => {
    restored(spyOn(inside.profileState, "connectionApproved").mockImplementation(() => connect));
    restored(spyOn(inside.profileState, "approved").mockImplementation(() => bridge));
  };
  return { dir, manager, inside, events, add, herdr };
}
/** a job of another group, finished when the pin says */
function job(inside: Inside, id: string, machineId: string, extra: Partial<JobState> = {}): { finish(): void } {
  const finished = Promise.withResolvers<void>();
  inside.jobs.set(id, { finished: finished.promise, public: { id, machine_id: machineId, phase: "uploading" } as unknown as SetupJob, ...extra } as JobState);
  return { finish: () => finished.resolve() };
}

describe("updateOffer: what each PC is offered", () => {
  it("offers nothing for a disabled PC or a herdr-core machine, and a connected PC only its own Ovis's offer", () => {
    const { manager, inside, add } = fixture();
    const off = add("off", { kind: "ssh", enabled: false, state: "connected" }, { ownOffer: offered(), offerRevision: R("a") });
    const core = add("core", { kind: "hc", state: "connected" }, { ownOffer: offered() });
    const bare = add("bare", { kind: "ssh", state: "connected" });
    const lab = add("lab", { kind: "ssh", state: "connected" }, { ownOffer: offered(), offerRevision: R("a") });
    const address = add("address", { kind: "address", address: "https://pc.invalid:7317", state: "connected" }, { ownOffer: offered() });
    expect(inside.updateOffer(off)).toBeNull();
    expect(inside.updateOffer(core)).toBeNull();
    expect(inside.updateOffer(bare)).toBeNull();
    expect(inside.updateOffer(lab)).toEqual({ ...offered(), revision: R("a") });
    expect(inside.updateOffer(address)).toEqual({ ...offered(), revision: null });
    const listed = manager.list();
    expect(listed.find((m) => m.id === "lab")?.ovis_update).toEqual({ ...offered(), revision: R("a") });
    expect(listed.find((m) => m.id === "core")?.ovis_update).toBeUndefined();
  });

  it("refuses a connected SSH PC a release newer than this app or one without a version, not an address PC", () => {
    const { inside, add } = fixture();
    const newer = add("newer", { kind: "ssh", state: "connected" }, { ownOffer: offered({ latest_version: "0.6.0" }) });
    const unnamed = add("unnamed", { kind: "ssh", state: "connected" }, { ownOffer: offered({ latest_version: null }) });
    const address = add("address", { kind: "address", address: "https://pc.invalid:7317", state: "connected" }, { ownOffer: offered({ latest_version: "0.6.0" }) });
    expect(inside.updateOffer(newer)).toMatchObject({ how: "own", updatable: false, reason: expect.stringMatching(NEWER) });
    expect(inside.updateOffer(unnamed)).toMatchObject({ updatable: false, reason: expect.stringContaining("does not tell its version") });
    expect(inside.updateOffer(address)).toMatchObject({ updatable: true, reason: null });
  });

  it("offers a disconnected SSH PC its own Ovis's update, at the release its last connect read", () => {
    const { inside, add } = fixture();
    expect(inside.updateOffer(add("a", { kind: "ssh", remote_ovis: ovis() }, { remoteRevision: R("b") }))).toEqual({ how: "own", current_version: "0.5.8", latest_version: "0.5.9", updatable: true, reason: null, revision: R("b") });
    expect(inside.updateOffer(add("b", { kind: "ssh", remote_ovis: ovis() }))).toMatchObject({ updatable: true, revision: null });
    expect(inside.updateOffer(add("c", { kind: "ssh", remote_ovis: ovis({ updatable: false, reason: "not started by its updater" }) }))).toMatchObject({ how: "own", updatable: false, reason: "not started by its updater" });
    expect(inside.updateOffer(add("d", { kind: "ssh", remote_ovis: ovis({ latest_version: "0.6.0" }) }))).toMatchObject({ how: "own", updatable: false, reason: expect.stringMatching(NEWER) });
  });

  it("offers an install over SSH where that PC's own Ovis cannot update itself, its steps by plan, and refuses a named session", () => {
    const { inside, add } = fixture();
    const stuck = ovis({ updatable: false, reason: "x" });
    const replace = inside.updateOffer(add("r", { kind: "ssh", remote_ovis: stuck }, { installFix: { mode: "replace", pid: 4242, target: { destination: "me@r.invalid" } } }))!;
    expect(replace).toMatchObject({ how: "install", current_version: "0.5.8", latest_version: appRelease().slice(1), updatable: true, reason: null });
    expect("revision" in replace).toBe(false);
    expect(replace.steps).toHaveLength(4);
    expect(replace.steps![0]).toContain("process 4242");
    const restart = inside.updateOffer(add("s", { kind: "ssh", remote_ovis: stuck }, { remoteRevision: R("c"), installFix: { mode: "restart", pid: 77, target: { destination: "me@s.invalid" } } }))!;
    expect(restart).toMatchObject({ how: "install", latest_version: "0.5.9", updatable: true, reason: null, revision: R("c") });
    expect(restart.steps).toHaveLength(2);
    expect(restart.steps![0]).toContain("process 77");
    expect(restart.steps![1]).toContain("v0.5.9");
    expect(inside.updateOffer(add("t", { kind: "ssh", remote_ovis: ovis({ updatable: false, reason: "x", latest_version: "0.6.0" }) }, { installFix: { mode: "restart", pid: 7, target: { destination: "me@t.invalid" } } }))).toMatchObject({ how: "install", updatable: false, reason: expect.stringMatching(NEWER) });
    expect(inside.updateOffer(add("u", { kind: "ssh", target: { destination: "me@u.invalid", session: "work" }, remote_ovis: stuck }, { installFix: { mode: "replace", pid: 7, target: { destination: "me@u.invalid", session: "work" } } }))).toMatchObject({ how: "install", updatable: false, reason: DEFAULT_SESSION_ONLY });
    // a plan read at another address is not this PC's
    expect(inside.updateOffer(add("v", { kind: "ssh", remote_ovis: stuck }, { installFix: { mode: "replace", pid: 7, target: { destination: "me@elsewhere.invalid" } } }))).toMatchObject({ how: "own", updatable: false, reason: "x" });
  });

  it("fails closed on a PC added from herdr until connecting it, then its bridge, was approved here", () => {
    for (const [connect, bridge, reason] of [[false, false, NOT_CONNECT_APPROVED], [false, true, NOT_CONNECT_APPROVED], [true, false, NOT_BRIDGE_APPROVED], [true, true, null]] as const) {
      const { inside, add, herdr } = fixture();
      herdr(connect, bridge);
      const fromHerdr = { kind: "ssh" as const, herdr_profile_id: "profile" };
      const install = add("i", { ...fromHerdr, remote_ovis: ovis({ updatable: false, reason: "x" }) }, { installFix: { mode: "replace", pid: 1, target: { destination: "me@i.invalid" } } });
      expect(inside.updateOffer(install)).toMatchObject({ how: "install", updatable: reason === null, reason });
      expect(inside.updateOffer(add("o", { ...fromHerdr, remote_ovis: ovis() }))).toMatchObject({ how: "own", updatable: reason === null, reason });
      expect(inside.updateOffer(add("b", { ...fromHerdr, action_required: "update_bridge" }))).toEqual({ how: "bridge", current_version: null, latest_version: null, updatable: reason === null, reason });
      // its own Ovis's refusal is told first: nothing here could start it anyway
      expect(inside.updateOffer(add("n", { ...fromHerdr, remote_ovis: ovis({ updatable: false, reason: "its own words" }) }))).toMatchObject({ how: "own", updatable: false, reason: "its own words" });
    }
  });

  it("offers nothing to a PC with nothing to update", () => {
    const { inside, add } = fixture();
    expect(inside.updateOffer(add("a", { kind: "ssh" }))).toBeNull();
    expect(inside.updateOffer(add("b", { kind: "ssh", action_required: "connect" }))).toBeNull();
    expect(inside.updateOffer(add("d", { kind: "address", address: "https://pc.invalid:7317" }, { ownOffer: offered() }))).toBeNull();
    expect(inside.updateOffer(add("e", { kind: "ssh", state: "connected", action_required: "update_bridge" }))).toBeNull();
  });
});

describe("watchOwnOffer: the offer a PC's own Ovis makes", () => {
  type Asked = { url: string; auth: string | null };
  function ownStatus(answer: () => Response | Promise<Response>) {
    const asked: Asked[] = [];
    const state = { answer };
    restored(spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL, init?: RequestInit) => {
      asked.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") });
      return state.answer();
    }) as unknown as typeof fetch));
    return { asked, state };
  }
  /** each end of a read (its offerReading cleared): what follows it in that read runs before the pin goes on */
  function reads(runtime: Runtime): (count: number) => Promise<void> {
    let value: number | undefined, ended = 0;
    const waiting: { count: number; resolve(): void }[] = [];
    Object.defineProperty(runtime, "offerReading", { configurable: true, enumerable: true, get: () => value, set: (next: number | undefined) => {
      value = next;
      if (next !== undefined) return;
      ended += 1;
      for (const waiter of waiting.splice(0)) if (ended >= waiter.count) waiter.resolve(); else waiting.push(waiter);
    } });
    return (count) => ended >= count ? Promise.resolve() : within(new Promise<void>((resolve) => waiting.push({ count, resolve })), `read ${count} did not end`);
  }
  const status = (over: Record<string, unknown> = {}) => Response.json({ phase: "idle", available: true, managed: true, revision_bound_install: true, latest_revision: R("a"), latest_version: "0.5.9", current_version: "0.5.8", ...over });

  it("reads an address PC's offer through its connection with its token, tells it once, and again only when it changes", async () => {
    const { asked, state } = ownStatus(() => status());
    const { inside, events, add } = fixture({ ownUpdate: { offerMs: 5 } });
    const runtime = add("address", { kind: "address", address: "https://pc.invalid:7317", state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" } });
    const ended = reads(runtime);
    inside.watchOwnOffer(runtime, runtime.generation);
    await ended(1);
    expect(asked[0]).toEqual({ url: `${OWN_URL}/api/updates`, auth: "Bearer tok" });
    expect(runtime.ownOffer).toEqual(offered());
    expect(runtime.offerRevision).toBe(R("a"));
    expect(events).toHaveLength(1);
    await ended(2);
    expect(events).toHaveLength(1);
    state.answer = () => status({ available: false });
    await ended(asked.length + 1);
    expect(runtime.ownOffer).toBeNull();
    expect(runtime.offerRevision).toBeUndefined();
    expect(events).toHaveLength(2);
    clearInterval(runtime.offerTimer);
  });

  it("drops an answer read for an older connection of the PC", async () => {
    const answer = Promise.withResolvers<Response>();
    const { asked } = ownStatus(() => answer.promise);
    const { inside, events, add } = fixture();
    const runtime = add("address", { kind: "address", address: "https://pc.invalid:7317", state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" } });
    const ended = reads(runtime);
    inside.watchOwnOffer(runtime, runtime.generation);
    expect(asked).toHaveLength(1);
    runtime.generation += 1;
    answer.resolve(status());
    await ended(1);
    expect(runtime.ownOffer).toBeUndefined();
    expect(runtime.offerRevision).toBeUndefined();
    expect(events).toHaveLength(0);
    clearInterval(runtime.offerTimer);
  });

  it("starts no second read while one for this connection runs, and none without a connection or once stopping", async () => {
    const { asked } = ownStatus(() => status());
    const { inside, add } = fixture();
    const busy = add("busy", { kind: "address", address: "https://pc.invalid:7317", state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" } });
    busy.offerReading = busy.generation;
    inside.watchOwnOffer(busy, busy.generation);
    const away = add("away", { kind: "address", address: "https://pc.invalid:7317", state: "connected" });
    inside.watchOwnOffer(away, away.generation);
    expect(asked).toHaveLength(0);
    expect(busy.offerTimer).toBeDefined();
    clearInterval(busy.offerTimer); clearInterval(away.offerTimer);
    inside.stopped = true;
    const late = add("late", { kind: "address", address: "https://pc.invalid:7317", state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" } });
    inside.watchOwnOffer(late, late.generation);
    inside.stopped = false;
    expect(asked).toHaveLength(0);
    clearInterval(late.offerTimer);
  });

  it("reads only a PC whose own Ovis serves it: address PCs, and an SSH PC at the address its Ovis was seen", async () => {
    const { asked } = ownStatus(() => status());
    const { inside, add } = fixture();
    const endpoint = { url: OWN_URL, token: "tok" };
    const plain = add("plain", { kind: "ssh", state: "connected" }, { endpoint });
    const other = add("other", { kind: "ssh", state: "connected" }, { endpoint, ownOvisAt: { destination: "me@other.invalid", session: "work" } });
    for (const runtime of [plain, other]) inside.watchOwnOffer(runtime, runtime.generation);
    expect(asked).toHaveLength(0);
    expect(plain.offerTimer).toBeUndefined();
    expect(other.offerTimer).toBeUndefined();
    const own = add("own", { kind: "ssh", state: "connected" }, { endpoint, ownOvisAt: { destination: "me@own.invalid" } });
    const address = add("address", { kind: "address", address: "https://pc.invalid:7317", state: "connected" }, { endpoint });
    for (const runtime of [own, address]) {
      const ended = reads(runtime);
      inside.watchOwnOffer(runtime, runtime.generation);
      await ended(1);
      expect(runtime.ownOffer).toEqual(offered());
      clearInterval(runtime.offerTimer);
    }
    expect(asked).toHaveLength(2);
  });

  it("takes an Ovis that does not answer as offering nothing", async () => {
    ownStatus(() => { throw new Error("connection reset"); });
    const { inside, events, add } = fixture();
    const runtime = add("address", { kind: "address", address: "https://pc.invalid:7317", state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" }, ownOffer: offered(), offerRevision: R("a") });
    const ended = reads(runtime);
    inside.watchOwnOffer(runtime, runtime.generation);
    await ended(1);
    expect(runtime.ownOffer).toBeNull();
    expect(runtime.offerRevision).toBeUndefined();
    expect(events).toHaveLength(1);
    clearInterval(runtime.offerTimer);
  });
});

describe("updateSettings", () => {
  it("refuses a setting that is not a boolean, writing nothing", () => {
    const { dir, manager } = fixture();
    expect(() => manager.updateSettings({ auto_update_bridges: "no" })).toThrow("auto_update_bridges must be boolean");
    expect(manager.settings().auto_update_bridges).toBe(true);
    expect(existsSync(join(dir, "machine-settings.json"))).toBe(false);
  });

  it("writes the settings privately through a temporary file, and a new manager reads them back", async () => {
    const { dir, manager } = fixture();
    expect(manager.updateSettings({ auto_update_bridges: false })).toEqual({ auto_update_bridges: false });
    const path = join(dir, "machine-settings.json");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ auto_update_bridges: false });
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(existsSync(`${path}.tmp`)).toBe(false);
    const again = new MachineManager(dir, {} as PushService, {} as CompletionTracker, () => new Promise(() => {}));
    try { expect(again.settings().auto_update_bridges).toBe(false); } finally { await again.stop(); }
    expect(manager.updateSettings({})).toEqual({ auto_update_bridges: false });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ auto_update_bridges: false });
  });

  it("makes its state folder again when it is gone", () => {
    const { dir, manager } = fixture();
    rmSync(dir, { recursive: true, force: true });
    manager.updateSettings({ auto_update_bridges: true });
    expect(JSON.parse(readFileSync(join(dir, "machine-settings.json"), "utf8"))).toEqual({ auto_update_bridges: true });
    if (process.platform !== "win32") expect(statSync(dir).mode & 0o777).toBe(0o700);
  });
});

describe("updateBridge", () => {
  function bridge() {
    const f = fixture();
    const setup = restored(spyOn(f.manager, "setup").mockImplementation(() => ({ id: "setup-1" }) as SetupJob));
    return { ...f, setup };
  }

  it("refuses an unknown, address or herdr-core PC and one whose own Ovis is updating, before anything else", () => {
    const { manager, add, setup, herdr } = bridge();
    herdr(false, false);
    add("address", { kind: "address", address: "https://pc.invalid:7317" }); add("core", { kind: "hc" });
    add("busy", { kind: "ssh", herdr_profile_id: "profile" }, { ownJob: { id: "own", abort: new AbortController() } });
    expect(() => manager.updateBridge("missing")).toThrow("PC not found");
    expect(() => manager.updateBridge("address")).toThrow(ADDRESS_PC_UPDATES);
    expect(() => manager.updateBridge("core")).toThrow(HC_MACHINE_MANAGED);
    let refused: unknown;
    try { manager.updateBridge("busy"); } catch (error) { refused = error; }
    expect(refused).toBeInstanceOf(PcUpdateRefused);
    expect((refused as Error).message).toBe("This PC is already updating.");
    expect(setup).not.toHaveBeenCalled();
  });

  it("asks a PC added from herdr to be connected, then its bridge reviewed, before a release check", () => {
    for (const [connect, action] of [[false, "connect"], [true, "update_bridge"]] as const) {
      const { manager, add, setup, herdr } = bridge();
      herdr(connect, false);
      add("pc", { kind: "ssh", herdr_profile_id: "profile", remote_ovis: ovis({ latest_version: "0.6.0" }) });
      let refused: unknown;
      try { manager.updateBridge("pc"); } catch (error) { refused = error; }
      expect(refused).toBeInstanceOf(MachineActionRequired);
      expect((refused as MachineActionRequired).action).toBe(action);
      expect(setup).not.toHaveBeenCalled();
    }
  });

  it("clears a cancel by the person's own tap even when it then refuses a release past this app; a scheduled one keeps it", () => {
    const { manager, add, setup } = bridge();
    const newer = add("newer", { kind: "ssh", remote_ovis: ovis({ latest_version: "0.6.0" }) }, { updateCancelled: true });
    expect(() => manager.updateBridge("newer")).toThrow(NEWER);
    expect(newer.updateCancelled).toBe(false);
    expect(setup).not.toHaveBeenCalled();
    const kept = add("kept", { kind: "ssh" }, { updateCancelled: true });
    manager.updateBridge("kept", true);
    expect(kept.updateCancelled).toBe(true);
  });

  it("sets up the PC at its saved address as an automatic update, bound to the release shown or its last connect's", () => {
    const { manager, add, setup } = bridge();
    add("lab", { kind: "ssh", target: { destination: "me@lab.invalid", port: 2222 } }, { remoteRevision: R("f") });
    add("plain", { kind: "ssh" });
    expect(manager.updateBridge("lab", false, R("e"))).toEqual({ id: "setup-1" } as SetupJob);
    expect(setup.mock.calls[0]).toEqual([{ destination: "me@lab.invalid", port: 2222, machine_id: "lab", update_remote: true }, { auto: true, expectedRevision: R("e") }]);
    manager.updateBridge("lab");
    expect(setup.mock.calls[1]![1]).toEqual({ auto: true, expectedRevision: R("f") });
    manager.updateBridge("plain");
    expect(setup.mock.calls[2]).toEqual([{ destination: "me@plain.invalid", machine_id: "plain", update_remote: true }, { auto: true }]);
  });
});

describe("update: the Update tap on one PC", () => {
  function tapped() {
    const f = fixture();
    const install = restored(spyOn(f.manager, "install").mockImplementation(() => ({ id: "install-1" }) as PcInstallJob));
    const own = restored(spyOn(f.inside, "updateOwn").mockImplementation(() => "own-1"));
    const bridge = restored(spyOn(f.manager, "updateBridge").mockImplementation(() => ({ id: "bridge-1" }) as SetupJob));
    return { ...f, install, own, bridge };
  }
  const refusal = (run: () => unknown): Error => { try { run(); } catch (error) { return error as Error; } throw new Error("not refused"); };

  it("refuses a PC already updating in any way, with nothing started", () => {
    const { manager, inside, add, install, own, bridge } = tapped();
    const ready = { kind: "ssh" as const, state: "connected" as const };
    add("queued", ready, { ownOffer: offered() }); inside.updateQueued.set("queued", Symbol("queued"));
    add("auto", ready, { ownOffer: offered() }); inside.autoQueued.add("auto");
    add("own", ready, { ownOffer: offered(), ownJob: { id: "o", abort: new AbortController() } });
    add("job", ready, { ownOffer: offered() }); job(inside, "j", "job");
    add("install", ready, { ownOffer: offered() });
    restored(spyOn(inside.installer, "runningFor").mockImplementation((id: string) => id === "install" ? { id: "i" } : undefined));
    for (const id of ["queued", "auto", "own", "job", "install"]) {
      const error = refusal(() => manager.update(id));
      expect(error).toBeInstanceOf(PcUpdateRefused);
      expect(error.message).toBe("This PC is already updating.");
    }
    expect(() => manager.update("missing")).toThrow("PC not found");
    expect(install).not.toHaveBeenCalled(); expect(own).not.toHaveBeenCalled(); expect(bridge).not.toHaveBeenCalled();
  });

  it("says why a PC has nothing to take, and refuses a release other than the one shown", () => {
    const { manager, add, install, own, bridge, herdr } = tapped();
    herdr(false, false);
    add("current", { kind: "ssh", state: "connected" });
    add("away", { kind: "ssh" });
    add("stuck", { kind: "ssh", remote_ovis: ovis({ updatable: false, reason: "its own words" }) });
    add("herdr", { kind: "ssh", herdr_profile_id: "profile", remote_ovis: ovis() });
    add("lab", { kind: "ssh", state: "connected" }, { ownOffer: offered(), offerRevision: R("a") });
    expect(refusal(() => manager.update("current")).message).toBe("This PC's Ovis is up to date.");
    expect(refusal(() => manager.update("away")).message).toBe("This PC is not connected; its update is offered once it is.");
    expect(refusal(() => manager.update("stuck")).message).toBe("its own words");
    expect(refusal(() => manager.update("herdr")).message).toBe(NOT_CONNECT_APPROVED);
    const changed = refusal(() => manager.update("lab", R("b")));
    expect(changed).toBeInstanceOf(PcUpdateRefused);
    expect(changed.message).toContain("offers another release now");
    expect(install).not.toHaveBeenCalled(); expect(own).not.toHaveBeenCalled(); expect(bridge).not.toHaveBeenCalled();
  });

  it("installs, asks the PC's own Ovis, or updates the bridge, each bound to the release shown", () => {
    const { manager, inside, add, install, own, bridge } = tapped();
    const stuck = ovis({ updatable: false, reason: "x" });
    add("restart", { kind: "ssh", remote_ovis: stuck }, { remoteRevision: R("c"), installFix: { mode: "restart", pid: 1, target: { destination: "me@restart.invalid" } } });
    add("replace", { kind: "ssh", remote_ovis: stuck }, { installFix: { mode: "replace", pid: 1, target: { destination: "me@replace.invalid" } } });
    const lab = add("lab", { kind: "ssh", state: "connected" }, { ownOffer: offered(), offerRevision: R("a") });
    add("away", { kind: "ssh", remote_ovis: ovis() }, { remoteRevision: R("b") });
    add("old", { kind: "ssh", action_required: "update_bridge" });
    expect(manager.update("restart")).toEqual({ job_id: "install-1" });
    expect(manager.update("restart", R("c"))).toEqual({ job_id: "install-1" });
    // an offer that names no release takes the one shown as it is
    expect(manager.update("replace", "shown")).toEqual({ job_id: "install-1" });
    expect(install.mock.calls).toEqual([[{ machine_id: "restart" }, R("c")], [{ machine_id: "restart" }, R("c")], [{ machine_id: "replace" }, "shown"]]);
    const address = add("address", { kind: "address", address: "https://pc.invalid:7317", state: "connected" }, { ownOffer: offered() });
    expect(manager.update("lab")).toEqual({ job_id: "own-1" });
    expect(manager.update("lab", R("a"))).toEqual({ job_id: "own-1" });
    expect(manager.update("address", R("e"))).toEqual({ job_id: "own-1" });
    expect(own.mock.calls).toEqual([[lab, R("a")], [lab, R("a")], [address, R("e")]]);
    expect(manager.update("away")).toEqual({ job_id: "bridge-1" });
    expect(manager.update("old")).toEqual({ job_id: "bridge-1" });
    expect(bridge.mock.calls).toEqual([["away", false, R("b")], ["old", false, undefined]]);
    expect(inside.updateQueued.size).toBe(0);
  });
});

describe("updateAll", () => {
  function all() {
    const f = fixture();
    const own = restored(spyOn(f.inside, "updateOwn").mockImplementation((runtime: Runtime) => { runtime.ownJob = { id: `own-${runtime.machine.id}`, abort: new AbortController() }; return `own-${runtime.machine.id}`; }));
    const finishes = new Map<string, { finish(): void }>();
    const bridge = restored(spyOn(f.manager, "updateBridge").mockImplementation((id: string) => {
      if (id === "broken") throw new Error("broken bridge");
      finishes.set(id, job(f.inside, `bridge-${id}`, id));
      return { id: `bridge-${id}` } as SetupJob;
    }));
    return { ...f, own, bridge, finishes };
  }

  it("starts, queues or skips each PC with an offer, saying why, and tells the list once", async () => {
    const { manager, inside, events, add, own, bridge, herdr, finishes } = all();
    herdr(false, false);
    add("nothing", { kind: "ssh" });
    const lab = add("lab", { kind: "ssh", state: "connected" }, { ownOffer: offered(), offerRevision: R("a") });
    add("away", { kind: "ssh", remote_ovis: ovis() }, { remoteRevision: R("b") });
    add("old", { kind: "ssh", action_required: "update_bridge" });
    add("busy", { kind: "ssh", state: "connected" }, { ownOffer: offered() }); inside.updateQueued.set("busy", Symbol("busy"));
    add("stuck", { kind: "ssh", remote_ovis: ovis({ updatable: false, reason: "its own words" }) });
    add("install", { kind: "ssh", remote_ovis: ovis({ updatable: false, reason: "x" }) }, { installFix: { mode: "replace", pid: 1, target: { destination: "me@install.invalid" } } });
    add("herdr", { kind: "ssh", herdr_profile_id: "profile", remote_ovis: ovis() });
    const result = manager.updateAll();
    expect(result.started).toEqual([{ machine_id: "lab", job_id: "own-lab" }, { machine_id: "away", job_id: "bridge-away" }]);
    expect(result.queued).toEqual(["old"]);
    expect(result.skipped).toEqual([
      { machine_id: "busy", reason: "This PC is already updating." },
      { machine_id: "stuck", reason: "its own words" },
      { machine_id: "install", reason: INSTALL_FROM_CARD },
      { machine_id: "herdr", reason: NOT_CONNECT_APPROVED },
    ]);
    expect(own.mock.calls).toEqual([[lab, R("a")]]);
    expect(bridge.mock.calls).toEqual([["away", false, R("b")]]);
    expect(inside.ownViaSetup).toEqual(new Set(["away"]));
    expect(inside.machines.get("old")!.machine.updating).toEqual({ job_id: "", step: "Waiting for the PCs before it to finish updating…", progress: null, queued: true });
    expect(events).toHaveLength(1);
    await turns(() => finishes.has("old"));
    expect(bridge.mock.calls[1]).toEqual(["old", false, undefined]);
    finishes.get("old")!.finish();
    await inside.autoChain;
  });

  it("lets four own updates run at once and three through a setup, queueing the rest in order", () => {
    const { manager, inside, add, own } = all();
    for (const id of ["a", "b", "c", "d", "e"]) add(id, { kind: "ssh", state: "connected" }, { ownOffer: offered(), offerRevision: R("a") });
    const first = manager.updateAll();
    expect(first.started.map((s) => s.machine_id)).toEqual(["a", "b", "c", "d"]);
    expect(first.queued).toEqual(["e"]);
    expect(inside.ownWaiting.map((w) => [w.id, w.shown])).toEqual([["e", R("a")]]);
    expect(inside.machines.get("e")!.machine.updating).toMatchObject({ queued: true });
    expect(own).toHaveBeenCalledTimes(4);

    const g = all();
    for (const id of ["p", "q", "r", "s"]) g.add(id, { kind: "ssh", remote_ovis: ovis() });
    const viaSetup = g.manager.updateAll();
    expect(viaSetup.started.map((s) => s.machine_id)).toEqual(["p", "q", "r"]);
    expect(viaSetup.queued).toEqual(["s"]);
    expect(g.inside.ownViaSetup).toEqual(new Set(["p", "q", "r"]));
  });

  it("frees a setup's place when its job ends and starts the next PC waiting", async () => {
    const { manager, inside, add, bridge, finishes } = all();
    for (const id of ["p", "q", "r", "s"]) add(id, { kind: "ssh", remote_ovis: ovis() }, { remoteRevision: R(id === "s" ? "d" : "c") });
    manager.updateAll();
    expect(bridge.mock.calls.map((call: unknown[]) => call[0])).toEqual(["p", "q", "r"]);
    finishes.get("p")!.finish();
    await turns(() => bridge.mock.calls.length === 4);
    expect(inside.ownViaSetup).toEqual(new Set(["q", "r", "s"]));
    expect(bridge.mock.calls[3]).toEqual(["s", false, R("d")]);
    expect(inside.updateQueued.has("s")).toBe(false);
  });

  it("frees a setup's place at once when its update cannot start", () => {
    const { manager, inside, add } = all();
    add("broken", { kind: "ssh", remote_ovis: ovis() });
    expect(manager.updateAll().skipped).toEqual([{ machine_id: "broken", reason: "broken bridge" }]);
    expect(inside.ownViaSetup.size).toBe(0);
  });
});

describe("nextOwn: the own updates waiting their turn", () => {
  function waiting() {
    const f = fixture();
    const calls: { id: string; shown?: string | undefined; queued: boolean; updating: unknown }[] = [];
    restored(spyOn(f.inside, "updateOwn").mockImplementation((runtime: Runtime, shown?: string) => {
      calls.push({ id: runtime.machine.id, shown, queued: f.inside.updateQueued.has(runtime.machine.id), updating: runtime.machine.updating });
      runtime.ownJob = { id: `own-${runtime.machine.id}`, abort: new AbortController() };
      return `own-${runtime.machine.id}`;
    }));
    const queue = (id: string, shown?: string) => { const token = Symbol(id); f.inside.updateQueued.set(id, token); f.inside.ownWaiting.push({ id, shown, token }); f.inside.machines.get(id)!.machine.updating = { job_id: "", step: "Waiting", progress: null, queued: true }; return token; };
    return { ...f, calls, queue };
  }

  it("starts a waiting PC once there is room, cleared of its place first, at the release it was queued for", () => {
    const { inside, events, add, calls, queue } = waiting();
    const lab = add("lab", { kind: "ssh", state: "connected" }, { ownOffer: offered(), offerRevision: R("a") });
    queue("lab", R("a"));
    inside.nextOwn();
    expect(calls).toEqual([{ id: "lab", shown: R("a"), queued: false, updating: null }]);
    expect(inside.ownWaiting).toHaveLength(0);
    expect(lab.ownJob?.id).toBe("own-lab");
    expect(events).toHaveLength(1);
  });

  it("drops a PC whose place was cancelled, whose offer changed or went, telling a changed release", () => {
    const { inside, add, calls, queue } = waiting();
    add("cancelled", { kind: "ssh", state: "connected" }, { ownOffer: offered(), offerRevision: R("a") });
    queue("cancelled", R("a")); inside.updateQueued.delete("cancelled");
    const changed = add("changed", { kind: "ssh", state: "connected" }, { ownOffer: offered(), offerRevision: R("b") });
    queue("changed", R("a"));
    const gone = add("gone", { kind: "ssh", state: "connected" });
    queue("gone");
    const refused = add("refused", { kind: "ssh", state: "connected" }, { ownOffer: offered({ updatable: false, reason: "no" }) });
    queue("refused");
    add("removed", { kind: "ssh", state: "connected" }, { ownOffer: offered() });
    queue("removed"); inside.machines.delete("removed");
    inside.nextOwn();
    expect(calls).toEqual([]);
    expect(inside.ownWaiting).toHaveLength(0);
    expect(inside.machines.get("cancelled")!.machine.updating).toMatchObject({ queued: true });
    expect(changed.machine.update_error).toBe(CHANGED_OFFER);
    expect(changed.machine.updating).toBeNull();
    expect(gone.machine.update_error ?? null).toBeNull();
    expect(gone.machine.updating).toBeNull();
    expect(refused.machine.updating).toBeNull();
    expect([...inside.updateQueued.keys()]).toEqual(["removed"]);
  });

  it("keeps a PC that needs a setup waiting while three setups run, and starts one behind it", () => {
    const { inside, add, calls, queue } = waiting();
    for (const id of ["x", "y", "z"]) inside.ownViaSetup.add(id);
    add("away", { kind: "ssh", remote_ovis: ovis() });
    add("lab", { kind: "ssh", state: "connected" }, { ownOffer: offered() });
    queue("away"); queue("lab");
    inside.nextOwn();
    expect(calls.map((c) => c.id)).toEqual(["lab"]);
    expect(inside.ownWaiting.map((w) => w.id)).toEqual(["away"]);
    expect(inside.updateQueued.has("away")).toBe(true);
  });

  it("tells why a waiting PC could not start", () => {
    const { manager, inside, add, queue } = waiting();
    restored(spyOn(manager, "updateBridge").mockImplementation(() => { throw new Error("no key for it"); }));
    const away = add("away", { kind: "ssh", remote_ovis: ovis() });
    queue("away");
    inside.nextOwn();
    expect(away.machine.update_error).toBe("no key for it");
    expect(inside.ownViaSetup.size).toBe(0);
  });
});

describe("queueUpdate: bridge updates one after another", () => {
  function queued() {
    const f = fixture();
    const finishes = new Map<string, { finish(): void }>();
    const calls: { id: string; shown?: string | undefined; updating: unknown; queued: boolean }[] = [];
    const called = Promise.withResolvers<void>();
    const failing = new Set<string>();
    const bridge = restored(spyOn(f.manager, "updateBridge").mockImplementation((id: string, _scheduled?: boolean, shown?: string) => {
      const runtime = f.inside.machines.get(id)!;
      calls.push({ id, shown, updating: runtime.machine.updating, queued: f.inside.updateQueued.has(id) });
      called.resolve();
      if (failing.has(id)) throw new Error(`${id} refused`);
      finishes.set(id, job(f.inside, `bridge-${id}`, id, { public: { id: `bridge-${id}`, machine_id: id, phase: "failed" } as unknown as SetupJob }));
      return { id: `bridge-${id}` } as SetupJob;
    }));
    return { ...f, bridge, calls, called: called.promise, finishes, failing };
  }

  it("updates each queued bridge in turn, cleared of its place first, the next only once the previous job ended", async () => {
    const { manager, inside, add, calls, called, finishes } = queued();
    add("a", { kind: "ssh", action_required: "update_bridge" }); add("b", { kind: "ssh", action_required: "update_bridge" });
    expect(manager.updateAll().queued).toEqual(["a", "b"]);
    expect(inside.updateQueued.size).toBe(2);
    await within(called, "the first update did not start");
    await turns(() => false);
    expect(calls).toEqual([{ id: "a", shown: undefined, updating: null, queued: false }]);
    finishes.get("a")!.finish();
    await turns(() => calls.length === 2);
    expect(calls.map((c) => c.id)).toEqual(["a", "b"]);
    finishes.get("b")!.finish();
    await inside.autoChain;
  });

  it("drops a place cancelled, a PC since connected or replaced, and tells an update that could not start", async () => {
    const { manager, inside, events, add, calls, failing } = queued();
    add("cancelled", { kind: "ssh", action_required: "update_bridge" });
    const connected = add("connected", { kind: "ssh", action_required: "update_bridge" });
    add("replaced", { kind: "ssh", action_required: "update_bridge" });
    const broken = add("broken", { kind: "ssh", action_required: "update_bridge" });
    failing.add("broken");
    manager.updateAll();
    expect(manager.cancelUpdate("cancelled")).toBe(true);
    Object.assign(connected, { ownOffer: offered() }); connected.machine.state = "connected";
    inside.machines.set("replaced", inside.runtime({ id: "replaced", name: "replaced", kind: "ssh", enabled: true, state: "disconnected", error: null, snapshot: null, target: { destination: "me@replaced.invalid" } }));
    events.length = 0;
    await inside.autoChain;
    expect(calls.map((c) => c.id)).toEqual(["broken"]);
    expect(broken.machine.update_error).toBe("broken refused");
    expect(connected.machine.updating).toBeNull();
    expect(inside.updateQueued.has("replaced")).toBe(true);
    expect(events.length).toBeGreaterThanOrEqual(2);
  });
});

describe("cancelUpdate", () => {
  it("stops the PC's own update first, then an install, a place in the queue, a running bridge update, an automatic one", () => {
    const { manager, inside, events, add } = fixture();
    const cancelJob = restored(spyOn(inside, "cancelJob").mockImplementation(() => {}));
    const install = restored(spyOn(inside.installer, "runningFor").mockImplementation((id: string) => id === "install" ? { id: "install-1" } : undefined));
    const cancelInstall = restored(spyOn(inside.installer, "cancel").mockImplementation(() => {}));
    const own = add("own", { kind: "ssh" }, { ownJob: { id: "o", abort: new AbortController() } });
    inside.updateQueued.set("own", Symbol("own"));
    add("install", { kind: "ssh" });
    const queued = add("queued", { kind: "ssh" });
    queued.machine.updating = { job_id: "", step: "Waiting", progress: null, queued: true };
    inside.updateQueued.set("queued", Symbol("queued"));
    const running = add("running", { kind: "ssh" });
    job(inside, "bridge-running", "running", { runtime: running, update: true });
    const plain = add("plain", { kind: "ssh" });
    job(inside, "setup-plain", "plain", { runtime: plain, update: false });
    const auto = add("auto", { kind: "ssh" });
    inside.autoQueued.add("auto");
    expect(() => manager.cancelUpdate("missing")).toThrow("PC not found");
    expect(manager.cancelUpdate("own")).toBe(true);
    expect(own.ownJob).toMatchObject({ asked: true });
    expect(own.ownJob!.abort.signal.aborted).toBe(true);
    expect(inside.updateQueued.has("own")).toBe(true);
    expect(manager.cancelUpdate("install")).toBe(true);
    expect(cancelInstall.mock.calls).toEqual([["install-1"]]);
    events.length = 0;
    expect(manager.cancelUpdate("queued")).toBe(true);
    expect(inside.updateQueued.has("queued")).toBe(false);
    expect(queued.machine.updating).toBeNull();
    expect(events).toHaveLength(1);
    expect(manager.cancelUpdate("running")).toBe(true);
    expect(cancelJob.mock.calls).toEqual([["bridge-running", false, true]]);
    expect(manager.cancelUpdate("plain")).toBe(false);
    expect(manager.cancelUpdate("auto")).toBe(true);
    expect(auto.updateCancelled).toBe(true);
    expect(install).toHaveBeenCalled();
  });
});

describe("updateOwn: a PC's own Ovis updating itself, asked from here", () => {
  type Installed = { body: unknown; auth: string | null; update: string | null };
  function ownOvis(revision: string) {
    const state = { installed: false, building: false, installs: [] as Installed[], refuse: null as null | (() => Response), onInstall: null as null | (() => void), onStatus: null as null | (() => void) };
    restored(spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url === `${OWN_URL}/api/updates/install`) {
        state.installs.push({ body: JSON.parse(init?.body as string), auth: headers.get("authorization"), update: headers.get("x-herdr-update") });
        state.onInstall?.();
        if (state.refuse) return state.refuse();
        if (!state.building) state.installed = true;
        return Response.json({ install_id: crypto.randomUUID() }, { status: 202 });
      }
      if (url === `${OWN_URL}/api/updates`) {
        const hook = state.onStatus; state.onStatus = null; hook?.();
        if (state.installed) return Response.json({ phase: "idle", available: false, current_revision: revision });
        if (state.building && state.installs.length > 0) return Response.json({ phase: "building", step: "build", available: true, current_revision: R("0"), latest_revision: revision });
        return Response.json({ phase: "idle", available: true, managed: true, revision_bound_install: true, latest_revision: revision, latest_version: "0.5.9", current_version: "0.5.8" });
      }
      throw new Error(`unexpected request ${url}`);
    }) as unknown as typeof fetch));
    return state;
  }
  function own(revision: string) {
    const ovisThere = ownOvis(revision);
    const f = fixture({ ownUpdate: { pollMs: 1 } });
    const runtime = f.add("lab", { kind: "ssh", state: "connected", update_error: "an earlier one" }, { endpoint: { url: OWN_URL, token: "tok" }, ownOffer: offered(), offerRevision: R("a") });
    return { ...f, ovisThere, runtime };
  }

  it("asks the PC's own Ovis for the release it offered, shows each step, and ends with the offer taken", async () => {
    const { inside, events, runtime, ovisThere } = own(R("a"));
    const next = restored(spyOn(inside, "nextOwn"));
    const id = inside.updateOwn(runtime);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(runtime.ownJob?.id).toBe(id);
    expect(runtime.machine.updating).toEqual({ job_id: id, step: "Asking this PC's own Ovis to update itself…", progress: null, ovis: true });
    expect(runtime.machine.update_error).toBeNull();
    expect(events.length).toBeGreaterThanOrEqual(1);
    await within(runtime.ownJob!.finished!, "the update did not end");
    expect(ovisThere.installs).toEqual([{ body: { expected_revision: R("a") }, auth: "Bearer tok", update: "1" }]);
    expect(runtime.ownOffer).toBeNull();
    expect(runtime.offerRevision).toBeUndefined();
    expect(runtime.ownJob).toBeUndefined();
    expect(runtime.machine.updating).toBeNull();
    expect(runtime.machine.update_error).toBeNull();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("installs the release shown, keeping the offer of another one", async () => {
    const { inside, runtime, ovisThere } = own(R("b"));
    inside.updateOwn(runtime, R("b"));
    await within(runtime.ownJob!.finished!, "the update did not end");
    expect(ovisThere.installs.map((i) => i.body)).toEqual([{ expected_revision: R("b") }]);
    expect(runtime.ownOffer).toEqual(offered());
    expect(runtime.offerRevision).toBe(R("a"));
  });

  it("tells the PC's refusal", async () => {
    const { inside, runtime, ovisThere } = own(R("a"));
    ovisThere.refuse = () => Response.json({ error: { code: "nope", message: "busy elsewhere" } }, { status: 409 });
    inside.updateOwn(runtime);
    await within(runtime.ownJob!.finished!, "the update did not end");
    expect(runtime.machine.update_error).toBe("That PC's Ovis refused to update: busy elsewhere");
    expect(runtime.ownJob).toBeUndefined();
    expect(runtime.machine.updating).toBeNull();
  });

  it("asks nothing of a PC moved to another address, disabled or removed since", async () => {
    for (const change of [(r: Runtime) => { r.machine.target = { destination: "me@moved.invalid" }; }, (r: Runtime) => { r.machine.enabled = false; }, (r: Runtime, i: Inside) => { i.machines.delete("lab"); }]) {
      const { inside, runtime, ovisThere } = own(R("a"));
      inside.updateOwn(runtime);
      const finished = runtime.ownJob!.finished!;
      change(runtime, inside);
      await within(finished, "the update did not end");
      expect(ovisThere.installs).toHaveLength(0);
      expect(runtime.machine.update_error).toBe("This PC is not connected; update it once it is back.");
    }
  });

  it("stops following a PC moved or failing while it updates, saying which", async () => {
    for (const [change, words] of [
      [(r: Runtime) => { r.machine.target = { destination: "me@moved.invalid" }; }, "This PC was removed or moved to another address, so its update is no longer followed."],
      [(r: Runtime) => { r.machine.state = "error"; r.machine.error = "boom"; }, "boom"],
      [(r: Runtime) => { r.machine.state = "error"; r.machine.error = null; }, "This PC stopped reconnecting."],
    ] as const) {
      const { inside, runtime, ovisThere } = own(R("a"));
      ovisThere.building = true;
      ovisThere.onInstall = () => change(runtime);
      inside.updateOwn(runtime);
      await within(runtime.ownJob!.finished!, "the update did not end");
      expect(runtime.machine.update_error).toBe(words);
    }
  });

  it("tells a cancel after the PC was asked, and keeps quiet on one before it was", async () => {
    const asked = own(R("a"));
    asked.ovisThere.building = true;
    const updating = Promise.withResolvers<void>();
    asked.manager.subscribe(() => { if (asked.runtime.machine.updating?.step.startsWith("This PC's own Ovis is updating itself")) updating.resolve(); }, { internal: true });
    asked.inside.updateOwn(asked.runtime);
    const finished = asked.runtime.ownJob!.finished!;
    await within(updating.promise, "the update was not seen running");
    expect(asked.manager.cancelUpdate("lab")).toBe(true);
    await within(finished, "the update did not end");
    expect(asked.runtime.machine.update_error).toBe(cancelledWords("continues"));

    const early = own(R("a"));
    early.ovisThere.onStatus = () => { early.manager.cancelUpdate("lab"); };
    early.inside.updateOwn(early.runtime);
    await within(early.runtime.ownJob!.finished!, "the update did not end");
    expect(early.ovisThere.installs).toHaveLength(0);
    expect(early.runtime.machine.update_error).toBeNull();
    expect(early.runtime.ownJob).toBeUndefined();
    expect(early.runtime.machine.updating).toBeNull();
  });

  it("tells no failure while the server stops", async () => {
    const { inside, runtime, ovisThere } = own(R("a"));
    ovisThere.onInstall = () => { inside.stopped = true; };
    ovisThere.refuse = () => Response.json({ error: { code: "nope", message: "no" } }, { status: 409 });
    inside.updateOwn(runtime);
    await within(runtime.ownJob!.finished!, "the update did not end");
    expect(runtime.machine.update_error).toBeNull();
    expect(runtime.ownJob).toBeUndefined();
  });

  it("leaves a newer update of the same PC alone when an older one ends", async () => {
    const { inside, runtime } = own(R("a"));
    const next = restored(spyOn(inside, "nextOwn"));
    const id = inside.updateOwn(runtime);
    const finished = runtime.ownJob!.finished!;
    const newer = { id: "newer", abort: new AbortController() };
    runtime.ownJob = newer;
    await within(finished, "the update did not end");
    expect(runtime.ownJob).toBe(newer);
    expect(runtime.machine.updating).toMatchObject({ job_id: id });
    expect(next).not.toHaveBeenCalled();
  });
});

describe("queueAutoUpdate: bridge updates started by this app", () => {
  function automatic() {
    const f = fixture();
    const calls: unknown[][] = [];
    const finishes = new Map<string, { finish(): void }>();
    const failing = new Set<string>();
    const bridge = restored(spyOn(f.manager, "updateBridge").mockImplementation((...args: unknown[]) => {
      const id = args[0] as string;
      calls.push(args);
      if (failing.has(id)) throw new Error("nope");
      finishes.set(id, job(f.inside, `auto-${id}`, id, { public: { id: `auto-${id}`, machine_id: id, phase: "failed" } as unknown as SetupJob }));
      return { id: `auto-${id}` } as SetupJob;
    }));
    const outdated = (id: string) => f.add(id, { kind: "ssh", state: "error", action_required: "update_bridge" });
    return { ...f, calls, finishes, failing, bridge, outdated };
  }

  it("queues a PC once, updates it scheduled, and frees its place when done", async () => {
    const { inside, calls, outdated, finishes } = automatic();
    outdated("lab");
    inside.queueAutoUpdate("lab"); inside.queueAutoUpdate("lab");
    expect(inside.autoQueued.has("lab")).toBe(true);
    await turns(() => calls.length > 0);
    finishes.get("lab")!.finish();
    await inside.autoChain;
    expect(calls).toEqual([["lab", true]]);
    expect(inside.autoQueued.has("lab")).toBe(false);
  });

  it("decides when its turn comes: nothing for a PC since cancelled, disabled, fixed, unapproved, busy, removed, or with the setting off", async () => {
    const changes: ((f: ReturnType<typeof automatic>, r: Runtime) => void)[] = [
      (f) => { f.manager.updateSettings({ auto_update_bridges: false }); },
      (_f, r) => { r.updateCancelled = true; },
      (_f, r) => { r.machine.enabled = false; },
      (_f, r) => { r.machine.action_required = null; },
      (f, r) => { r.machine.herdr_profile_id = "profile"; f.herdr(true, false); },
      (f) => { job(f.inside, "other", "lab", { public: { id: "other", machine_id: "lab", phase: "uploading" } as unknown as SetupJob }); },
      (f) => { f.inside.machines.delete("lab"); },
      (f) => { f.inside.stopped = true; },
    ];
    for (const change of changes) {
      const f = automatic();
      const runtime = f.outdated("lab");
      f.inside.queueAutoUpdate("lab");
      change(f, runtime);
      await f.inside.autoChain;
      expect(f.calls).toEqual([]);
      expect(f.inside.autoQueued.has("lab")).toBe(false);
      f.inside.stopped = false;
    }
  });

  it("logs an update that could not start, and frees its place", async () => {
    const { inside, calls, failing, outdated } = automatic();
    const logged = restored(spyOn(console, "error").mockImplementation(() => {}));
    outdated("lab");
    failing.add("lab");
    inside.queueAutoUpdate("lab");
    await inside.autoChain;
    expect(calls).toEqual([["lab", true]]);
    expect(logged.mock.calls).toEqual([["Automatic bridge update failed:", "nope"]]);
    expect(inside.autoQueued.has("lab")).toBe(false);
  });

  it("runs one at a time, in the same queue as the bridge updates asked for, which skip a PC it holds", async () => {
    const { manager, inside, calls, outdated, finishes } = automatic();
    outdated("auto"); outdated("asked");
    inside.queueAutoUpdate("auto");
    expect(manager.updateAll()).toEqual({ started: [], queued: ["asked"], skipped: [{ machine_id: "auto", reason: "This PC is already updating." }] });
    await turns(() => calls.length > 0);
    await turns(() => false);
    expect(calls).toEqual([["auto", true]]);
    finishes.get("auto")!.finish();
    await turns(() => calls.length === 2);
    expect(calls).toEqual([["auto", true], ["asked", false, undefined]]);
    finishes.get("asked")!.finish();
    await inside.autoChain;
  });
});
