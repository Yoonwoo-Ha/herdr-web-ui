import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import "../apps/web/src/tailwind.css";
import "../apps/web/src/fonts/fonts.css";
import "../apps/web/src/styles.css";
import { FileViewer } from "../apps/web/src/components/FileViewer.tsx";
import { MachineContext } from "../apps/web/src/lib/machineContext.tsx";
import { SettingsProvider, useSettings } from "../apps/web/src/lib/settings.ts";
import type { Settings } from "../apps/web/src/lib/settings-model.ts";
declare global { interface Window { virtualQA: { open: (path: string, machine?: string) => void; close: () => void; settings: (patch: Partial<Settings>) => void } } }
function Fixture() {
  const [target, setTarget] = useState<{ path: string; machine: string } | null>(null);
  const { update } = useSettings();
  window.virtualQA = { open: (path, machine = "local") => setTarget({ path, machine }), close: () => setTarget(null), settings: update };
  return <main>
    <button type="button">Outside</button>
    {target && <MachineContext.Provider value={target.machine}><FileViewer key={`${target.machine}:${target.path}`} path={target.path} paneId={null} onClose={() => setTarget(null)} /></MachineContext.Provider>}
  </main>;
}
createRoot(document.getElementById("root")!).render(<React.StrictMode><SettingsProvider><Fixture /></SettingsProvider></React.StrictMode>);
