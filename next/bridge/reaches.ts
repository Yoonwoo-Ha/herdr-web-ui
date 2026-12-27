import { indexedAccountStore, type AccountStore, watchAccountWrites } from "../../packages/account/store.ts";
import { indexedDeviceStore } from "./lib/relay/device.ts";

/** The sign-in to an account that is over here though nobody signed out: `id` is the name under which this device keeps that its notice was put away. That of a removed device is told by today's screens too (components/SignInAgainNotice.tsx), which have the same name for it. */
export async function ended(store: AccountStore = indexedAccountStore, isAway = (id: string): boolean => localStorage.getItem(id) !== null): Promise<{ id: string; removed: boolean } | null> {
  if (await store.get("session")) return null;
  const removed = await store.get("removed_signin"), signIn = removed ?? await store.get("ended_signin");
  if (!signIn) return null;
  // today's screens ask under their name for something else too, while a sign-in still holds: that says nothing of its end
  const id = `ovis:${removed ? "desktop-sign-in-again" : "sign-in-ended"}:${signIn.account}:${signIn.sign_in_id}`;
  return isAway(id) ? null : { id, removed: removed !== undefined };
}

let hears = false;
/** From now on this page hears of who signs in or out in another window, also where it knows no PC but its own. */
export function hearOthers(): void { if (!hears) { hears = true; watchAccountWrites(); } }

/** Whether this browser may reach a PC by itself: somebody is signed in here, or it was paired with one. */
export async function reachesAny(): Promise<boolean> {
  const [devices, session] = await Promise.all([indexedDeviceStore.list(), indexedAccountStore.get("session")]);
  return devices.length > 0 || session !== undefined;
}
