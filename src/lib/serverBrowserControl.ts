/**
 * Taking an agent's tab of the browser a PC's server runs from its agent (server/browser-host/control.ts), over that
 * PC's `/ws` socket: who holds it, the holder's input, the selected text a copy brings back, and the files a file
 * chooser of its page asks for while held, sent in chunks (server/browser-host/routes.ts).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_UPLOAD_BYTES, UPLOAD_CHUNK_BYTES, type BrowserInput } from "../../shared/browser-input.ts";
import { machinePath } from "../../shared/machines.ts";
import { LIMITS_V1 } from "../../shared/relay-mux.ts";
import { apiFetch } from "./api-request-id.ts";
import { useMachineSessions } from "./machineSessionContext.tsx";

export type BrowserControlProblem = "busy" | "gone" | "refused" | "copy" | "too_large" | "paste_too_large" | "not_sent";

export interface ServerBrowserControl {
  /** the PC lets this connection take its browser's tabs */
  available: boolean;
  holder: "you" | "other" | null;
  /** a file chooser the tab's page opened while held, waiting for files: the same object until the page opens another */
  chooser: { multiple: boolean } | null;
  /** how much of the picked files went, in percent, while they go */
  sending: number | null;
  problem: BrowserControlProblem | null;
  take(): void;
  give(): void;
  input(input: BrowserInput): void;
  send(files: readonly File[]): Promise<void>;
  /** the page's chooser gets no files */
  dismiss(): void;
}

const PROBLEMS: Record<string, BrowserControlProblem> = { browser_busy: "busy", browser_tab_gone: "gone", browser_refused: "refused" };

export function useServerBrowserControl(machineId: string, tab: string): ServerBrowserControl {
  const socket = useMachineSessions()?.peek(machineId)?.socket ?? null;
  const [holder, setHolder] = useState<"you" | "other" | null>(null);
  const [chooser, setChooser] = useState<{ ticket: string; multiple: boolean } | null>(null);
  const [sending, setSending] = useState<number | null>(null);
  const [problem, setProblem] = useState<BrowserControlProblem | null>(null);
  const held = useRef(false);
  held.current = holder === "you";
  // a take asked for and not answered yet: leaving meanwhile still gives the tab back once the PC grants it
  const taking = useRef(false);

  useEffect(() => {
    if (socket === null) return;
    const off = socket.on((message) => {
      switch (message.type) {
        // a new connection holds nothing: the PC gave the tab back when the old one ended
        case "features":
          taking.current = false;
          setHolder(null);
          setChooser(null);
          return;
        case "browser-control":
          if (message.tab !== tab) return;
          taking.current = false;
          setHolder(message.holder);
          if (message.holder !== "you") setChooser(null);
          return;
        case "browser-copied":
          if (message.tab === tab) void navigator.clipboard?.writeText(message.text).then(() => {}, () => setProblem("copy"));
          return;
        case "browser-file-chooser":
          if (message.tab === tab) setChooser({ ticket: message.ticket, multiple: message.multiple });
          return;
        case "error":
          if (message.code in PROBLEMS) taking.current = false;
          if (message.code === "browser_not_held") setHolder(null);
          else if (message.code in PROBLEMS) setProblem(PROBLEMS[message.code]!);
          return;
      }
    });
    // leaving the tab's view gives it back to its agent
    return () => {
      off();
      if (held.current || taking.current) socket.browserControl(tab, "give");
      taking.current = false;
    };
  }, [socket, tab]);

  const take = useCallback(() => {
    setProblem(null);
    taking.current = socket !== null;
    socket?.browserControl(tab, "take");
  }, [socket, tab]);
  const give = useCallback(() => socket?.browserControl(tab, "give"), [socket, tab]);
  const input = useCallback((each: BrowserInput) => {
    if (each.kind === "insert") {
      // text whose message, its JSON escapes included, is past what the relay carries in one (a paste) is said here: sent,
      // it would close the connection there, and the PC takes no more at once anyway
      const message = JSON.stringify({ type: "browser-input", tab, input: each });
      if (new TextEncoder().encode(message).length > LIMITS_V1.max_ws_message_bytes) return setProblem("paste_too_large");
      setProblem((was) => was === "paste_too_large" ? null : was);
    }
    socket?.browserInput(tab, each);
  }, [socket, tab]);
  const dismiss = useCallback(() => setChooser(null), []);

  const send = useCallback(async (files: readonly File[]) => {
    if (chooser === null || files.length === 0) return;
    const total = files.reduce((sum, file) => sum + file.size, 0);
    if (total > MAX_UPLOAD_BYTES) return setProblem("too_large");
    const path = machinePath(machineId, `browser/tabs/${encodeURIComponent(tab)}/files`);
    const ticket = encodeURIComponent(chooser.ticket);
    setProblem(null);
    setSending(0);
    try {
      let sent = 0;
      for (const [index, file] of files.entries()) {
        let offset = 0;
        do {
          const chunk = file.slice(offset, offset + UPLOAD_CHUNK_BYTES);
          const answer = await apiFetch(`${path}/${index}?ticket=${ticket}&name=${encodeURIComponent(file.name)}&offset=${offset}`, { method: "PUT", body: chunk, headers: { "x-herdr-machine": "1" } });
          if (!answer.ok) return setProblem("not_sent");
          offset += chunk.size;
          sent += chunk.size;
          setSending(total === 0 ? 100 : Math.round((sent / total) * 100));
        } while (offset < file.size);
      }
      const answer = await apiFetch(`${path}?ticket=${ticket}`, { method: "POST", body: JSON.stringify({ sizes: files.map((file) => file.size) }), headers: { "content-type": "application/json", "x-herdr-machine": "1" } });
      if (!answer.ok) return setProblem("not_sent");
      setChooser(null);
    } catch {
      setProblem("not_sent");
    } finally {
      setSending(null);
    }
  }, [chooser, machineId, tab]);

  // the chooser as it came, one object until the page opens another: opening the device's picker again for the same
  // one would cut off the picker on screen
  return { available: socket?.controlsBrowser() === true, holder, chooser, sending, problem, take, give, input, send, dismiss };
}
