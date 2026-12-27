import type { DirectoryPc } from "../../../../packages/account/service-wire.ts";

/**
 * Where this device keeps that it closed the notice of one PC a sign-in code listed unconfirmed (UnconfirmedPcNotices.tsx),
 * per listing: the PC listing itself again, or another PC, is told of anew.
 */
export const unconfirmedPcNoticeKey = (account: string, pc: Pick<DirectoryPc, "server_id" | "listing_id" | "added_at">): string =>
  `ovis:unconfirmed-pc:${JSON.stringify([account, pc.server_id, typeof pc.listing_id === "string" ? pc.listing_id : pc.added_at])}`;

export function pcNoticeClosed(key: string): boolean {
  try { return localStorage.getItem(key) !== null; }
  catch (error) { if (error instanceof DOMException) return false; throw error; }
}

export function closePcNotice(key: string): void {
  try { localStorage.setItem(key, "1"); }
  catch (error) { if (!(error instanceof DOMException)) throw error; }
}

/** Until when one press adds a PC that waits, by when it was listed and by the account service's own window; after it that one can only be refused or removed (UnconfirmedPcNotices.tsx says why). */
export const PC_ADD_WINDOW_MS = 10 * 60_000;
export const addableUntil = ({ added_at, asking_until }: Pick<DirectoryPc, "added_at" | "asking_until">): number =>
  Math.min(Date.parse(added_at) + PC_ADD_WINDOW_MS, typeof asking_until === "string" ? Date.parse(asking_until) : Number.POSITIVE_INFINITY);
