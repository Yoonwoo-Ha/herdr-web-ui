import { useEffect, useState } from "react";

import { fetchBridgeHealth } from "../api.ts";
import { ownWindowRedirect } from "../../../../../next/bridge/lib/account/ownWindow.ts";
import { inMacApp, inNativeApp } from "../../../../../next/bridge/lib/nativeApp.ts";
import { pcAccountServiceOf } from "../../../../../packages/account/service-wire.ts";

/** The account service this PC's own page signs in with (the PC's own meta), never the hosted shell's (accountServiceOf); the phone and Mac apps sign in their own way. */
// read while rendering (usePcRemoval in the join requests), so also where a page is drawn with no document
export const pcServiceHere = (): string | null => !inNativeApp() && !inMacApp() && typeof document !== "undefined" ? pcAccountServiceOf(document, window.isSecureContext) : null;

/**
 * The loopback redirect of this window, once the PC has answered: null where the link page signs in (also when the
 * PC could not be asked), undefined while it is asked. `asked`: false where this page signs in another way.
 */
export function useOwnWindowRedirect(wanted: boolean): string | null | undefined {
  // the Mac and phone apps hand a sign-in page to the system browser, whose return never reaches their own window
  const asked = wanted && !inMacApp() && !inNativeApp();
  const [redirect, setRedirect] = useState<string | null | undefined>(asked ? undefined : null);
  useEffect(() => {
    if (!asked) { setRedirect(null); return; }
    let live = true;
    setRedirect(undefined);
    fetchBridgeHealth().then((health) => { if (live) setRedirect(ownWindowRedirect(health, window.location)); }, (error: unknown) => {
      console.warn("Ovis: whether this is the PC's own window could not be read", error instanceof Error ? error.name : error);
      if (live) setRedirect(null);
    });
    return () => { live = false; };
  }, [asked]);
  return redirect;
}
