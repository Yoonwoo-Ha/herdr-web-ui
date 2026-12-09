import { useEffect, useMemo, useState } from "react";
import { drivenHere, isWindowPc, type Machine } from "../../../shared/machines.ts";
import { ACCOUNT_SIGN_OUT_EVENT } from "./service.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore } from "./store.ts";

/**
 * The local sign-in owns the window PCs, not the lifetime of the server's signs stream. Until the stored sign-in has been
 * read (undefined) the roster shows as the server sends it; only a read that finds no sign-in, or a sign-out, hides them.
 */
export function useDesktopRoster(roster: Machine[], desktopDrive: boolean) {
  const [signedIn, setSignedIn] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    if (!desktopDrive) return;
    let version = 0;
    const read = (): void => {
      const here = ++version;
      void indexedAccountStore.get("session").then((session) => {
        if (version === here) setSignedIn(session !== undefined);
      }, () => { /* a failed read says nothing new about the sign-in */ });
    };
    const ended = (): void => {
      setSignedIn(false);
      read();
    };
    window.addEventListener(ACCOUNT_SIGN_OUT_EVENT, ended);
    window.addEventListener(ACCOUNT_SESSION_EVENT, read);
    window.addEventListener("focus", read);
    read();
    return () => {
      version++;
      window.removeEventListener(ACCOUNT_SIGN_OUT_EVENT, ended);
      window.removeEventListener(ACCOUNT_SESSION_EVENT, read);
      window.removeEventListener("focus", read);
    };
  }, [desktopDrive]);

  // Keep the wire roster intact. A disconnected signer can leave its window PCs there during the server's grace period.
  const own = useMemo<Machine[]>(() => {
    if (!desktopDrive) return roster;
    if (signedIn === false) return roster.some((pc) => isWindowPc(pc.id)) ? roster.filter((pc) => !isWindowPc(pc.id)) : roster;
    const drivenWatched = (pc: Machine): boolean => pc.view_only === true && drivenHere(pc);
    if (!roster.some(drivenWatched)) return roster;
    return roster.map((pc) => {
      if (!drivenWatched(pc)) return pc;
      const { view_only, ...driving } = pc;
      return driving;
    });
  }, [desktopDrive, roster, signedIn]);
  return { own, desktopAccountVisible: desktopDrive ? signedIn !== false : undefined };
}
