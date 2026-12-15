/**
 * The hosted front page's Your PCs beside Add PC, in the wrappers RelayShell gives them (its frontView), for
 * scripts/my-pcs-row-layout-regression.ts: one row per state word, and two pairs of twins told apart by their relay-ID
 * tails, one pair with a short name and one with a long one.
 */
import React from "react";
import { createRoot } from "react-dom/client";
import "../apps/web/src/tailwind.css";
import "../apps/web/src/fonts/fonts.css";
import "../apps/web/src/styles.css";
// the shell's own sheet first, then what its screens bring, as the hosted page loads them
import "../apps/web/src/components/RelayShell.tsx";
import { AccountlessRelayPanel, AddPcTabs, MyPcs, type CodeWays } from "../apps/web/src/components/ConnectStart.tsx";
import { keepOpenFailure } from "../apps/web/src/lib/relay/keptPcFacts.ts";
import type { PcStatus } from "../apps/web/src/lib/relay/pcStatus.ts";
import { REMOVED_PCS_KEY } from "../apps/web/src/lib/relay/removedPcs.ts";
import { SettingsProvider } from "../apps/web/src/lib/settings.ts";
import { useMediaQuery } from "../apps/web/src/lib/useMediaQuery.ts";

const noop = (): void => {};
const id = (head: string): string => head.padEnd(32, "0");
const LONG = "devswha-threadripper-pro-workstation";
const answered: PcStatus = { kind: "answered", route: "relay", rttMs: 3 };
const off: PcStatus = { kind: "offline", reason: "pc", at: Date.now() };

/** This browser's own pairings, in the list's order, each with what its check found; `failed`: an open this browser saw fail. */
const pcs: readonly { readonly id: string; readonly name: string; readonly found: PcStatus; readonly failed?: true }[] = [
  { id: id("2ee5"), name: "cursor", found: off },
  { id: id("4cf0"), name: "cursor", found: answered, failed: true },
  { id: id("7c3d"), name: LONG, found: off },
  { id: id("9a1b"), name: LONG, found: answered, failed: true },
  { id: id("b1e2"), name: "Mac mini", found: answered },
  { id: id("c3f4"), name: "Studio", found: { kind: "checking" } },
];
for (const pc of pcs) if (pc.failed) keepOpenFailure(pc.id, "pc-unresponsive");
// a PC that removed this browser, its pairing forgotten since: the row says Removed, with Add back
localStorage.setItem(REMOVED_PCS_KEY, JSON.stringify([{ server_id: id("d5a6"), account: null, why: "revoked", at: 0, name: "Old desk" }]));

const phone = { pcs: [], recent: [], current: null, sshPort: null, read: true, reread: noop };
const code: CodeWays = { closed: 0, start: noop, submit: noop, cancel: noop, state: { active: false, looking: false, failure: null } };

function Fixture() {
  // RelayShell's WIDE_QUERY: past it the list stands beside Add PC
  const desk = useMediaQuery("(min-width: 1024px)");
  return (
    <main className={desk ? "relay-shell-screen relay-add-screen my-pcs-screen connect-desk-screen grid min-h-[var(--app-height,100dvh)] items-stretch justify-items-center bg-bg pt-[calc(var(--space-6)+env(safe-area-inset-top,0px))] pr-[calc(var(--space-4)+env(safe-area-inset-right,0px))] pb-0 pl-[calc(var(--space-4)+env(safe-area-inset-left,0px))] min-[1024px]:h-[var(--app-height,100dvh)] min-[1024px]:overflow-hidden min-[1024px]:pb-[calc(var(--space-6)+env(safe-area-inset-bottom,0px))]" : "relay-shell-screen relay-add-screen my-pcs-screen grid min-h-[var(--app-height,100dvh)] items-stretch justify-items-center bg-bg pt-[calc(var(--space-6)+env(safe-area-inset-top,0px))] pr-[calc(var(--space-4)+env(safe-area-inset-right,0px))] pb-0 pl-[calc(var(--space-4)+env(safe-area-inset-left,0px))]"}>
      <div className={`relay-shell account-centered relay-shell-signin flex min-w-0 flex-col items-stretch rounded-none border-0 bg-transparent p-0 text-center ${desk ? "w-[min(100%,var(--relay-signin-w))] min-[1024px]:min-h-0 min-[1024px]:w-[min(100%,var(--content-w))]" : "w-[min(100%,var(--relay-signin-w))]"}`}>
        <div className={desk ? "connect-panes connect-desk flex min-h-0 flex-1 flex-col min-[1024px]:grid min-[1024px]:grid-cols-[minmax(0,1fr)_var(--relay-signin-w)] min-[1024px]:grid-rows-[minmax(0,1fr)] min-[1024px]:items-start min-[1024px]:gap-8" : "connect-panes flex min-h-0 flex-1 flex-col"}>
          <MyPcs devices={pcs.map((pc) => ({ server_id: pc.id, name: pc.name, outdated: false }))} checked={new Map(pcs.map((pc) => [pc.id, pc.found]))}
            phone={phone} wide={desk} onCheckPc={noop} onAdd={desk ? undefined : noop} />
          <AddPcTabs title="Add PC" relay={<AccountlessRelayPanel code={code} />} way="relay" onWay={noop} layout={desk ? "side" : "page"} hidden={!desk} />
        </div>
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><SettingsProvider><Fixture /></SettingsProvider></React.StrictMode>);
