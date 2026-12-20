import { ApiError } from "@ovis/sdk/host";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { UsageReport } from "../../../../packages/protocol/protocol.ts";
import { ALL_USAGE_MACHINES, mergeUsageReports, type UsageSourceSnapshot } from "../../../../packages/protocol/usage-merge.ts";
import { fetchSharedUsage, fetchUsage } from "./api.ts";

/** The server asks a provider at most every 5 minutes; a minute here only picks that up sooner. */
const POLL_MS = 60_000;
const CLIENT_SCOPED_SERVER_ID = /^(?:account|shell-pc)-([0-9a-f]{32})$/u;

/** The PC this page is, as its health names it: its relay ID and name. Null until known, or where the PC has no relay ID. */
export interface UsagePc {
  readonly id: string;
  readonly name: string;
}

export interface UsageMachine {
  readonly id: string;
  readonly name: string;
  readonly state: string;
  readonly kind?: "local" | "ssh" | "relay" | "hc" | "address" | undefined;
  readonly server_id?: string | undefined;
  readonly relay?: { readonly server_id: string } | undefined;
  readonly bridge_fallback?: true | undefined;
}

export type UsageFallbackReason = "offline" | "disabled" | "unsupported" | "unreachable";

export interface UsageSkippedPc {
  readonly machineId: string;
  readonly name: string;
  readonly reason: UsageFallbackReason;
}

export type UsageSourceStatus =
  | { readonly kind: "local" }
  | { readonly kind: "remote"; readonly machineId: string; readonly name: string }
  | { readonly kind: "fallback"; readonly machineId: string; readonly name: string; readonly reason: UsageFallbackReason }
  | { readonly kind: "all"; readonly included: readonly string[]; readonly skipped: readonly UsageSkippedPc[] };

export interface DeviceTime {
  readonly wall: number;
  readonly running: number;
}

export interface HeldReport {
  readonly report: UsageReport;
  readonly serverTime: string | undefined;
  readonly heardAt: DeviceTime;
}

export interface SilenceState {
  readonly since: number;
  readonly at: DeviceTime;
  readonly from: DeviceTime;
}

export function deviceTime(): DeviceTime {
  return { wall: Date.now(), running: performance.now() };
}

export function goneBy(from: DeviceTime, to: DeviceTime): number {
  return Math.max(0, to.wall - from.wall, to.running - from.running);
}

export function heldReport(held: HeldReport | null, next: UsageReport, heardAt: DeviceTime): HeldReport {
  const { server_time: serverTime, ...said } = next;
  return {
    report: held !== null && JSON.stringify(held.report) === JSON.stringify(said) ? held.report : said,
    serverTime,
    heardAt,
  };
}

/** Extracts a PC's global relay `server_id` when known (or from current `shell-pc-` or legacy `account-` IDs). */
export function usageMachineServerId(machine: Pick<UsageMachine, "id" | "server_id" | "relay">): string | null {
  const direct = machine.relay?.server_id ?? machine.server_id;
  if (typeof direct === "string" && direct.length > 0) return direct;
  const scoped = CLIENT_SCOPED_SERVER_ID.exec(machine.id);
  return scoped ? scoped[1]! : null;
}

/** Normalize both legacy desktop and current device IDs so saved preferences still match after migration. */
export function normalizeUsageSourceId(source: string): string {
  if (source === "" || source === LOCAL_MACHINE) return "";
  if (source === ALL_USAGE_MACHINES) return ALL_USAGE_MACHINES;
  const scoped = CLIENT_SCOPED_SERVER_ID.exec(source);
  return scoped ? scoped[1]! : source;
}

/** Whether a roster machine can answer `GET /api/machines/:id/usage/shared`. Excludes local, `hc` bridges, and fallback bridges. */
export function canReadUsageFromMachine(machine: UsageMachine): boolean {
  if (machine.id === LOCAL_MACHINE) return false;
  if (machine.kind === "hc") return false;
  if (machine.bridge_fallback === true) return false;
  return true;
}

/** Stable cross-device preference value to store for a remote machine (`server_id` preferred over host-local roster `id`). */
export function canonicalUsageSourceValue(machine: UsageMachine): string {
  if (machine.id === LOCAL_MACHINE) return "";
  return usageMachineServerId(machine) ?? machine.id;
}

