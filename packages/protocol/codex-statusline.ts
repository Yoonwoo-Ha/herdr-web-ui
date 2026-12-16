import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

const THREAD = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const BUCKET_MS = 3000;

/** A short-lived display hint. It grants no authority to send to a thread or answer a prompt. */
export function codexStatusMarker(threadId: string, now = Date.now()): string | null {
  if (!THREAD.test(threadId)) return null;
  const input = `ovis:codex:${Math.floor(now / BUCKET_MS)}:${threadId.toLowerCase()}`;
  return "ov#" + bytesToHex(sha256(utf8ToBytes(input))).slice(0, 20);
}

export function matchesCodexStatusMarker(marker: string, threadId: string, now = Date.now()): boolean {
  return marker === codexStatusMarker(threadId, now) || marker === codexStatusMarker(threadId, now - BUCKET_MS);
}
