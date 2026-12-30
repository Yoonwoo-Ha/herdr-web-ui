import { readMachineRoster, rosterPath } from "./roster.ts";
import type { BridgeHealth, Machine, MachineRoster } from "../protocol/machines.ts";
import type { HostHttp } from "./host-http.ts";

export function createMachinesRequests(http: HostHttp) {
  const { getJson, apiFetch, errorFrom } = http;

  function fetchBridgeHealth(): Promise<BridgeHealth> { return getJson("/api/health?scope=bridge"); }
  async function fetchMachines(signal?: AbortSignal, full = false): Promise<Machine[]> {
    const { machines } = await readMachineRoster(async (path, init) => {
      const response = await apiFetch(path, init);
      if (!response.ok) throw await errorFrom("/api/machines", response);
      return await response.json() as MachineRoster;
    }, { signal, compact: !full });
    return machines;
  }

  /**
   * GET /api/machines?verify_source_boot: the roster, and the boot id of the server behind `machineId`
   * proved during this very request (packages/protocol/protocol.ts). Null when the server proves nothing: a
   * refusal, or an older server that ignored the query.
   */
  async function verifySourceBoot(machineId: string, signal: AbortSignal): Promise<{ machines: Machine[]; boot_id: string } | null> {
    const path = rosterPath({ verifySourceBoot: machineId });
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
    // x-herdr-update: an owner's actions on its PCs (updates, turning one on) need it, as this PC's own updates do
    const response = await apiFetch(`/api/machines${path}`, { method, headers: { "content-type": "application/json", "x-herdr-machine": "1", "x-herdr-update": "1" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) throw await errorFrom("/api/machines", response);
    return response.json() as Promise<T>;
  }
  /** POST /api/machines/address: pairs with another PC's Ovis at that https address by the six-digit code it shows, and adds it. No code is needed for a PC that lets this one in by its Tailscale login. */
  const addAddressPc = (address: string, code?: string) => machineRequest<{ machine: Machine }>("/address", "POST", { address, code });

  return {
    fetchBridgeHealth, fetchMachines, verifySourceBoot, machineRequest,
    addAddressPc,
  };
}