function localMachineServerId(machines: readonly UsageMachine[]): string | null {
  const local = machines.find((machine) => machine.id === LOCAL_MACHINE);
  return local ? usageMachineServerId(local) : null;
}

function localMachineName(pc: UsagePc | null, machines: readonly UsageMachine[]): string {
  return machines.find((machine) => machine.id === LOCAL_MACHINE)?.name || pc?.name || "This PC";
}

function preferMachine(a: UsageMachine, b: UsageMachine): UsageMachine {
  const aConnected = a.state === "connected";
  const bConnected = b.state === "connected";
  if (aConnected !== bConnected) return aConnected ? a : b;
  const aClientScoped = CLIENT_SCOPED_SERVER_ID.test(a.id);
  const bClientScoped = CLIENT_SCOPED_SERVER_ID.test(b.id);
  if (aClientScoped !== bClientScoped) return aClientScoped ? b : a;
  return a;
}

/** Deduplicates remote eligible machines sharing the same `server_id` (e.g. direct + window/shell copy). */
export function eligibleUsageRemotes(machines: readonly UsageMachine[], pc: UsagePc | null = null): UsageMachine[] {
  const localSid = pc?.id ?? localMachineServerId(machines);
  const byKey = new Map<string, UsageMachine>();
  const order: string[] = [];
  for (const machine of machines) {
    if (!canReadUsageFromMachine(machine)) continue;
    const sid = usageMachineServerId(machine);
    if (localSid !== null && sid === localSid) continue;
    const dedupKey = sid ? `sid:${sid}` : `id:${machine.id}`;
    const existing = byKey.get(dedupKey);
    if (existing === undefined) {
      byKey.set(dedupKey, machine);
      order.push(dedupKey);
    } else {
      byKey.set(dedupKey, preferMachine(existing, machine));
    }
  }
  return order.map((key) => byKey.get(key)!);
}

export type ResolvedUsageSource =
  | { readonly mode: "local"; readonly slotKey: string }
  | {
    readonly mode: "remote";
    readonly slotKey: string;
    readonly machineId: string;
    readonly canonicalId: string;
    readonly name: string;
    readonly offline: boolean;
  }
  | {
    readonly mode: "all";
    readonly slotKey: string;
    readonly connected: readonly UsageMachine[];
    readonly offline: readonly UsageMachine[];
  };

export function resolveUsageSource(
  source: string,
  pc: UsagePc | null,
  machines: readonly UsageMachine[],
): ResolvedUsageSource {
  const normalized = normalizeUsageSourceId(source);
  if (normalized === "") return { mode: "local", slotKey: "" };
  const remotes = eligibleUsageRemotes(machines, pc);
  if (normalized === ALL_USAGE_MACHINES) {
    if (remotes.length === 0) return { mode: "local", slotKey: "" };
    return {
      mode: "all",
      slotKey: ALL_USAGE_MACHINES,
      connected: remotes.filter((machine) => machine.state === "connected"),
      offline: remotes.filter((machine) => machine.state !== "connected"),
    };
  }
  const localSid = pc?.id ?? localMachineServerId(machines);
  // Look up a saved roster ID in the full roster first so an offline duplicate alias still resolves
  // through its global `server_id` to the preferred connected alias (or back to this PC).
  const rawMatch = machines.find((machine) => machine.id === source);
  const rawSid = rawMatch ? usageMachineServerId(rawMatch) : null;
  const lookupSid = rawSid ?? normalized;
  if (localSid !== null && (lookupSid === localSid || normalized === localSid || source === localSid)) {
    return { mode: "local", slotKey: "" };
  }
  const matched = (rawSid !== null ? remotes.find((machine) => usageMachineServerId(machine) === rawSid) : undefined)
    ?? remotes.find((machine) => machine.id === source || usageMachineServerId(machine) === normalized);
  if (matched) {
    const canonicalId = canonicalUsageSourceValue(matched);
    return {
      mode: "remote",
      slotKey: canonicalId,
      machineId: matched.id,
      canonicalId,
      name: matched.name,
      offline: matched.state !== "connected",
    };
  }
  const offline = rawMatch !== undefined && rawMatch.state !== "connected";
  const name = rawMatch?.name ?? lookupSid;
  return { mode: "remote", slotKey: lookupSid, machineId: source, canonicalId: lookupSid, name, offline };
}

