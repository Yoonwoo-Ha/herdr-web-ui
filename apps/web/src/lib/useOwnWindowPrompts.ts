import { useEffect, useMemo } from "react";

import { tailnetPrompts, type PromptPairing } from "../components/RelayPairingPrompt.tsx";
import { GONE_CHECK_MS, moveFromGoneAccount, resumePcMove } from "./account/movePc.ts";
import { ACCOUNT_SESSION_EVENT } from "../../../../packages/account/store.ts";
import type { MachineSessionRegistry } from "./machineSession.ts";
import { useTailnetNodes } from "./useTailnetNodes.ts";

/**
 * Own-window prompts and account-move recovery: removed Tailscale devices asking to get back in
 * (apps/host/services/access/tailnet-nodes.ts), plus resuming pending PC moves or leaving a deleted account.
 */
export function useOwnWindowPrompts({ ownWindow, unlocked = true, machineSessions }: {
  readonly ownWindow: boolean;
  readonly unlocked?: boolean;
  readonly machineSessions?: MachineSessionRegistry;
}): { readonly prompts: readonly PromptPairing[] } {
  // a lock closes the local socket: only an unlocked window listens, to the socket opened after it
  const tailnet = useTailnetNodes(ownWindow, 0, unlocked ? machineSessions : undefined)?.pending ?? null;
  const tailnetAsks = useMemo(() => tailnetPrompts(tailnet), [tailnet?.id, tailnet?.asked_at]); // eslint-disable-line react-hooks/exhaustive-deps
  // a move this PC began finishes from its own window once unlocked (apps/web/src/lib/account/movePc.ts)
  useEffect(() => {
    if (!ownWindow || !unlocked) return;
    const resume = new AbortController();
    void resumePcMove(resume.signal).catch((error: unknown) => {
      if (!resume.signal.aborted) console.warn("Ovis: the pending PC move could not resume", error instanceof Error ? error.name : error);
    });
    // a PC whose account no longer exists goes into the account this window is signed in to, with no question
    let moving = false;
    let again: boolean | null = null;
    // `fresh`: the PC reads the service first (at the start and after a sign-in here), else it answers from its last read
    const fromGone = (fresh: boolean): void => {
      // a sign-in while one look is out is looked at right after it, not a minute later
      if (moving) { again = (again ?? false) || fresh; return; }
      moving = true;
      void moveFromGoneAccount(resume.signal, { fresh }).catch((error: unknown) => {
        if (!resume.signal.aborted) console.warn("Ovis: this PC could not leave the account that no longer exists", error instanceof Error ? error.name : error);
      }).finally(() => {
        moving = false;
        const next = again;
        again = null;
        if (next !== null && !resume.signal.aborted) fromGone(next);
      });
    };
    const signedIn = (): void => fromGone(true);
    const look = (): void => fromGone(false);
    fromGone(true);
    // a sign-in made here moves it at once; the PC itself learns its account is gone on its own reads, so it is asked again
    window.addEventListener(ACCOUNT_SESSION_EVENT, signedIn);
    const timer = window.setInterval(look, GONE_CHECK_MS);
    return () => { resume.abort(); window.removeEventListener(ACCOUNT_SESSION_EVENT, signedIn); window.clearInterval(timer); };
  }, [ownWindow, unlocked]);
  const prompts = useMemo(() => ownWindow ? tailnetAsks : [], [ownWindow, tailnetAsks]);
  return { prompts };
}
