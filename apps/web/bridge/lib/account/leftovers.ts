import { indexedAccountStore } from "../../../../../packages/account/store.ts";
import type { Gone } from "./manage.ts";

/** Which account was deleted while this device could not write: no secret, and gone with what is left of it. */
const DELETED = "ovis:deleted-account";
export function forgetLater(gone: Gone): void { try { localStorage.setItem(DELETED, JSON.stringify(gone)); } catch { /* its sign-in ends by itself at the next thing it asks for */ } }

/** At each start: takes away what is left here of an account that was deleted. */
export async function tidyUp(store = indexedAccountStore): Promise<void> {
  const left = localStorage.getItem(DELETED);
  if (left === null) return;
  await (await import("./manage.ts")).forgetAccount(store, JSON.parse(left) as Gone);
  // another one may have been deleted meanwhile
  if (localStorage.getItem(DELETED) === left) localStorage.removeItem(DELETED);
}
