/**
 * The page an agent drives (components/BrowserControlView.tsx) in the three places the app draws it
 * (components/WebPanel.tsx), for scripts/browser-control-status-layout-regression.ts: the window's own panel, a tab of
 * a pane's document panel, each at the widths a split can leave it, and with `?popup` a narrow window's popup, in the
 * state its address names after `#`. Each is shown while the agent holds the page after opening a long address,
 * while the person holds it, and right after the control started, when nothing was done yet.
 */
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../apps/web/src/tailwind.css";
import "../apps/web/src/fonts/fonts.css";
import "../apps/web/src/styles.css";
import "../apps/web/src/components/PaneCanvas.css";
import type { ControlAction, ControlState } from "../packages/protocol/browser-control.ts";
import { BrowserControlView } from "../apps/web/src/components/BrowserControlView.tsx";
import { BrowserPanelDetails, type PanelFacts } from "../apps/web/src/components/BrowserPanelFacts.tsx";
import { WebPanel, WebPanelTabContext } from "../apps/web/src/components/WebPanel.tsx";
import { loadLanguage, resolveLanguage } from "../apps/web/src/lib/i18n.ts";
import { loadSettings, SettingsProvider } from "../apps/web/src/lib/settings.ts";

const noop = (): void => {};
const ADDRESS = "https://example.com/reports/2026/quarterly-review?team=platform&view=summary";
const AT = 1_800_000_000_000;

type Held = "agent" | "person" | "started";
const LAST: Record<Held, ControlAction | null> = {
  agent: { by: "agent", kind: "navigate", target: ADDRESS, at: AT },
  person: { by: "person", kind: "take-over", at: AT },
  started: null,
};

const FRAME = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 800"><rect width="1280" height="800" fill="#fff"/><rect x="80" y="72" width="520" height="56" rx="6" fill="#1f2328"/><rect x="80" y="168" width="1120" height="18" rx="4" fill="#d0d7de"/><rect x="80" y="208" width="960" height="18" rx="4" fill="#d0d7de"/><rect x="80" y="248" width="1040" height="18" rx="4" fill="#d0d7de"/><rect x="80" y="320" width="200" height="48" rx="8" fill="#0969da"/></svg>')}`;

const state = (held: Held): ControlState => ({
  seq: 1,
  frame: { data: FRAME, width: 1280, height: 800 },
  control: {
    panel_id: "bp_000000000000000000000000", machine_id: "local", runs_in: "pc", profile: "agent", agent: { tab_id: "w1:t1", pane_id: "w1:p1" }, target_id: "target-1",
    holder: held === "person" ? "person" : "agent", ...(held === "person" ? { person_until: AT + 10_000 } : {}),
    url: ADDRESS, title: "Quarterly review", last_action: LAST[held], started_at: AT,
  },
});

const FACTS: PanelFacts = { address: "example.com/reports/2026/quarterly-review", pc: "This PC", forwarded: false, site: true, agent: true, tab: { name: "shell", workspace: "ovis" } };
const TAB = { reloads: 0 };

function Panel({ held, docked }: { held: Held; docked: boolean }) {
  return <WebPanel url={ADDRESS} frame={null} docked={docked} onClose={noop}
    details={(className, modal) => <BrowserPanelDetails facts={FACTS} className={className} modal={modal} />}
    notice={<BrowserControlView state={state(held)} onInput={noop} onHandBack={noop} />} />;
}

const HELD: readonly Held[] = ["agent", "person", "started"];
/** the window's own panel: its least width, and the one it opens at on a wide window */
const DOCKED = [320, 560] as const;
/** a tab of a pane's panel: as narrow as a split leaves it, up to a wide one */
const TABBED = [160, 240, 320, 480, 720] as const;

function List() {
  return (
    <main className="flex flex-col items-start gap-[var(--space-4)] bg-bg p-[var(--space-4)]">
      {DOCKED.flatMap((width) => HELD.map((held) => (
        <div key={`docked-${width}-${held}`} data-case={`docked-${width}-${held}`} className="flex" style={{ "--file-panel-shown-w": `${width}px` } as React.CSSProperties}>
          <Panel held={held} docked />
        </div>
      )))}
      {TABBED.flatMap((width) => HELD.map((held) => (
        // the frame PaneCanvas gives a pane's panel, in the flow here; the view inside it is DocPanel's
        <section key={`tab-${width}-${held}`} data-case={`tab-${width}-${held}`} className="doc-panel" style={{ position: "relative", width }}>
          <div className="doc-panel-view flex-auto min-w-0 min-h-0 flex flex-col">
            <WebPanelTabContext.Provider value={TAB}><Panel held={held} docked /></WebPanelTabContext.Provider>
          </div>
        </section>
      )))}
    </main>
  );
}

const named = (): Held => HELD.find((one) => `#${one}` === window.location.hash) ?? "agent";

function Popup() {
  const [held, setHeld] = useState(named);
  useEffect(() => {
    const onHash = (): void => setHeld(named());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  return <div data-case={`popup-${held}`}><Panel held={held} docked={false} /></div>;
}

const popup = new URLSearchParams(window.location.search).has("popup");
// in a callback, not awaited at the top: a dictionary's chunk imports this one, which a top-level await would still be holding
void loadLanguage(resolveLanguage(loadSettings().language)).then(() => {
  createRoot(document.getElementById("root")!).render(<React.StrictMode><SettingsProvider>{popup ? <Popup /> : <List />}</SettingsProvider></React.StrictMode>);
});
