import React, { Profiler, useState } from "react";
import { createRoot } from "react-dom/client";
import { HISTORY_PROMPTS, SettingsProvider } from "../apps/web/src/lib/settings.ts";
import { terminalColors } from "../apps/web/src/lib/themes.ts";
import { PaneTerminal } from "../apps/web/src/components/PaneTerminal.tsx";
import { ChatView } from "../apps/web/src/components/ChatView.tsx";
import { useWholeOutput } from "../apps/web/src/lib/useWholeOutput.ts";
import { MachineContext } from "../apps/web/src/lib/machineContext.tsx";
import { useUpdates } from "../apps/web/src/lib/updates.ts";
import { observePaneSessions } from "../apps/web/src/lib/liveSessions.ts";
import { paneSessionKey } from "../packages/protocol/live-session.ts";
import { prefetchPaneConversation } from "../apps/web/src/lib/api.ts";
import { UpdateNotice } from "../apps/web/src/components/UpdateControls.tsx";
import { loadKatex } from "../apps/web/src/components/Markdown.tsx";
import "../apps/web/src/tailwind.css";
import "../apps/web/src/styles.css";

declare global { interface Window { qa: { requests: { url: string; signal: AbortSignal; resolve: (text: string) => void; reject: () => void }[]; commits: string[][]; answered: string[]; target: (url: string, scope: string) => void; chat: (pane: string, machine?: string) => void; select: (pane: string, machine: string, agent?: string) => void; refresh: () => void; session: (pane: string, value: string) => void; press: (pane: string) => void; visible: (visible: boolean) => void; katex: () => Promise<"loaded" | "failed"> } } }
const nativeFetch = window.fetch;
window.qa = { requests: [], commits: [], answered: [], target: () => {}, chat: () => {}, select: () => {}, refresh: () => {}, session: () => {}, press: () => {}, visible: () => {},
  // how the page's one KaTeX load ended: call it once an expression has started that load
  katex: () => loadKatex().then(() => "loaded" as const, () => "failed" as const) };
const rosterSessions = new Map<string, string>();
let rosterChanged = () => {};
window.qa.session = (pane, value) => {
  const named = { pane_id: pane, agent: "claude", agent_session: { agent: "claude", kind: "id", source: "herdr:claude", value } };
  observePaneSessions([{ id: "local", snapshot: { panes: [named] } }]);
  rosterSessions.set(pane, paneSessionKey(named));
  rosterChanged();
};
window.fetch = (input, init) => {
  const url = String(input);
  if (!url.includes("tool-output") && !url.startsWith("/qa-output")) {
    const answer = nativeFetch(input, init);
    if (url.includes("/conversation?")) {
      const parsed = new URL(url, location.href);
      const key = `${/\/api\/machines\/([^/]+)\//.exec(parsed.pathname)?.[1] ?? "local"}/${parsed.searchParams.get("pane_id")}`;
      const ended = () => { window.qa.answered.push(key); };
      answer.then(ended, ended);
    }
    return answer;
  }
  // Deliberately ignores cancellation: late transports must still be harmless.
  return new Promise((resolve, reject) => window.qa.requests.push({ url, signal: init!.signal as AbortSignal,
    resolve: (text) => resolve(new Response(text)), reject: () => reject(new Error("late failure")) }));
};
function UpdatesLine() {
  return <UpdateNotice updates={useUpdates(false)} onOpen={() => {}} />;
}
function Fixture() {
  const [target, setTarget] = useState({ url: "/qa-output?pane=a&ref=x", scope: "one" });
  const [pane, setPane] = useState("a");
  const [machine, setMachine] = useState("local");
  const [refresh, setRefresh] = useState(0);
  const [visible, setVisible] = useState(true);
  const output = useWholeOutput(target.url, target.scope);
  window.qa.target = (url, scope) => setTarget({ url, scope });
  window.qa.chat = (pane, machine = "local") => { setPane(pane); setMachine(machine); };
  window.qa.refresh = () => setRefresh((value) => value + 1);
  window.qa.visible = setVisible;
  return <><UpdatesLine /><button id="fetch-output" onClick={() => { output.load(); output.load(); }}>Load output</button><output id="output">{output.state}:{output.text}</output>
    <div style={{ position: "relative", height: 600 }}><MachineContext.Provider value={machine}><ChatView key={machine} paneId={pane} refreshKey={refresh} visible={visible} connected={false} ended={false} agent={null} agentStatus={null} /></MachineContext.Provider></div></>;
}
function Product({ pane, machine, agent }: { pane: string; machine: string; agent: string }) {
  const [, setRoster] = useState(0);
  rosterChanged = () => setRoster((value) => value + 1);
  window.qa.press = (pressed) => prefetchPaneConversation(pressed, "local", HISTORY_PROMPTS);
  return <div style={{ position: "relative", height: 600 }}><MachineContext.Provider value={machine}><Profiler id="product-pane" onRender={() => {
    window.qa.commits.push(Array.from(document.querySelectorAll(".chat-turn"), (turn) => turn.textContent ?? ""));
  }}><PaneTerminal key={machine} paneId={pane} agent={agent} agentSession={rosterSessions.get(pane) ?? null} view="chat" terminalFontSize={14} terminalWheelSpeed={1} terminalFontFamily="" colors={terminalColors("amber", "dark")} /></Profiler></MachineContext.Provider></div>;
}
function Root() {
  const [selected, setSelected] = useState<{ pane: string; machine: string; agent: string } | null>(null);
  window.qa.select = (pane, machine, agent = "codex") => setSelected({ pane, machine, agent });
  // The hook and ChatView checks keep StrictMode. The real PaneTerminal is mounted outside it:
  // xterm's viewport callbacks can outlive StrictMode's synthetic terminal unmount.
  return selected ? <SettingsProvider><Product pane={selected.pane} machine={selected.machine} agent={selected.agent} /></SettingsProvider>
    : <React.StrictMode><SettingsProvider><Fixture /></SettingsProvider></React.StrictMode>;
}
createRoot(document.getElementById("root")!).render(<Root />);
