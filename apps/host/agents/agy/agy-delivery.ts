import { createHash, type Hash } from "node:crypto";
import { open, lstat, type FileHandle } from "node:fs/promises";
import { constants, lstatSync, type BigIntStats } from "node:fs";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { agyUserText } from "./agy.ts";
import { agyVisit, resolveAgyStore, sameAgyStore, type AgyStore } from "./agy-store.ts";

const MAX_PREFIX_BYTES = 16 * 1024 * 1024;
const MAX_APPEND_BYTES = 512 * 1024;
const MAX_LINES = 2048;
const TAIL_BYTES = 64 * 1024;
const READ_MS = 250;
const READ_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
const utf8 = new TextDecoder("utf-8", { fatal: true });

interface AgyDeliveryAnchor {
  store: AgyStore;
  visit: string;
  file: BigIntStats;
  size: number;
  prefix: string;
  step: number;
  observedSize: number;
  observedPrefix: string;
  rejected: boolean;
}

const inTime = (deadline: number): void => { if (Date.now() >= deadline) throw new Error("Agy receipt read expired"); };
const sameFile = (a: BigIntStats, b: BigIntStats): boolean => a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino;
const unchanged = (a: BigIntStats, b: BigIntStats): boolean => sameFile(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

async function bytesAt(file: FileHandle, start: number, length: number, deadline: number): Promise<Buffer> {
  const bytes = Buffer.alloc(length);
  for (let offset = 0; offset < length;) {
    inTime(deadline);
    const { bytesRead } = await file.read(bytes, offset, length - offset, start + offset);
    if (bytesRead === 0) throw new Error("Short Agy receipt read");
    offset += bytesRead;
  }
  inTime(deadline);
  return bytes;
}

async function prefixAt(file: FileHandle, size: number, deadline: number): Promise<Hash> {
  const hash = createHash("sha256");
  for (let offset = 0; offset < size; offset += TAIL_BYTES) {
    hash.update(await bytesAt(file, offset, Math.min(TAIL_BYTES, size - offset), deadline));
  }
  return hash;
}

function entry(line: string): Record<string, unknown> {
  const value: unknown = JSON.parse(line);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid Agy receipt record");
  const record = value as Record<string, unknown>;
  if (typeof record.step_index !== "number" || !Number.isSafeInteger(record.step_index) || record.step_index < 0 || typeof record.type !== "string") throw new Error("Invalid Agy receipt step");
  return record;
}

/** Check the first explicit request in a previously empty worker. Never search later turns for a match. */
export async function agyFirstRequest(store: AgyStore): Promise<string | null> {
  const deadline = Date.now() + READ_MS;
  const file = await open(store.path, READ_FLAGS);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || store.ledgerIdentity !== `${before.dev}:${before.ino}`) return null;
    const bytes = await bytesAt(file, 0, Math.min(Number(before.size), MAX_APPEND_BYTES), deadline);
    if (!unchanged(before, await file.stat({ bigint: true })) || !unchanged(before, await lstat(store.path, { bigint: true }))) return null;
    let start = 0;
    for (let i = 0; i < MAX_LINES; i++) {
      inTime(deadline);
      const end = bytes.indexOf(10, start);
      if (end < 0) return null;
      const value = entry(utf8.decode(bytes.subarray(start, end)));
      if (value.type === "USER_INPUT") {
        return value.source === "USER_EXPLICIT" && value.status === "DONE" && typeof value.content === "string"
          ? agyUserText(value.content) : null;
      }
      start = end + 1;
    }
    return null;
  } finally { await file.close(); }
}

/** Returning to the same process and log starts a new visit. Only the pre-Enter visit can acknowledge this send. */
export async function captureAgyDelivery(pane: HerdrPane): Promise<AgyDeliveryAnchor | null> {
  const deadline = Date.now() + READ_MS;
  let file: FileHandle | undefined;
  try {
    const store = await resolveAgyStore(pane);
    const visit = agyVisit(pane.pane_id);
    inTime(deadline);
    if (!store || visit === undefined) return null;
    file = await open(store.path, READ_FLAGS);
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(MAX_PREFIX_BYTES)) return null;
    const size = Number(before.size);
    const start = Math.max(0, size - TAIL_BYTES);
    const tail = await bytesAt(file, start, size - start, deadline);
    if (size > 0 && tail.at(-1) !== 10) return null;
    const last = tail.subarray(0, Math.max(0, tail.length - 1));
    const newline = last.lastIndexOf(10);
    // A last record extending beyond the bounded tail has no known step boundary.
    if (start > 0 && newline < 0) return null;
    const step = size === 0 ? -1 : entry(utf8.decode(last.subarray(newline + 1))).step_index as number;
    // Hash the entire bounded prefix, including its boundary tail: old interior edits must fail too.
    const prefix = (await prefixAt(file, size, deadline)).digest("hex");
    if (!sameAgyStore(store, await resolveAgyStore(pane))) return null;
    if (!unchanged(before, await file.stat({ bigint: true })) || !unchanged(before, await lstat(store.path, { bigint: true }))) return null;
    inTime(deadline);
    if (agyVisit(pane.pane_id) !== visit) return null;
    return { store: { ...store }, visit, file: before, size, prefix, step,
      observedSize: size, observedPrefix: prefix, rejected: false };
  } catch { return null; }
  finally { await file?.close().catch(() => {}); }
}

