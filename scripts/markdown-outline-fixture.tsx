import React, { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import "../apps/web/src/tailwind.css";
import "../apps/web/src/styles.css";
import "../apps/web/src/components/ChatView.css";
import "../apps/web/src/components/PaneCanvas.css";
import { FileViewer } from "../apps/web/src/components/FileViewer.tsx";
import { SettingsProvider } from "../apps/web/src/lib/settings.ts";

declare global { interface Window { outlineQA: { keyboard: (active: boolean) => void } } }

function Fixture() {
  const [keyboardActive, setKeyboardActive] = useState(true);
  window.outlineQA = { keyboard: (active) => flushSync(() => setKeyboardActive(active)) };
  const pane = new URLSearchParams(location.search).has("pane");
  const viewer = <FileViewer path="guide.md" paneId={null} pane={pane} keyboardActive={keyboardActive} onClose={() => document.getElementById("root")!.replaceChildren()} />;
  // the frame a pane's document panel gives a tab (components/DocPanel.tsx), in the flow here
  return pane ? <div style={{ display: "flex", height: "100vh" }}><main style={{ flex: 1 }}><textarea aria-label="Pane input" /></main>
    <section className="doc-panel" style={{ position: "relative", width: 560 }}><div className="doc-panel-view flex-auto min-w-0 min-h-0 flex flex-col">{viewer}</div></section></div> : viewer;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><SettingsProvider><Fixture /></SettingsProvider></React.StrictMode>);
