/**
 * Read-only migration and cleanup for legacy host-stored relay PCs (`relay-pcs.json` and `relay-pcs/<id>.json`)
 * created before Ovis moved multi-PC relay connections directly into the browser (`OtherPcs`).
 *
 * Only exposed to the local owner window (`GET`/`DELETE /api/machines/legacy-relay`) so the browser can import
 * each ECDSA P-256 device key as a non-extractable key into its own IndexedDB device store and remove the legacy
 * disk files cleanly.
 */
import { lstatSync, readdirSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { validateOffer } from "../../../../packages/mux/relay-offer.ts";
import { isDirectCarrier, MAX_DIRECT_CARRIERS } from "../../../../packages/mux/relay-mux.ts";
import { privateStateRefusal, writePrivateState } from "../../platform/private-state.ts";

const SAFE_LEGACY_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface LegacyRelayPc {
  readonly id: string;
  readonly name: string;
  readonly server_id: string;
  readonly server_public_key: string;
  readonly relay: string;
  readonly device_id: string;
  readonly label: string;
  readonly public_spki: string;
  readonly private_pkcs8: string;
  readonly direct?: readonly string[];
}

interface StoredLegacyEntry {
  readonly id: string;
  readonly name?: string;
  readonly kind?: string;
}

interface SavedRelayKey {
  readonly v?: unknown;
  readonly offer?: unknown;
  readonly device_id?: unknown;
  readonly label?: unknown;
  readonly public_spki?: unknown;
  readonly private_pkcs8?: unknown;
  readonly direct?: unknown;
}

export interface LegacyRelayPcsSnapshot {
  readonly pcs: LegacyRelayPc[];
  /** False when any legacy index, directory, or regular key file could not be read cleanly (distinct from ENOENT absence). */
  readonly complete: boolean;
}

const isEnoent = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === "ENOENT";

/** An absent folder permits cleaning a stale index. A redirected or unreadable one does not. */
function inspectKeyDirectory(path: string): "ok" | "absent" | "unreadable" {
  try {
    const stat = lstatSync(path);
    return stat.isDirectory() && !stat.isSymbolicLink() ? "ok" : "unreadable";
  } catch (error) {
    return isEnoent(error) ? "absent" : "unreadable";
  }
}

function inspectOwnRegularFile(path: string): "ok" | "absent" | "skip" | "unreadable" {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) return "skip";
  } catch (error) {
    return isEnoent(error) ? "absent" : "unreadable";
  }
  return privateStateRefusal(path) === null ? "ok" : "unreadable";
}

function isRegularOwnFile(path: string): boolean {
  return inspectOwnRegularFile(path) === "ok";
}

function readLegacyNames(stateDir: string): { readonly names: Map<string, string>; readonly complete: boolean } {
  const names = new Map<string, string>();
  const indexPath = join(stateDir, "relay-pcs.json");
  const status = inspectOwnRegularFile(indexPath);
  if (status === "absent" || status === "skip") return { names, complete: true };
  if (status === "unreadable") return { names, complete: false };
  let text: string;
  try { text = readFileSync(indexPath, "utf8"); }
  catch (error) { return { names, complete: isEnoent(error) }; }
  try {
    const raw: unknown = JSON.parse(text);
    if (!Array.isArray(raw)) return { names, complete: false };
    for (const item of raw as StoredLegacyEntry[]) {
      if (typeof item?.id === "string" && SAFE_LEGACY_ID.test(item.id) && typeof item.name === "string" && item.name.trim() !== "") {
        names.set(item.id, item.name.trim());
      }
    }
    return { names, complete: true };
  } catch {
    return { names, complete: false };
  }
}

function parseLegacyKeyFile(id: string, keyPath: string, indexName: string | undefined): { readonly kind: "pc"; readonly pc: LegacyRelayPc } | { readonly kind: "absent" | "unreadable" } {
  const status = inspectOwnRegularFile(keyPath);
  if (status === "absent" || status === "skip") return { kind: "absent" };
  if (status === "unreadable") return { kind: "unreadable" };
  let text: string;
  try { text = readFileSync(keyPath, "utf8"); }
  catch (error) { return { kind: isEnoent(error) ? "absent" : "unreadable" }; }
  let saved: SavedRelayKey;
  try { saved = JSON.parse(text) as SavedRelayKey; } catch { return { kind: "unreadable" }; }
  if (saved?.v !== 1 || typeof saved.device_id !== "string" || saved.device_id === ""
    || typeof saved.private_pkcs8 !== "string" || saved.private_pkcs8 === ""
    || typeof saved.public_spki !== "string" || saved.public_spki === ""
    || typeof saved.label !== "string" || saved.label === "") return { kind: "unreadable" };
  let offer;
  try { offer = validateOffer(saved.offer); } catch { return { kind: "unreadable" }; }
  const direct = Array.isArray(saved.direct)
    ? saved.direct.filter((carrier): carrier is string => typeof carrier === "string" && isDirectCarrier(carrier)).slice(0, MAX_DIRECT_CARRIERS)
    : [];
  const name = (indexName ?? offer.name ?? offer.server_id.slice(0, 8)).slice(0, 64);
  return {
    kind: "pc",
    pc: {
      id,
      name,
      server_id: offer.server_id,
      server_public_key: offer.server_public_key,
      relay: offer.relay,
      device_id: saved.device_id,
      label: saved.label,
      public_spki: saved.public_spki,
      private_pkcs8: saved.private_pkcs8,
      ...(direct.length > 0 ? { direct } : {}),
    },
  };
}