/** Whether a pane on `machineId` should display composer usage under the active `usageSource`. */
export function matchesUsageSource(
  source: string,
  machineId: string,
  pc: UsagePc | null = usagePc,
  machines: readonly UsageMachine[] = usageMachines,
): boolean {
  if (machineId === LOCAL_MACHINE) return true;
  const resolved = resolveUsageSource(source, pc, machines);
  const paneMachine = machines.find((machine) => machine.id === machineId);
  const paneSid = paneMachine ? usageMachineServerId(paneMachine) : null;
  if (resolved.mode === "all") {
    return resolved.connected.some((machine) => machine.id === machineId || (paneSid !== null && usageMachineServerId(machine) === paneSid));
  }
  if (resolved.mode === "remote") {
    if (resolved.machineId === machineId) return true;
    return paneSid !== null && paneSid === resolved.canonicalId;
  }
  return false;
}

export function usageSourceFallbackReason(error: unknown): UsageFallbackReason {
  if (error instanceof ApiError) {
    if (error.code === "usage_disabled" || error.status === 403) return "disabled";
    if (error.status === 404) return "unsupported";
    if (error.code === "machine_offline" || (error.status === 503 && error.code !== "usage_unavailable")) return "offline";
  }
  return "unreachable";
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException ? error.name === "AbortError" : error instanceof Error && error.name === "AbortError";
}

// ---- External PC & Machine Stores ----

let usagePc: UsagePc | null = null;
const pcListeners = new Set<() => void>();
let usageMachines: readonly UsageMachine[] = [];
const machinesListeners = new Set<() => void>();

export function getUsagePc(): UsagePc | null { return usagePc; }
export function getUsageMachines(): readonly UsageMachine[] { return usageMachines; }

export function subscribeUsagePc(listener: () => void): () => void {
  pcListeners.add(listener);
  return () => { pcListeners.delete(listener); };
}

export function subscribeUsageMachines(listener: () => void): () => void {
  machinesListeners.add(listener);
  return () => { machinesListeners.delete(listener); };
}

export function setUsagePc(pc: UsagePc | null): void {
  if (usagePc?.id === pc?.id && usagePc?.name === pc?.name) return;
  const switchedPc = usagePc !== null && pc !== null && usagePc.id !== pc.id;
  usagePc = pc;
  for (const listener of pcListeners) listener();
  if (switchedPc) {
    pendingLocalFetch = null;
    for (const slot of slots.values()) {
      slot.held = null;
      if (slot.listeners.size > 0 && isDocumentVisible()) void loadSlot(slot, false);
      else commitSlot(slot);
    }
    return;
  }
  onTopologyChanged();
}

export function setUsageMachines(machines: readonly UsageMachine[]): void {
  if (usageMachines.length === machines.length && usageMachines.every((machine, index) => {
    const next = machines[index]!;
    return machine.id === next.id
      && machine.name === next.name
      && machine.state === next.state
      && machine.kind === next.kind
      && machine.server_id === next.server_id
      && machine.relay?.server_id === next.relay?.server_id
      && machine.bridge_fallback === next.bridge_fallback;
  })) return;
  usageMachines = machines.map(({ id, name, state, kind, server_id, relay, bridge_fallback }) => ({
    id,
    name,
    state,
    ...(kind !== undefined ? { kind } : {}),
    ...(server_id !== undefined ? { server_id } : {}),
    ...(relay !== undefined ? { relay: { server_id: relay.server_id } } : {}),
    ...(bridge_fallback !== undefined ? { bridge_fallback } : {}),
  }));
  for (const listener of machinesListeners) listener();
  onTopologyChanged();
}

// ---- Single Shared Refcounted Usage Store ----

export interface UsageSlotSnapshot {
  readonly held: HeldReport | null;
  readonly status: UsageSourceStatus;
  readonly loading: boolean;
  readonly silence: SilenceState;
  readonly storageVersion: number;
}

interface UsageSlot {
  readonly key: string;
  readonly listeners: Set<() => void>;
  held: HeldReport | null;
  status: UsageSourceStatus;
  loading: boolean;
  silence: SilenceState;
  storageVersion: number;
  generation: number;
  localSeq: number;
  controller: AbortController | null;
  connectivitySig: string;
  snapshot: UsageSlotSnapshot;
}

interface PendingLocalFetch {
  readonly seq: number;
  readonly refresh: boolean;
  readonly controller: AbortController;
  consumers: number;
  readonly promise: Promise<UsageReport>;
}

