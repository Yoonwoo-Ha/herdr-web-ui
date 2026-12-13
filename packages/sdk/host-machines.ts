import { readMachineRoster, rosterPath } from "./roster.ts";
import { MACHINE_ACTIONS, type BridgeHealth, type Machine, type MachineRoster, type PcInstallJob, type PcInstallRequest, type SetupAction, type SetupJob, type SetupRequest } from "../protocol/machines.ts";
import { ApiError, type HostHttp } from "./host-http.ts";

export interface SshCandidate {
  readonly name: string; readonly destination: string; readonly detail: string | null; readonly source: "ssh_config" | "tailscale";
  readonly tailnet?: string;
  /** the User the config sets (absent: none, so ssh uses the server account's name; null: a Match may set one) and its Port */
  readonly user?: string | null; readonly port?: number;
}

export interface TailnetPc { readonly name: string; readonly url: string; readonly relay: string | null; readonly outdated: boolean; readonly server_id?: string | null }

/** Another PC of the account as the page read it from the account's directory: its key checked against its id here too. */
export interface AccountPcEntry { readonly server_id: string; readonly server_public_key: string; readonly relay: string; readonly name: string }

export type AccountPcSignLine = { readonly ready: true; readonly retained: readonly string[] } | { readonly id: string; readonly server_id: string; readonly nonce: string };

/** `offline`: the relay said no PC answered; `unreachable`: anything else kept its answer away (apps/host/services/machines/relay-pc.ts VouchedSupport). */
export type AccountPcState = "ready" | "outdated" | "offline" | "unreachable";