/**
 * Reads every valid legacy host-stored relay PC credential from `relay-pcs.json` and `relay-pcs/<id>.json`,
 * reporting `complete: false` if any filesystem or parse failure prevented an authoritative directory snapshot.
 */
export function readLegacyRelayPcsSnapshot(stateDir: string): LegacyRelayPcsSnapshot {
  const index = readLegacyNames(stateDir);
  let complete = index.complete;
  const keyDir = join(stateDir, "relay-pcs");
  const directory = inspectKeyDirectory(keyDir);
  if (directory !== "ok") return { pcs: [], complete: complete && directory === "absent" };
  const ids = new Set<string>(index.names.keys());
  try {
    for (const entry of readdirSync(keyDir)) {
      if (!entry.endsWith(".json")) continue;
      const id = entry.slice(0, -".json".length);
      if (SAFE_LEGACY_ID.test(id)) ids.add(id);
    }
  } catch (error) {
    return { pcs: [], complete: complete && isEnoent(error) };
  }
  const pcs: LegacyRelayPc[] = [];
  for (const id of ids) {
    const parsed = parseLegacyKeyFile(id, join(keyDir, `${id}.json`), index.names.get(id));
    if (parsed.kind === "pc") pcs.push(parsed.pc);
    else if (parsed.kind === "unreadable") complete = false;
  }
  return { pcs, complete };
}

/** Reads every valid legacy host-stored relay PC credential from `relay-pcs.json` and `relay-pcs/<id>.json`. */
export function readLegacyRelayPcs(stateDir: string): LegacyRelayPc[] {
  return readLegacyRelayPcsSnapshot(stateDir).pcs;
}

/**
 * Deletes one legacy relay PC (`id`) or all of them (when `id` is omitted) from disk, cleaning up `relay-pcs.json`
 * and removing the empty `relay-pcs/` directory once no legacy entries remain.
 */
export function deleteLegacyRelayPc(stateDir: string, id?: string): { readonly removed: boolean; readonly remaining: number; readonly failed?: true } {
  if (id !== undefined && !SAFE_LEGACY_ID.test(id)) return { removed: false, remaining: readLegacyRelayPcs(stateDir).length };
  const keyDir = join(stateDir, "relay-pcs");
  const directory = inspectKeyDirectory(keyDir);
  if (directory === "unreadable") return { removed: false, remaining: 0, failed: true };
  const indexPath = join(stateDir, "relay-pcs.json");
  let removed = false;
  let failed = false;
  const unlinkIfRegular = (path: string): boolean => {
    let stat;
    try { stat = lstatSync(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return false;
      failed = true;
      return false;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
    try {
      unlinkSync(path);
      return true;
    } catch {
      failed = true;
      return false;
    }
  };

  if (id !== undefined) {
    if (directory === "ok" && unlinkIfRegular(join(keyDir, `${id}.json`))) removed = true;
    if (failed) return { removed: false, remaining: readLegacyRelayPcs(stateDir).length, failed: true };
    if (isRegularOwnFile(indexPath)) {
      try {
        const raw: unknown = JSON.parse(readFileSync(indexPath, "utf8"));
        if (Array.isArray(raw)) {
          const next = (raw as StoredLegacyEntry[]).filter((item) => item?.id !== id);
          if (next.length !== raw.length) removed = true;
          if (next.length === 0) unlinkIfRegular(indexPath);
          else if (next.length !== raw.length) writePrivateState(indexPath, next);
        }
      } catch { failed = true; }
    }
  } else {
    try {
      if (directory === "ok") {
        for (const entry of readdirSync(keyDir)) {
          if (!entry.endsWith(".json")) continue;
          const entryId = entry.slice(0, -".json".length);
          if (SAFE_LEGACY_ID.test(entryId) && unlinkIfRegular(join(keyDir, entry))) removed = true;
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") failed = true;
    }
    if (!failed && unlinkIfRegular(indexPath)) removed = true;
  }

  try {
    const dirStat = lstatSync(keyDir);
    if (dirStat.isDirectory() && !dirStat.isSymbolicLink() && readdirSync(keyDir).length === 0) rmdirSync(keyDir);
  } catch { /* non-empty or absent */ }

  return { removed: failed ? false : removed, remaining: readLegacyRelayPcs(stateDir).length, ...(failed ? { failed: true as const } : {}) };
}