/** The connection can open after another client's input reached the ledger. Drop that receipt at the write guard. */
export function checkAgyDeliveryStart(anchor: AgyDeliveryAnchor): void {
  try {
    if (!unchanged(anchor.file, lstatSync(anchor.store.path, { bigint: true }))) anchor.rejected = true;
  } catch { anchor.rejected = true; }
}

/** Synchronous pre-Alt+M check: withhold Alt+M if the ledger grew or changed after the last sampled probe (#6667). */
export function agyLogStillAtProbe(anchor: AgyDeliveryAnchor): boolean {
  try {
    const now = lstatSync(anchor.store.path, { bigint: true });
    return sameFile(anchor.file, now) && now.size === BigInt(anchor.observedSize);
  } catch { return false; }
}

/** Match a single new completed input. While the append is in progress, neither acknowledge nor press Alt+M. */
export async function agyDeliveryAccepted(pane: HerdrPane, anchor: AgyDeliveryAnchor, text: string): Promise<boolean | "retry"> {
  if (anchor.rejected) return false;
  const deadline = Date.now() + READ_MS;
  let file: FileHandle | undefined;
  try {
    if (!sameAgyStore(anchor.store, await resolveAgyStore(pane)) || agyVisit(pane.pane_id) !== anchor.visit) throw new Error("Agy visit changed");
    inTime(deadline);
    file = await open(anchor.store.path, READ_FLAGS);
    const before = await file.stat({ bigint: true });
    if (!sameFile(before, anchor.file)
      || before.size < BigInt(anchor.observedSize) || before.size - BigInt(anchor.size) > BigInt(MAX_APPEND_BYTES)) throw new Error("Agy log replaced or out of budget");
    const size = Number(before.size);
    // Only the pre-Enter size proves there is no receipt. An already observed append can still
    // prove acceptance on a repeated probe, provided its bytes and process remain unchanged.
    if (size === anchor.size) return false;
    const prefix = await prefixAt(file, anchor.size, deadline);
    if (prefix.copy().digest("hex") !== anchor.prefix) throw new Error("Agy log prefix changed");
    const suffix = await bytesAt(file, anchor.size, size - anchor.size, deadline);
    if (prefix.copy().update(suffix.subarray(0, anchor.observedSize - anchor.size)).digest("hex") !== anchor.observedPrefix) throw new Error("Agy log rewound");
    // The visit must still own this log after the suffix was read, too.
    if (!sameAgyStore(anchor.store, await resolveAgyStore(pane)) || agyVisit(pane.pane_id) !== anchor.visit) throw new Error("Agy visit changed");
    const after = await file.stat({ bigint: true });
    const named = await lstat(anchor.store.path, { bigint: true });
    if (!sameFile(before, after) || !sameFile(before, named) || after.size < before.size || named.size < before.size) throw new Error("Agy log replaced or truncated during read");
    // Even a racing append must preserve every byte we already sampled on the next read.
    anchor.observedSize = size;
    anchor.observedPrefix = prefix.update(suffix).digest("hex");
    if (!unchanged(before, after) || !unchanged(before, named)) return "retry";
    inTime(deadline);
    // Never acknowledge a complete prompt followed by an unknown partial record.
    if (suffix.at(-1) !== 10) return "retry";
    const lines = utf8.decode(suffix).split("\n");
    if (lines.length - 1 > MAX_LINES) throw new Error("Agy receipt line budget exceeded");
    let step = anchor.step;
    let users = 0;
    let matched = false;
    for (const line of lines.slice(0, -1)) {
      inTime(deadline);
      const value = entry(line);
      if ((value.step_index as number) <= step) throw new Error("Agy steps rewound");
      step = value.step_index as number;
      if (value.type !== "USER_INPUT") continue;
      users++;
      if (users > 1 || value.source !== "USER_EXPLICIT" || value.status !== "DONE" || typeof value.content !== "string"
        || agyUserText(value.content) !== text) throw new Error("Ambiguous Agy user input");
      matched = true;
    }
    return matched;
  } catch { anchor.rejected = true; return false; }
  finally { await file?.close().catch(() => {}); }
}