const READINGS_STORAGE_KEY = "ovis.usage.readings";
const slots = new Map<string, UsageSlot>();
const pendingSnapshots = new Map<string, { readonly sig: string; readonly nameSig: string; readonly snapshot: UsageSlotSnapshot }>();
let pollTimer: ReturnType<typeof setInterval> | null = null;
let attachedWindow: Window | null = null;
let attachedDocument: Document | null = null;
let localFetchSeq = 0;
let pendingLocalFetch: PendingLocalFetch | null = null;
let localPersistHook: ((held: HeldReport, pc: UsagePc) => void) | null = null;

export function registerLocalPersistHook(hook: (held: HeldReport, pc: UsagePc) => void): void {
  localPersistHook = hook;
}

function initialStatusForKey(key: string): UsageSourceStatus {
  const resolved = resolveUsageSource(key, usagePc, usageMachines);
  if (resolved.mode === "local") return { kind: "local" };
  if (resolved.mode === "all") {
    return {
      kind: "all",
      included: [localMachineName(usagePc, usageMachines), ...resolved.connected.map((machine) => machine.name)],
      skipped: resolved.offline.map((machine) => ({ machineId: machine.id, name: machine.name, reason: "offline" })),
    };
  }
  return { kind: "remote", machineId: resolved.machineId, name: resolved.name };
}

function connectivitySignature(key: string): string {
  const resolved = resolveUsageSource(key, usagePc, usageMachines);
  if (resolved.mode === "local") return "local";
  if (resolved.mode === "remote") return `remote:${resolved.machineId}:${resolved.offline ? "0" : "1"}`;
  return `all:${resolved.connected.map((m) => m.id).sort().join(",")}|${resolved.offline.map((m) => m.id).sort().join(",")}`;
}

function liveStatus(status: UsageSourceStatus, slotKey: string): UsageSourceStatus {
  if (status.kind === "local") return status;
  if (status.kind === "remote" || status.kind === "fallback") {
    const matched = usageMachines.find((machine) => machine.id === status.machineId || usageMachineServerId(machine) === slotKey);
    const liveName = matched?.name ?? status.name;
    return status.name === liveName ? status : { ...status, name: liveName };
  }
  return status;
}

function commitSlot(slot: UsageSlot): void {
  slot.snapshot = {
    held: slot.held,
    status: liveStatus(slot.status, slot.key),
    loading: slot.loading,
    silence: slot.silence,
    storageVersion: slot.storageVersion,
  };
  for (const listener of slot.listeners) listener();
}

function isDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

function abortError(): Error {
  return typeof DOMException !== "undefined" ? new DOMException("The operation was aborted.", "AbortError") : Object.assign(new Error("Aborted"), { name: "AbortError" });
}

function coalescedFetchLocal(refresh: boolean, callerSignal: AbortSignal): { readonly seq: number; readonly promise: Promise<UsageReport> } {
  if (callerSignal.aborted) {
    return { seq: ++localFetchSeq, promise: Promise.reject(abortError()) };
  }
  let entry = pendingLocalFetch !== null && (!refresh || pendingLocalFetch.refresh) ? pendingLocalFetch : null;
  if (entry === null) {
    const controller = new AbortController();
    const seq = ++localFetchSeq;
    const raw = fetchUsage(refresh, controller.signal);
    entry = { seq, refresh, controller, consumers: 0, promise: raw };
    pendingLocalFetch = entry;
    const created = entry;
    const clear = (): void => { if (pendingLocalFetch === created) pendingLocalFetch = null; };
    void raw.then(clear, clear);
  }
  const shared = entry;
  shared.consumers += 1;
  const promise = new Promise<UsageReport>((resolve, reject) => {
    let settled = false;
    const release = (abortedByCaller: boolean): void => {
      if (settled) return;
      settled = true;
      callerSignal.removeEventListener("abort", onAbort);
      shared.consumers = Math.max(0, shared.consumers - 1);
      if (abortedByCaller && shared.consumers === 0) {
        if (pendingLocalFetch === shared) pendingLocalFetch = null;
        shared.controller.abort();
      }
    };
    const onAbort = (): void => {
      release(true);
      reject(abortError());
    };
    callerSignal.addEventListener("abort", onAbort, { once: true });
    shared.promise.then(
      (report) => {
        if (settled) return;
        release(false);
        resolve(report);
      },
      (error: unknown) => {
        if (settled) return;
        release(false);
        reject(error);
      },
    );
  });
  return { seq: shared.seq, promise };
}

