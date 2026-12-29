import { ACCOUNT_SESSION_EVENT, indexedAccountStore, watchAccountWrites } from "../../../packages/account/store.ts";
import { inNativeApp } from "./lib/nativeApp.ts";
import { indexedDeviceStore, SAVED_PCS_CHANGED_EVENT, watchSavedDeviceWrites } from "./lib/relay/device.ts";
import { browserKeptMark } from "./lib/relay/keptStorage.ts";

const holds = async (): Promise<boolean> => (await indexedDeviceStore.list()).length > 0 || await indexedAccountStore.get("session") !== undefined;

/**
 * As long as this page is open, the browser is asked to keep the pairings and the sign-in of this device once there are any, and no longer
 * once the last of them was taken away (keptStorage.ts). True where it had some and has cleared them by itself. No browser clears what a phone app keeps.
 * An app on the Home Screen of an iPhone begins with the cookies of Safari, the mark among them, and without what is saved there: that is a new one.
 */
export async function lasts(): Promise<boolean> {
  if (inNativeApp()) return false;
  const mark = browserKeptMark();
  let held = false, looks = 0;
  const look = async (): Promise<boolean> => {
    const mine = looks += 1, now = await holds();
    if (mine === looks) {
      if (now) void mark.keep(); else if (held) mark.drop();
      held = now;
    }
    return now;
  };
  // heard from the first on, also where the store cannot be read now
  watchAccountWrites();
  watchSavedDeviceWrites();
  for (const event of [ACCOUNT_SESSION_EVENT, SAVED_PCS_CHANGED_EVENT]) addEventListener(event, () => { look().catch((error: unknown) => { console.warn("Ovis: what this browser saved could not be read", error); }); });
  // where something was saved or taken away while it was read, nothing is said
  return !await look() && looks === 1 && mark.before() && !("standalone" in navigator && navigator.standalone === true);
}
