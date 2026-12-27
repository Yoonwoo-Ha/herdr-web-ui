import type { Transport } from "../transport.ts";

const ID_PREFIX = "shell-pc-";

/** The sidebar row of the paired PC `serverId`: an id no PC's own server gives a machine (theirs are its own words). */
export function otherPcId(serverId: string): string {
  return `${ID_PREFIX}${serverId}`;
}

/** The relay ID of the PC a row of this list stands for, or null for any other machine. */
export function otherPcServer(machineId: string): string | null {
  return machineId.startsWith(ID_PREFIX) && machineId.length > ID_PREFIX.length ? machineId.slice(ID_PREFIX.length) : null;
}

/** A PC this list may show: one of this device's pairings, with what the front page's check last found of it. */
export interface OtherPcCandidate {
  readonly server_id: string;
  readonly name: string | null;
  readonly relay: string;
  /** the last finished check's finding object: a failed open is tried again only after a newer one that answered */
  readonly check?: { readonly kind: string } | undefined;
  /** On a PC-served page only this browser sign-in and this verified directory route can open the row. */
  readonly browser?: { readonly account: string; readonly signInId: string; readonly serverPublicKey: string };
  /** A browser-saved pairing in IndexedDB (migrated from legacy host relay-pcs or paired directly), opened without an account. */
  readonly saved?: {
    readonly deviceId?: string;
    readonly publicSpki?: string;
    readonly relay?: string;
    readonly serverPublicKey: string;
    readonly direct?: readonly string[] | undefined;
  };
}

/** A session to one PC: what routedTransport sends that PC's requests through. */
export type OtherPcTransport = Transport & {
  close(): void;
  readonly role?: "watch" | "drive" | undefined;
  readonly answeredRoute?: "relay" | "lan" | "tailscale" | undefined;
  readonly activeRelay?: string | undefined;
  readonly rttMs?: number | undefined;
  onLatencyChange?(listener: () => void): () => void;
};

/**
 * Opens a session with this device's saved key for the PC; rejects when it cannot (off, revoked, gone). `fatal`: the
 * PC turned this device away after it was in, so no later attempt can do better.
 */
export type OpenOtherPc = (serverId: string, signal: AbortSignal, fatal: (error: Error) => void, candidate: OtherPcCandidate) => Promise<OtherPcTransport>;
