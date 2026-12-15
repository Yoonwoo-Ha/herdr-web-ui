import "../apps/web/src/tailwind.css";
import "../apps/web/src/styles.css";
import { Profiler, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatView } from "../apps/web/src/components/ChatView.tsx";
import { MachineContext } from "../apps/web/src/lib/machineContext.tsx";
import { SettingsProvider } from "../apps/web/src/lib/settings.ts";
import { OpenFileContext } from "../apps/web/src/lib/filePaths.ts";

declare global {
  interface Window {
    chatQa: {
      refresh: () => void;
      page: (direction: -1 | 1) => void;
      resize: (height: number, width?: number) => void;
      machine: (machine: string) => void;
      status: (status: "working" | "idle") => void;
      interactive: (on: boolean) => void;
    };
  }
}

function Fixture() {
  const [refresh, setRefresh] = useState(0);
  const [height, setHeight] = useState(window.innerHeight);
  const [width, setWidth] = useState<number | "100%">("100%");
  const [machine, setMachine] = useState("local");
  const [status, setStatus] = useState<"working" | "idle">("working");
  const [interactive, setInteractive] = useState(false);
  const pageScroll = useRef<((direction: -1 | 1) => void) | null>(null);
  window.chatQa = {
    refresh: () => setRefresh((value) => value + 1),
    page: (direction) => pageScroll.current?.(direction),
    resize: (height, width) => { setHeight(height); if (width !== undefined) setWidth(width); },
    machine: setMachine,
    status: setStatus,
    interactive: setInteractive,
  };
  return <div className="terminal-host"><div className="terminal-stack is-chat" style={{ position: "relative", height, width }}>
    <MachineContext.Provider value={machine}>
      <Profiler id="chat" onRender={() => window.dispatchEvent(new Event("chat-qa-commit"))}>
        <OpenFileContext.Provider value={() => {}}>
          <ChatView key={machine} paneId="same-pane" refreshKey={refresh} connected ended={false} interactive={interactive} quotable={interactive} agent={null} agentStatus={status} pageScroll={pageScroll}
            onMetadata={(_pane, metadata) => window.dispatchEvent(new CustomEvent("chat-qa-answer", { detail: metadata }))} />
        </OpenFileContext.Provider>
      </Profiler>
    </MachineContext.Provider>
  </div></div>;
}

const root = document.getElementById("root");
if (!root) throw new Error("Chat fixture root missing");
createRoot(root).render(<SettingsProvider><Fixture /></SettingsProvider>);