function feedLocalSlot(next: UsageReport, heardAt: DeviceTime, seq: number): void {
  const localSlot = slots.get("");
  if (localSlot && seq < localSlot.localSeq) return;
  if (usagePc !== null && localPersistHook !== null) {
    localPersistHook(heldReport(null, next, heardAt), usagePc);
  }
  if (!localSlot || localSlot.listeners.size === 0) return;
  localSlot.localSeq = seq;
  localSlot.held = heldReport(localSlot.held, next, heardAt);
  localSlot.status = { kind: "local" };
  localSlot.silence = { since: 0, at: heardAt, from: heardAt };
  localSlot.loading = false;
  commitSlot(localSlot);
}

async function loadSlot(slot: UsageSlot, refresh: boolean): Promise<void> {
  if (slot.listeners.size === 0) return;
  const current = ++slot.generation;
  slot.controller?.abort();
  const controller = new AbortController();
  slot.controller = controller;
  slot.loading = true;
  const askedAt = deviceTime();
  slot.silence = {
    since: Math.max(slot.silence.since + Math.max(0, askedAt.running - slot.silence.at.running), goneBy(slot.silence.from, askedAt)),
    at: askedAt,
    from: slot.silence.from,
  };
  const resolved = resolveUsageSource(slot.key, usagePc, usageMachines);
  slot.connectivitySig = connectivitySignature(slot.key);
  commitSlot(slot);

  try {
    if (resolved.mode === "all") {
      const localName = localMachineName(usagePc, usageMachines);
      const localReq = coalescedFetchLocal(refresh, controller.signal);
      const remotePromises = resolved.connected.map(async (machine) => {
        try {
          const report = await fetchSharedUsage(machine.id, refresh, controller.signal);
          return { ok: true as const, machine, report, heardAt: deviceTime() };
        } catch (error) {
          if (isAbortError(error)) return { ok: false as const, machine, aborted: true as const };
          return { ok: false as const, machine, aborted: false as const, reason: usageSourceFallbackReason(error) };
        }
      });

      const [localResult, remoteResults] = await Promise.all([
        localReq.promise.then(
          (report) => {
            const heardAt = deviceTime();
            if (!controller.signal.aborted) feedLocalSlot(report, heardAt, localReq.seq);
            return { ok: true as const, report, heardAt };
          },
          (error: unknown) => ({ ok: false as const, aborted: isAbortError(error), reason: usageSourceFallbackReason(error) }),
        ),
        Promise.all(remotePromises),
      ]);
      if (current !== slot.generation || controller.signal.aborted) return;

      const snapshots: UsageSourceSnapshot[] = [];
      const included: string[] = [];
      const skipped: UsageSkippedPc[] = resolved.offline.map((machine) => ({
        machineId: machine.id,
        name: machine.name,
        reason: "offline",
      }));

      if (localResult.ok) {
        snapshots.push({
          machineId: "",
          machineName: localName,
          isLocal: true,
          report: localResult.report,
          serverTime: localResult.report.server_time,
          heardAtMs: localResult.heardAt.wall,
        });
        included.push(localName);
      } else if (!localResult.aborted) {
        skipped.unshift({ machineId: LOCAL_MACHINE, name: localName, reason: localResult.reason });
      }
      for (const remote of remoteResults) {
        if (remote.ok) {
          snapshots.push({
            machineId: remote.machine.id,
            machineName: remote.machine.name,
            isLocal: false,
            report: remote.report,
            serverTime: remote.report.server_time,
            heardAtMs: remote.heardAt.wall,
          });
          included.push(remote.machine.name);
        } else if (!remote.aborted) {
          skipped.push({ machineId: remote.machine.id, name: remote.machine.name, reason: remote.reason });
        }
      }

      const heardAt = deviceTime();
      if (snapshots.length > 0) {
        const merged = mergeUsageReports(snapshots, heardAt.wall);
        slot.held = heldReport(slot.held, merged, heardAt);
        slot.silence = { since: 0, at: heardAt, from: heardAt };
      }
      slot.status = { kind: "all", included, skipped };
      return;
    }

    if (resolved.mode === "remote") {
      let fallbackReason: UsageFallbackReason | null = resolved.offline ? "offline" : null;
      if (fallbackReason === null) {
        try {
          const next = await fetchSharedUsage(resolved.machineId, refresh, controller.signal);
          if (current !== slot.generation || controller.signal.aborted) return;
          const heardAt = deviceTime();
          slot.held = heldReport(slot.status.kind === "remote" && slot.status.machineId === resolved.machineId ? slot.held : null, next, heardAt);
          slot.status = { kind: "remote", machineId: resolved.machineId, name: resolved.name };
          slot.silence = { since: 0, at: heardAt, from: heardAt };
          return;
        } catch (error) {
          if (isAbortError(error)) return;
          fallbackReason = usageSourceFallbackReason(error);
        }
      }
      const fallbackStatus: UsageSourceStatus = {
        kind: "fallback",
        machineId: resolved.machineId,
        name: resolved.name,
        reason: fallbackReason,
      };
      try {
        const localReq = coalescedFetchLocal(refresh, controller.signal);
        const localNext = await localReq.promise;
        if (current !== slot.generation || controller.signal.aborted) return;
        const heardAt = deviceTime();
        slot.held = heldReport(slot.status.kind !== "remote" ? slot.held : null, localNext, heardAt);
        slot.status = fallbackStatus;
        slot.silence = { since: 0, at: heardAt, from: heardAt };
        if (usagePc !== null && localPersistHook !== null) localPersistHook(slot.held, usagePc);
      } catch {
        if (current !== slot.generation || controller.signal.aborted) return;
        // Never label a previously held remote report as local fallback when the local read also fails.
        if (slot.status.kind === "remote") slot.held = null;
        slot.status = fallbackStatus;
      }
      return;
    }

    // Local mode
    const localReq = coalescedFetchLocal(refresh, controller.signal);
    const next = await localReq.promise;
    if (current !== slot.generation || controller.signal.aborted) return;
    if (localReq.seq < slot.localSeq) return;
    const heardAt = deviceTime();
    slot.localSeq = localReq.seq;
    slot.held = heldReport(slot.status.kind !== "remote" ? slot.held : null, next, heardAt);
    slot.status = { kind: "local" };
    slot.silence = { since: 0, at: heardAt, from: heardAt };
    if (usagePc !== null && localPersistHook !== null) localPersistHook(slot.held, usagePc);
  } catch {
    // Transient network errors preserve the held report while `silence` continues aging it.
  } finally {
    if (current === slot.generation) {
      slot.loading = false;
      commitSlot(slot);
    }
  }
}

