// Pins of MachineManager's updates group (offers, the update of a PC's own Ovis, its queue, cancel), on a real manager over
// a temp dir. Only the group's edges are stood in for: fetch to a PC's own Ovis, and updateOwn where a case is about who
// may start one.
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Machine, MachineEvent, PcUpdateOffer } from "../../../../packages/protocol/machines.ts";
import type { CompletionTracker } from "../../panes/completion.ts";
import type { PushService } from "../notify/push-payload.ts";
import { MachineManager } from "./machines.ts";
import { PcUpdateRefused, type Runtime } from "./machines-parts.ts";
import { cancelledWords } from "./pc-update.ts";

const R = (c: string) => c.repeat(40);
const OWN_URL = "http://own.invalid";

type Inside = {
  machines: Map<string, Runtime>; stopped: boolean;
  runtime(machine: Machine): Runtime; updateOffer(runtime: Runtime): PcUpdateOffer | null; watchOwnOffer(runtime: Runtime, generation: number): void;
  updateOwn(runtime: Runtime, shown?: string): string;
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

const offered = (over: Partial<PcUpdateOffer> = {}): PcUpdateOffer => ({ how: "own", current_version: "0.5.8", latest_version: "0.5.9", updatable: true, reason: null, ...over });

function fixture(options: ConstructorParameters<typeof MachineManager>[4] = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ovis-updates-pin-"));
  // a local read that never ends: no refresh of this PC's own panes emits during a pin
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, () => new Promise(() => {}), options);
  const inside = manager as unknown as Inside;
  const events: MachineEvent[] = [];
  manager.subscribe((event) => events.push(event), { internal: true });
  events.length = 0;
  cleanups.push(async () => { await manager.stop(); rmSync(dir, { recursive: true, force: true }); });
  const add = (id: string, machine: Partial<Machine>, extra: Partial<Runtime> = {}): Runtime => {
    const runtime = inside.runtime({ id, name: id, enabled: true, state: "disconnected", error: null, snapshot: null, kind: "address", address: `https://${id}.invalid:7317`, ...machine });
    Object.assign(runtime, extra);
    inside.machines.set(id, runtime);
    return runtime;
  };
  return { dir, manager, inside, events, add };
}

