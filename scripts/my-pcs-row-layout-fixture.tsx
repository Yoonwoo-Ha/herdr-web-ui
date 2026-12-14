/**
 * The hosted front page's Your PCs beside Add PC, in the wrappers RelayShell gives them (its frontView), for
 * scripts/my-pcs-row-layout-regression.ts: one row per state word, and two pairs of twins told apart by their relay-ID
 * tails, one pair with a short name and one with a long one.
 */
import React from "react";
import { createRoot } from "react-dom/client";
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
    <main className={desk ? "relay-shell-screen relay-add-screen my-pcs-screen connect-desk-screen" : "relay-shell-screen relay-add-screen my-pcs-screen"}>
      <div className="relay-shell account-centered relay-shell-signin">
        <div className={desk ? "connect-panes connect-desk" : "connect-panes"}>
          <MyPcs devices={pcs.map((pc) => ({ server_id: pc.id, name: pc.name, outdated: false }))} checked={new Map(pcs.map((pc) => [pc.id, pc.found]))}
            phone={phone} wide={desk} onCheckPc={noop} onAdd={desk ? undefined : noop} />
          <AddPcTabs title="Add PC" relay={<AccountlessRelayPanel code={code} />} way="relay" onWay={noop} layout={desk ? "side" : "page"} hidden={!desk} />
        </div>
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><SettingsProvider><Fixture /></SettingsProvider></React.StrictMode>);