function reloadActiveSlots(refresh: boolean): void {
  pendingLocalFetch = null;
  for (const slot of slots.values()) {
    if (slot.listeners.size > 0) void loadSlot(slot, refresh);
  }
}

function onVisibilityChange(): void {
  if (isDocumentVisible()) {
    ensurePollTimer();
    reloadActiveSlots(false);
  } else {
    stopPollTimer();
  }
}

function onUsageChangedEvent(): void {
  if (isDocumentVisible()) reloadActiveSlots(true);
}

function onStorageEvent(event: StorageEvent): void {
  if (event.key !== null && event.key !== READINGS_STORAGE_KEY) return;
  for (const slot of slots.values()) {
    if (slot.listeners.size > 0) {
      slot.storageVersion += 1;
      commitSlot(slot);
    }
  }
}

function onTopologyChanged(): void {
  for (const slot of slots.values()) {
    if (slot.listeners.size === 0) continue;
    const nextSig = connectivitySignature(slot.key);
    if (nextSig !== slot.connectivitySig) {
      slot.connectivitySig = nextSig;
      if (isDocumentVisible()) void loadSlot(slot, false);
      else commitSlot(slot);
    } else {
      // Name-only updates refresh live labels without re-fetching or resetting timers.
      commitSlot(slot);
    }
  }
}

function ensurePollTimer(): void {
  if (pollTimer !== null || !isDocumentVisible() || slots.size === 0) return;
  pollTimer = setInterval(() => {
    if (isDocumentVisible()) reloadActiveSlots(false);
  }, POLL_MS);
}

