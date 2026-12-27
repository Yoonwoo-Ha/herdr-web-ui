import type { InstalledNotes, ReleaseHighlights, ReleaseNote, SummaryLanguage, UpdateNotes, UpdateStatus } from "../../../../packages/protocol/update.ts";
import { ApiError } from "@ovis/sdk/host";

export type ReloadReason = "updated" | "restart" | "incomplete";
/**
 * `shellCopy`: a client the PC does not serve, which a reload only brings back, so no commit is compared: the app's own
 * copy (next/bridge/lib/appShell.ts), or the hosted shell's page for a PC reached through the relay (next/bridge/lib/shellMode.ts: app.ovis.sh,
 * an older store app that loads it), which is the shell's release whatever the PC runs.
 */
export function reloadReason(
  appRevision: string | null,
  status: Pick<UpdateStatus, "current_revision" | "served_revision"> | null,
  busy: boolean,
  chunkFailed: boolean,
  shellCopy = false,
): ReloadReason | null {
  if (busy) return null;
  if (!shellCopy && appRevision && status?.current_revision && appRevision !== status.current_revision) {
    if (appRevision !== status.served_revision) return "updated";
    return chunkFailed ? "incomplete" : "restart";
  }
  return chunkFailed ? "incomplete" : null;
}

/**
 * The reloads the reload line asked for on this device, as `<page revision>-><PC revision>` pairs, newest last: a line
 * that comes back after its reload for the same pair is one a reload does not clear, and is not shown again. A PC
 * that updates since is a new pair, offered once.
 */
export const RELOADED_KEY = "ovis:update-reloads";
const RELOADED_PAIRS = 16;

export function reloadPair(appRevision: string | null, status: Pick<UpdateStatus, "current_revision"> | null): string | null {
  return appRevision && status?.current_revision ? `${appRevision}->${status.current_revision}` : null;
}

export function reloadedPairs(storage: Pick<Storage, "getItem">): string[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(RELOADED_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((pair): pair is string => typeof pair === "string") : [];
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
}

export function rememberReload(storage: Pick<Storage, "getItem" | "setItem">, pair: string): void {
  const pairs = reloadedPairs(storage).filter((kept) => kept !== pair);
  storage.setItem(RELOADED_KEY, JSON.stringify([...pairs, pair].slice(-RELOADED_PAIRS)));
}

/** A page that runs the PC's release was brought by its reload: that pair is one a reload clears, offered again after a way back. */
export function forgetReloadsTo(storage: Pick<Storage, "getItem" | "setItem">, revision: string): void {
  const pairs = reloadedPairs(storage);
  const kept = pairs.filter((pair) => !pair.endsWith(`->${revision}`));
  if (kept.length < pairs.length) storage.setItem(RELOADED_KEY, JSON.stringify(kept));
}

/**
 * A check reports nothing available while it runs, so `available` is not asked: the notes must not
 * leave every five minutes under someone reading them.
 */
export function offeredNotes(
  status: Pick<UpdateStatus, "current_revision" | "latest_revision"> | null,
  notes: UpdateNotes | null,
): UpdateNotes | null {
  if (!status || !notes || notes.releases.length === 0) return null;
  if (!status.latest_revision || status.latest_revision === status.current_revision) return null;
  return notes.revision === status.latest_revision ? notes : null;
}

export function notesOffer(
  status: Pick<UpdateStatus, "current_revision" | "latest_revision" | "current_version" | "latest_version"> | null,
): string | null {
  if (!status?.latest_revision || status.latest_revision === status.current_revision) return null;
  return [status.latest_revision, status.latest_version, status.current_revision, status.current_version].join(" ");
}

const retryDelay = (attempt: number): number => Math.min(30_000, 2000 * 2 ** Math.min(attempt, 4));
const UNBOUND_RETRIES = 5;

/**
 * A bridge that just restarted has not heard from its supervisor yet, and a check may be between two
 * releases: both pass within seconds. A supervisor older than the notes never names a commit, so the
 * asking ends, after about a minute.
 */
export function notesUnboundDelay(attempt: number): number | null {
  return attempt < UNBOUND_RETRIES ? retryDelay(attempt) : null;
}

export function notesRetryDelay(error: unknown, attempt: number): number | null {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return null;
  return retryDelay(attempt);
}

export function summaryFor(release: Pick<ReleaseNote, "summary">, language: SummaryLanguage): ReleaseHighlights | null {
  return release.summary?.[language] ?? release.summary?.en ?? null;
}

export function installedUpdate(
  status: Pick<UpdateStatus, "current_revision"> | null,
  installed: InstalledNotes | null,
): InstalledNotes | null {
  if (!status?.current_revision || !installed?.version || !installed.previous_version) return null;
  return installed.revision === status.current_revision ? installed : null;
}

export const ANNOUNCED_FOR_MS = 7 * 24 * 60 * 60_000;

export function announcesUpdate(
  status: Pick<UpdateStatus, "current_revision" | "latest_revision"> | null,
  installed: InstalledNotes | null,
  dismissed: string | null,
  now: number,
): boolean {
  if (!installed?.version || installed.version === dismissed || installed.installed_at === null) return false;
  if (status?.latest_revision && status.latest_revision !== status.current_revision) return false;
  const at = Date.parse(installed.installed_at);
  // an install time in the future is a clock that was set back since: with a day's allowance for
  // skew, such a line is not shown, or it would stay as long as the clock had been ahead
  return Number.isFinite(at) && now - at >= -SKEW_ALLOWANCE_MS && now - at < ANNOUNCED_FOR_MS;
}

export const SKEW_ALLOWANCE_MS = 24 * 60 * 60 * 1000;

const ANNOUNCED_KEY = "ovis:update-announced";

export function readAnnounced(): string | null {
  try { return window.localStorage.getItem(ANNOUNCED_KEY); } catch { return null; }
}

export function writeAnnounced(version: string): void {
  try { window.localStorage.setItem(ANNOUNCED_KEY, version); } catch {}
}

export function watchAnnounced(listener: (version: string | null) => void): () => void {
  return watchKey(ANNOUNCED_KEY, listener);
}

const OFFER_CLOSED_KEY = "ovis:update-offer-closed";

export function readOfferClosed(): string | null {
  try { return window.localStorage.getItem(OFFER_CLOSED_KEY); } catch { return null; }
}

export function writeOfferClosed(revision: string): void {
  try { window.localStorage.setItem(OFFER_CLOSED_KEY, revision); } catch {}
}

export function watchOfferClosed(listener: (revision: string | null) => void): () => void {
  return watchKey(OFFER_CLOSED_KEY, listener);
}

function watchKey(key: string, listener: (value: string | null) => void): () => void {
  const onStorage = (event: StorageEvent) => { if (event.key === key || event.key === null) listener(event.newValue); };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