export function createMachinesRequests(http: HostHttp) {
  const { getJson, apiFetch, errorFrom } = http;

  function fetchBridgeHealth(): Promise<BridgeHealth> { return getJson("/api/health?scope=bridge"); }
  async function fetchMachines(signal?: AbortSignal, full = false): Promise<Machine[]> {
    const { machines } = await readMachineRoster(async (path, init) => {
      const response = await apiFetch(path, init);
      if (!response.ok) throw await errorFrom("/api/machines", response);
      return await response.json() as MachineRoster;
    }, { signal, compact: !full, actions: true });
    return machines;
  }

  /**
   * GET /api/machines?verify_source_boot: the roster, and the boot id of the server behind `machineId`
   * proved during this very request (packages/protocol/protocol.ts). Null when the server proves nothing: a
   * refusal, or an older server that ignored the query.
   */
  async function verifySourceBoot(machineId: string, signal: AbortSignal): Promise<{ machines: Machine[]; boot_id: string } | null> {
    const path = rosterPath({ verifySourceBoot: machineId, actions: true });
    const bounded = new AbortController();
    const end = () => bounded.abort();
    const timer = setTimeout(end, 20_000);
    if (signal.aborted) end();
    else signal.addEventListener("abort", end, { once: true });
    try {
      const response = await apiFetch(path, { signal: bounded.signal, cache: "no-store" });
      if (!response.ok) return null;
      const body = (await response.json()) as MachineRoster;
      const proof = body.verified_source_boot;
      return proof?.machine_id === machineId && typeof proof.boot_id === "string" && proof.boot_id !== "" ? { machines: body.machines, boot_id: proof.boot_id } : null;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
    }
  }
  /**
   * This device showed relay PC `machineId`'s one-time notice of carrier `carrier` (Machine.security_notice,
   * security_carrier): that PC's server no longer owes it. An owner's action on its PCs, as machineRequest's are.
   */
  async function securityNoticeSeen(machineId: string, carrier: string): Promise<void> {
    const url = `/api/machines/${encodeURIComponent(machineId)}/security-notice-seen`;
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1", "x-herdr-update": "1" }, body: JSON.stringify({ carrier }) });
    if (!response.ok) throw await errorFrom(url, response);
  }
  async function machineRequest<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    // x-herdr-update: an owner's actions on its PCs (updates, turning one on, approving an install) need it, as this PC's own updates do
    const response = await apiFetch(`/api/machines${path}`, { method, headers: { "content-type": "application/json", "x-herdr-machine": "1", "x-herdr-update": "1" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) throw await errorFrom("/api/machines", response);
    return response.json() as Promise<T>;
  }
  /**
   * Asks the server to try a PC it is waiting to reconnect now: any read of a PC it has no connection to does
   * (machine-api.ts `retryNow`), and only then; it leaves a connected PC and one a setup holds alone. The answer is
   * that PC's roster or `machine_offline`, both expected; what the try finds arrives as the PC's next state.
   */
  async function askMachineRetry(id: string): Promise<void> {
    const url = `/api/machines/${encodeURIComponent(id)}/session`;
    const response = await apiFetch(url);
    if (!response.ok && response.status !== 503) throw await errorFrom(url, response);
    await response.body?.cancel();
  }

  const findSshCandidates = () => machineRequest<{ pcs: SshCandidate[] }>("/ssh-candidates");
  const findTailnetPcs = () => machineRequest<{ pcs: TailnetPc[] }>("/tailnet");
  /** POST /api/machines/address: pairs with another PC's Ovis at that https address by the six-digit code it shows, and adds it. */
  const addAddressPc = (address: string, code: string) => machineRequest<{ machine: Machine }>("/address", "POST", { address, code, actions: MACHINE_ACTIONS });

  const ACCOUNT_PC_RELAY = "/api/machines/relay/account";

  function openAccountPc(pc: Omit<AccountPcEntry, "name"> & { readonly direct?: readonly string[] | undefined; readonly name?: string | undefined }, publicKey: string, signal: AbortSignal, refusedPairing?: string, pressed = false): Promise<{ machine: Machine }> {
    return getJson(`${ACCOUNT_PC_RELAY}/open`, {
      method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" },
      body: JSON.stringify({ pc, public_key: publicKey, refused_pairing: refusedPairing, ...(pressed ? { pressed } : {}), actions: MACHINE_ACTIONS }), signal,
    });
  }

  function closeAccountPc(serverId: string, signal: AbortSignal): Promise<{ ok: true }> {
    return getJson(`${ACCOUNT_PC_RELAY}/close`, {
      method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" },
      body: JSON.stringify({ server_id: serverId }), signal,
    });
  }

  async function* accountPcSigns(publicKey: string, signal: AbortSignal): AsyncGenerator<AccountPcSignLine> {
    const url = `${ACCOUNT_PC_RELAY}/signs?public_key=${encodeURIComponent(publicKey)}`;
    const response = await apiFetch(url, { signal, cache: "no-store" });
    if (!response.ok || response.body === null) throw await errorFrom(url, response);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const cancel = () => { void reader.cancel().catch(() => { /* the stream already failed */ }); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      if (signal.aborted) return;
      let buffer = "";
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return;
        buffer += chunk.value;
        for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
          const line: unknown = JSON.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
          if (typeof line !== "object" || line === null) continue;
          if ("ready" in line && line.ready === true) {
            yield { ready: true, retained: "retained" in line && Array.isArray(line.retained) ? line.retained.filter((id): id is string => typeof id === "string") : [] };
          }
          else if ("id" in line && typeof line.id === "string" && "server_id" in line && typeof line.server_id === "string" && "nonce" in line && typeof line.nonce === "string") {
            yield { id: line.id, server_id: line.server_id, nonce: line.nonce };
          }
        }
      }
    } finally {
      signal.removeEventListener("abort", cancel);
      cancel();
      reader.releaseLock();
    }
  }

  async function answerAccountPcSign(id: string, signature: string, signal: AbortSignal): Promise<void> {
    const url = `${ACCOUNT_PC_RELAY}/sign`;
    const response = await apiFetch(url, {
      method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" },
      body: JSON.stringify({ id, signature }), signal,
    });
    if (!response.ok) throw await errorFrom(url, response);
  }

  const checkAccountPcs = (pcs: readonly AccountPcEntry[]) => machineRequest<{ pcs: { server_id: string; state: AccountPcState; retry_after_ms?: number }[] }>("/relay/account/check", "POST", { pcs });
  /** POST /api/machines/relay/account/start: the key this PC would hold for that PC, for the admission to name; ApiError `account_pc_outdated` for an older one. */
  const startAccountPc = (pc: AccountPcEntry) => machineRequest<{ ticket: string; key: string; label: string }>("/relay/account/start", "POST", { pc });
  /**
   * POST /api/machines/relay/account/pair: asks that PC through the relay, `onWaiting` told once that PC took the request
   * and waits for a member of the account to approve it on another device, and resolves with the PC once one did. Aborting
   * `signal` cancels it on this PC's server too. ApiError `account_pc_<failure>` otherwise.
   */
  async function pairAccountPc(ticket: string, onWaiting: () => void, signal: AbortSignal): Promise<Machine> {
    const url = "/api/machines/relay/account/pair";
    const response = await apiFetch(url, { method: "POST", signal, headers: { "content-type": "application/json", "x-herdr-machine": "1", "x-herdr-update": "1" }, body: JSON.stringify({ ticket }) });
    if (!response.ok || response.body === null) throw await errorFrom(url, response);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) throw new ApiError(url, 502, "The answer ended early", null);
      buffer += chunk.value;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = JSON.parse(buffer.slice(0, end)) as { waiting?: true; machine?: Machine; error?: { code: string; message: string } };
        buffer = buffer.slice(end + 1);
        if (line.waiting === true) onWaiting();
        if (line.machine) { void reader.cancel(); return line.machine; }
        if (line.error) { void reader.cancel(); throw new ApiError(url, 409, line.error.message, line.error.code); }
      }
    }
  }
  const startMachineSetup = (request: SetupRequest) => machineRequest<SetupJob>("/setup", "POST", request);
  const fetchMachineSetup = (id: string) => machineRequest<SetupJob>(`/setup/${encodeURIComponent(id)}`);
  const answerMachineSetup = (id: string, action: SetupAction) => machineRequest<SetupJob>(`/setup/${encodeURIComponent(id)}`, "POST", action);
  /** Ovis installed on a PC over SSH with the official installer, pinned to this app's release (PcInstallJob) */
  const startPcInstall = (request: PcInstallRequest) => machineRequest<PcInstallJob>("/install", "POST", request);
  const fetchPcInstall = (id: string) => machineRequest<PcInstallJob>(`/install/${encodeURIComponent(id)}`);

  return {
    fetchBridgeHealth, fetchMachines, verifySourceBoot, securityNoticeSeen, machineRequest, askMachineRetry,
    findSshCandidates, findTailnetPcs, addAddressPc, openAccountPc, closeAccountPc, accountPcSigns,
    answerAccountPcSign, checkAccountPcs, startAccountPc, pairAccountPc, startMachineSetup, fetchMachineSetup,
    answerMachineSetup, startPcInstall, fetchPcInstall,
  };
}
