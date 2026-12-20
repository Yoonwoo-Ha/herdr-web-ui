import { readMachineRoster, rosterPath } from "./roster.ts";
import { MACHINE_ACTIONS, type BridgeHealth, type Machine, type MachineRoster, type PcInstallJob, type PcInstallRequest, type SetupAction, type SetupJob, type SetupRequest } from "../protocol/machines.ts";
import type { HostHttp } from "./host-http.ts";

export interface SshCandidate {
  readonly name: string; readonly destination: string; readonly detail: string | null; readonly source: "ssh_config" | "tailscale";
  readonly tailnet?: string;
  /** the User the config sets (absent: none, so ssh uses the server account's name; null: a Match may set one) and its Port */
  readonly user?: string | null; readonly port?: number;
}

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
  /** POST /api/machines/address: pairs with another PC's Ovis at that https address by the six-digit code it shows, and adds it. */
  const addAddressPc = (address: string, code: string) => machineRequest<{ machine: Machine }>("/address", "POST", { address, code, actions: MACHINE_ACTIONS });
  const startMachineSetup = (request: SetupRequest) => machineRequest<SetupJob>("/setup", "POST", request);
  const fetchMachineSetup = (id: string) => machineRequest<SetupJob>(`/setup/${encodeURIComponent(id)}`);
  const answerMachineSetup = (id: string, action: SetupAction) => machineRequest<SetupJob>(`/setup/${encodeURIComponent(id)}`, "POST", action);
  /** Ovis installed on a PC over SSH with the official installer, pinned to this app's release (PcInstallJob) */
  const startPcInstall = (request: PcInstallRequest) => machineRequest<PcInstallJob>("/install", "POST", request);
  const fetchPcInstall = (id: string) => machineRequest<PcInstallJob>(`/install/${encodeURIComponent(id)}`);

  return {
    fetchBridgeHealth, fetchMachines, verifySourceBoot, machineRequest, askMachineRetry,
    findSshCandidates, addAddressPc, startMachineSetup, fetchMachineSetup,
    answerMachineSetup, startPcInstall, fetchPcInstall,
  };
}