describe("updateOffer: what each PC is offered", () => {
  it("offers nothing for a disabled or disconnected PC, a herdr-core machine or one with nothing to update, and a connected PC its own Ovis's offer", () => {
    const { manager, inside, add } = fixture();
    const off = add("off", { enabled: false, state: "connected" }, { ownOffer: offered(), offerRevision: R("a") });
    const away = add("away", {}, { ownOffer: offered() });
    const core = add("core", { kind: "hc", state: "connected" }, { ownOffer: offered() });
    const bare = add("bare", { state: "connected" });
    const lab = add("lab", { state: "connected" }, { ownOffer: offered(), offerRevision: R("a") });
    const unnamed = add("unnamed", { state: "connected" }, { ownOffer: offered() });
    for (const runtime of [off, away, core, bare]) expect(inside.updateOffer(runtime), runtime.machine.id).toBeNull();
    expect(inside.updateOffer(lab)).toEqual({ ...offered(), revision: R("a") });
    expect(inside.updateOffer(unnamed)).toEqual({ ...offered(), revision: null });
    const listed = manager.list();
    expect(listed.find((m) => m.id === "lab")?.ovis_update).toEqual({ ...offered(), revision: R("a") });
    expect(listed.find((m) => m.id === "core")?.ovis_update).toBeUndefined();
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
    const runtime = add("address", { state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" } });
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
    const runtime = add("address", { state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" } });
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
    const busy = add("busy", { state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" } });
    busy.offerReading = busy.generation;
    inside.watchOwnOffer(busy, busy.generation);
    const away = add("away", { state: "connected" });
    inside.watchOwnOffer(away, away.generation);
    expect(asked).toHaveLength(0);
    expect(busy.offerTimer).toBeDefined();
    clearInterval(busy.offerTimer); clearInterval(away.offerTimer);
    inside.stopped = true;
    const late = add("late", { state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" } });
    inside.watchOwnOffer(late, late.generation);
    inside.stopped = false;
    expect(asked).toHaveLength(0);
    clearInterval(late.offerTimer);
  });

  it("reads none of a herdr-core machine, whose server is this app's own", async () => {
    const { asked } = ownStatus(() => status());
    const { inside, add } = fixture();
    const core = add("core", { kind: "hc", state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" } });
    inside.watchOwnOffer(core, core.generation);
    expect(asked).toHaveLength(0);
    expect(core.offerTimer).toBeUndefined();
  });

  it("takes an Ovis that does not answer as offering nothing", async () => {
    ownStatus(() => { throw new Error("connection reset"); });
    const { inside, events, add } = fixture();
    const runtime = add("address", { state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" }, ownOffer: offered(), offerRevision: R("a") });
    const ended = reads(runtime);
    inside.watchOwnOffer(runtime, runtime.generation);
    await ended(1);
    expect(runtime.ownOffer).toBeNull();
    expect(runtime.offerRevision).toBeUndefined();
    expect(events).toHaveLength(1);
    clearInterval(runtime.offerTimer);
  });
});

describe("update: the Update tap on one PC", () => {
  function tapped() {
    const f = fixture();
    const own = restored(spyOn(f.inside, "updateOwn").mockImplementation(() => "own-1"));
    return { ...f, own };
  }
  const refusal = (run: () => unknown): Error => { try { run(); } catch (error) { return error as Error; } throw new Error("not refused"); };

  it("refuses a PC already updating, with nothing started", () => {
    const { manager, add, own } = tapped();
    add("own", { state: "connected" }, { ownOffer: offered(), ownJob: { id: "o", abort: new AbortController() } });
    const error = refusal(() => manager.update("own"));
    expect(error).toBeInstanceOf(PcUpdateRefused);
    expect(error.message).toBe("This PC is already updating.");
    expect(() => manager.update("missing")).toThrow("PC not found");
    expect(own).not.toHaveBeenCalled();
  });

  it("says why a PC has nothing to take, and refuses a release other than the one shown", () => {
    const { manager, add, own } = tapped();
    add("current", { state: "connected" });
    add("away", {});
    add("stuck", { state: "connected" }, { ownOffer: offered({ updatable: false, reason: "its own words" }) });
    add("lab", { state: "connected" }, { ownOffer: offered(), offerRevision: R("a") });
    expect(refusal(() => manager.update("current")).message).toBe("This PC's Ovis is up to date.");
    expect(refusal(() => manager.update("away")).message).toBe("This PC is not connected; its update is offered once it is.");
    expect(refusal(() => manager.update("stuck")).message).toBe("its own words");
    const changed = refusal(() => manager.update("lab", R("b")));
    expect(changed).toBeInstanceOf(PcUpdateRefused);
    expect(changed.message).toContain("offers another release now");
    expect(own).not.toHaveBeenCalled();
  });

  it("asks the PC's own Ovis, bound to the release shown", () => {
    const { manager, add, own } = tapped();
    const lab = add("lab", { state: "connected" }, { ownOffer: offered(), offerRevision: R("a") });
    // an offer that names no release takes the one shown as it is
    const unnamed = add("unnamed", { state: "connected" }, { ownOffer: offered() });
    expect(manager.update("lab")).toEqual({ job_id: "own-1" });
    expect(manager.update("lab", R("a"))).toEqual({ job_id: "own-1" });
    expect(manager.update("unnamed", R("e"))).toEqual({ job_id: "own-1" });
    expect(own.mock.calls).toEqual([[lab, R("a")], [lab, R("a")], [unnamed, R("e")]]);
  });
});

describe("cancelUpdate", () => {
  it("stops the PC's own update, and says where there is none", () => {
    const { manager, add } = fixture();
    const own = add("own", {}, { ownJob: { id: "o", abort: new AbortController() } });
    add("plain", {});
    expect(() => manager.cancelUpdate("missing")).toThrow("PC not found");
    expect(manager.cancelUpdate("own")).toBe(true);
    expect(own.ownJob).toMatchObject({ asked: true });
    expect(own.ownJob!.abort.signal.aborted).toBe(true);
    expect(manager.cancelUpdate("plain")).toBe(false);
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
    const runtime = f.add("lab", { state: "connected", update_error: "an earlier one" }, { endpoint: { url: OWN_URL, token: "tok" }, ownOffer: offered(), offerRevision: R("a") });
    return { ...f, ovisThere, runtime };
  }

  it("asks the PC's own Ovis for the release it offered, shows each step, and ends with the offer taken", async () => {
    const { inside, events, runtime, ovisThere } = own(R("a"));
    const id = inside.updateOwn(runtime);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(runtime.ownJob?.id).toBe(id);
    expect(runtime.machine.updating).toEqual({ job_id: id, step: "Asking this PC's own Ovis to update itself…", ovis: true });
    expect(runtime.machine.update_error).toBeNull();
    expect(events.length).toBeGreaterThanOrEqual(1);
    await within(runtime.ownJob!.finished!, "the update did not end");
    expect(ovisThere.installs).toEqual([{ body: { expected_revision: R("a") }, auth: "Bearer tok", update: "1" }]);
    expect(runtime.ownOffer).toBeNull();
    expect(runtime.offerRevision).toBeUndefined();
    expect(runtime.ownJob).toBeUndefined();
    expect(runtime.machine.updating).toBeNull();
    expect(runtime.machine.update_error).toBeNull();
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

  it("asks nothing of a PC disabled or removed since", async () => {
    for (const change of [(r: Runtime) => { r.machine.enabled = false; }, (r: Runtime, i: Inside) => { i.machines.delete("lab"); }]) {
      const { inside, runtime, ovisThere } = own(R("a"));
      inside.updateOwn(runtime);
      const finished = runtime.ownJob!.finished!;
      change(runtime, inside);
      await within(finished, "the update did not end");
      expect(ovisThere.installs).toHaveLength(0);
      expect(runtime.machine.update_error).toBe("This PC is not connected; update it once it is back.");
    }
  });

  it("stops following a PC removed or failing while it updates, saying which", async () => {
    for (const [change, words] of [
      [(_: Runtime, i: Inside) => { i.machines.delete("lab"); }, "This PC was removed or moved to another address, so its update is no longer followed."],
      [(r: Runtime) => { r.machine.state = "error"; r.machine.error = "boom"; }, "boom"],
      [(r: Runtime) => { r.machine.state = "error"; r.machine.error = null; }, "This PC stopped reconnecting."],
    ] as const) {
      const { inside, runtime, ovisThere } = own(R("a"));
      ovisThere.building = true;
      ovisThere.onInstall = () => change(runtime, inside);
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
    const id = inside.updateOwn(runtime);
    const finished = runtime.ownJob!.finished!;
    const newer = { id: "newer", abort: new AbortController() };
    runtime.ownJob = newer;
    await within(finished, "the update did not end");
    expect(runtime.ownJob).toBe(newer);
    expect(runtime.machine.updating).toMatchObject({ job_id: id });
  });
});