function stopPollTimer(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function attachGlobalListeners(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (attachedWindow === window && attachedDocument === document) return;
  detachGlobalListeners();
  attachedWindow = window;
  attachedDocument = document;
  attachedDocument.addEventListener("visibilitychange", onVisibilityChange);
  attachedWindow.addEventListener("herdr-usage-changed", onUsageChangedEvent);
  attachedWindow.addEventListener("storage", onStorageEvent);
}

function detachGlobalListeners(): void {
  if (attachedDocument !== null) {
    attachedDocument.removeEventListener("visibilitychange", onVisibilityChange);
    attachedDocument = null;
  }
  if (attachedWindow !== null) {
    attachedWindow.removeEventListener("herdr-usage-changed", onUsageChangedEvent);
    attachedWindow.removeEventListener("storage", onStorageEvent);
    attachedWindow = null;
  }
}

function getOrCreateSlot(key: string): UsageSlot {
  let slot = slots.get(key);
  if (slot) return slot;
  const opened = deviceTime();
  const status = initialStatusForKey(key);
  const silence: SilenceState = { since: 0, at: opened, from: opened };
  const loading = isDocumentVisible();
  slot = {
    key,
    listeners: new Set(),
    held: null,
    status,
    loading,
    silence,
    storageVersion: 0,
    generation: 0,
    localSeq: 0,
    controller: null,
    connectivitySig: connectivitySignature(key),
    snapshot: { held: null, status, loading, silence, storageVersion: 0 },
  };
  slots.set(key, slot);
  return slot;
}

const DISABLED_SNAPSHOT: UsageSlotSnapshot = {
  held: null,
  status: { kind: "local" },
  loading: false,
  silence: { since: 0, at: { wall: 0, running: 0 }, from: { wall: 0, running: 0 } },
  storageVersion: 0,
};

export function getDisabledUsageSnapshot(): UsageSlotSnapshot {
  return DISABLED_SNAPSHOT;
}

export function getUsageSlotSnapshot(sourceKey: string): UsageSlotSnapshot {
  const existing = slots.get(sourceKey);
  if (existing) return existing.snapshot;
  const sig = `${connectivitySignature(sourceKey)}|${isDocumentVisible() ? "1" : "0"}`;
  const nameSig = `${usagePc?.name ?? ""}|${usageMachines.map((m) => `${m.id}:${m.name}`).join(",")}`;
  const cached = pendingSnapshots.get(sourceKey);
  if (cached && cached.sig === sig && cached.nameSig === nameSig) return cached.snapshot;
  const status = initialStatusForKey(sourceKey);
  const snapshot: UsageSlotSnapshot = {
    held: null,
    status,
    loading: isDocumentVisible(),
    silence: { since: 0, at: { wall: 0, running: 0 }, from: { wall: 0, running: 0 } },
    storageVersion: 0,
  };
  pendingSnapshots.set(sourceKey, { sig, nameSig, snapshot });
  if (pendingSnapshots.size > 16) {
    const oldest = pendingSnapshots.keys().next().value;
    if (oldest !== undefined) pendingSnapshots.delete(oldest);
  }
  return snapshot;
}

export function subscribeUsageSlot(sourceKey: string, listener: () => void): () => void {
  pendingSnapshots.delete(sourceKey);
  const slot = getOrCreateSlot(sourceKey);
  const wasEmpty = slot.listeners.size === 0;
  slot.listeners.add(listener);
  attachGlobalListeners();
  if (wasEmpty && isDocumentVisible()) {
    ensurePollTimer();
    void loadSlot(slot, false);
  }
  return () => {
    slot.listeners.delete(listener);
    if (slot.listeners.size === 0) {
      slot.generation++;
      slot.controller?.abort();
      slot.controller = null;
      slots.delete(sourceKey);
      if (slots.size === 0) {
        pendingLocalFetch = null;
        stopPollTimer();
        detachGlobalListeners();
      }
    }
  };
}

/** Forces an immediate refresh across all active usage consumers (popover, composer, Settings). */
export function refreshUsageStore(sourceKey?: string): void {
  pendingLocalFetch = null;
  if (sourceKey !== undefined) {
    const target = slots.get(sourceKey);
    if (target && target.listeners.size > 0) void loadSlot(target, true);
    // Also refresh sibling active slots (e.g. local AgentsSettings beside UsagePage) so every surface stays aligned.
    for (const slot of slots.values()) {
      if (slot !== target && slot.listeners.size > 0) void loadSlot(slot, true);
    }
    return;
  }
  reloadActiveSlots(true);
}
