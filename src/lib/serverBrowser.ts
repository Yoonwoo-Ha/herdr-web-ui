/**
 * The browser a PC's server runs for its agents (server/browser-host/host.ts) as the right panel shows it: the agents'
 * tabs of the selected PC, read again every few seconds while the page is in sight, and a still picture of each.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { machinePath } from "../../shared/machines.ts";
import { apiFetch } from "./api-request-id.ts";
import { useRunsBrowser } from "./desktopBrowser.ts";
import type { MachineSessionRegistry } from "./machineSession.ts";
import { useSettings } from "./settings.ts";
import type { ChromeDownloadState } from "../../shared/protocol.ts";

const SERVER_BROWSER_CHROME = "/api/browser/chrome";
/** how often a download of Chrome for Testing in progress is read again */
export const CHROME_DOWNLOAD_POLL_MS = 1000;
import { getTransport, serverResourceUrl } from "./transport.ts";
import { RelayResourceTooLargeError, revokeResourceUrl } from "./relay/resources.ts";
import type { WebSocketLike } from "./transport.ts";

/** how often the tabs and each card's picture are read again while they show */
export const SERVER_BROWSER_POLL_MS = 4000;
/** slower poll interval once a PC reports its built-in server browser is turned off */
export const SERVER_BROWSER_DISABLED_POLL_MS = 60_000;
const NO_SERVER_BROWSER = Symbol("no_server_browser");

export interface ServerBrowserTab {
  id: string;
  title: string;
  /** without its query and fragment, as the server shows it */
  address: string;
  /** the pane whose agent opened it, and the agent its token was issued for */
  owner: string | null;
  agent: string | null;
}

const text = (value: unknown): string | null => typeof value === "string" ? value : null;

/** the server's answer as this page reads it; null when it is no list of tabs */
export function serverBrowserTabs(value: unknown): ServerBrowserTab[] | null {
  const tabs = typeof value === "object" && value !== null ? (value as { tabs?: unknown }).tabs : undefined;
  if (!Array.isArray(tabs)) return null;
  return tabs.flatMap((row) => {
    const tab = typeof row === "object" && row !== null ? row as Record<string, unknown> : {};
    const id = text(tab["id"]);
    return id === null || !/^[A-Za-z0-9_-]{1,64}$/.test(id) ? [] : [{ id, title: text(tab["title"]) ?? "", address: text(tab["address"]) ?? "", owner: text(tab["owner"]), agent: text(tab["agent"]) }];
  });
}

/**
 * The person's own browser the tabs are in, as the PC names it in the same answer, while its agents use that one
 * (shared/browser-own.ts); null for the Ovis browser, and from a server that names none.
 */
export function serverBrowserName(value: unknown): string | null {
  const name = typeof value === "object" && value !== null ? text((value as { browser?: unknown }).browser) : null;
  return name === "" ? null : name;
}

/** a file an agent's tab downloaded, kept on that PC (server/browser-host/host.ts ServerBrowserResult) */
export interface ServerBrowserResult {
  id: string;
  name: string;
  /** ms since the epoch */
  at: number;
  bytes: number | null;
  done: boolean;
  agent: string | null;
}

/** the server's answer as this page reads it; null when it is no list of results */
export function serverBrowserResults(value: unknown): ServerBrowserResult[] | null {
  const results = typeof value === "object" && value !== null ? (value as { results?: unknown }).results : undefined;
  if (!Array.isArray(results)) return null;
  return results.flatMap((row) => {
    const result = typeof row === "object" && row !== null ? row as Record<string, unknown> : {};
    const id = text(result["id"]), at = result["at"], bytes = result["bytes"];
    if (id === null || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || typeof at !== "number") return [];
    return [{ id, name: text(result["name"]) ?? "download", at, bytes: typeof bytes === "number" && bytes >= 0 ? bytes : null, done: result["done"] === true, agent: text(result["agent"]) }];
  });
}

export interface ServerBrowserState {
  tabs: ServerBrowserTab[];
  results: ServerBrowserResult[];
  /** the person's own browser those tabs are in (serverBrowserName) */
  browser: string | null;
}

/** the agents' tabs of `candidate`'s own browser and what they downloaded, while it runs one with its setting on; null otherwise or while not asked */
export function useServerBrowserTabs(candidate: string | null, sessions?: MachineSessionRegistry): ServerBrowserState | null {
  // asked only of a PC that says it runs one with its setting on, once it has said so: one turned off is asked nothing
  const hosts = useRunsBrowser(candidate, sessions);
  const machineId = hosts ? candidate : null;
  // kept with the PC it was read from: another PC's tabs are never shown as this one's, not even for the render before the effect
  const [kept, setKept] = useState<{ machineId: string | null; state: ServerBrowserState | null }>({ machineId: null, state: null });
  const setState = useCallback((state: ServerBrowserState | null) => setKept({ machineId, state }), [machineId]);
  const readNow = useRef<(() => void) | null>(null);
  useEffect(() => {
    setState(null);
    if (machineId === null) return;
    let alive = true;
    // one timer, set as each read starts, so a read that never settles does not stop the next ones
    let timer: ReturnType<typeof setTimeout> | undefined;
    // reads may overlap on a slow link: an answer is shown unless a newer read has answered already
    let asked = 0, shown = 0;
    // the PC said its browser is turned off: asked again only once a minute
    let off = false;
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(read, off ? SERVER_BROWSER_DISABLED_POLL_MS : SERVER_BROWSER_POLL_MS);
    };
    const read = () => {
      clearTimeout(timer);
      if (!alive || document.visibilityState === "hidden") return;
      const ask = ++asked;
      wait();
      const get = <T,>(path: string, parse: (value: unknown) => T | null) => apiFetch(machinePath(machineId, path), { cache: "no-store" })
        .then(async (answer): Promise<T | null | typeof NO_SERVER_BROWSER> => {
          if (answer.ok) return parse(await answer.json());
          // Always drain or cancel unread error bodies so Chromium releases the Mojo DataPipe FD.
          let code: unknown = null;
          try {
            const err = await answer.json() as { error?: { code?: unknown } };
            code = err?.error?.code ?? null;
          } catch {
            try { await answer.body?.cancel(); } catch {}
          }
          if (answer.status === 404 && code === "no_server_browser") return NO_SERVER_BROWSER;
          return null;
        });
      // a read that did not reach the PC keeps what is shown; only the PC's answer (none, or a list) changes it
      const listed = (value: unknown) => { const tabs = serverBrowserTabs(value); return tabs === null ? null : { tabs, browser: serverBrowserName(value) }; };
      void Promise.all([get("browser/tabs", listed), get("browser/results", serverBrowserResults)])
        .then(([tabs, results]) => {
          if (!alive || ask < shown) return;
          shown = ask;
          const wasOff = off;
          if (tabs === NO_SERVER_BROWSER || results === NO_SERVER_BROWSER) {
            off = true;
            setState(null);
          } else {
            off = false;
            setState(tabs === null ? null : { ...tabs, results: results ?? [] });
          }
          if (off !== wasOff) wait();
        }, () => {});
    };
    readNow.current = read;
    read();
    document.addEventListener("visibilitychange", read);
    return () => { alive = false; readNow.current = null; clearTimeout(timer); document.removeEventListener("visibilitychange", read); };
  }, [machineId, setState]);
  // the browser turned on here is asked for at once, not after the slower wait of one turned off
  const { settings: { builtInBrowser } } = useSettings();
  const wasOn = useRef(builtInBrowser);
  useEffect(() => {
    if (builtInBrowser && !wasOn.current) readNow.current?.();
    wasOn.current = builtInBrowser;
  }, [builtInBrowser]);
  return kept.machineId === machineId ? kept.state : null;
}

/**
 * Fetches a download from the PC to this device as a file, only when asked (through the relay that means its bytes):
 * "saved", "too-large" where the relay can hand this page a file only whole and this one is past what it holds
 * (src/lib/relay/resources.ts), or "failed".
 */
export async function downloadServerBrowserResult(machineId: string, result: ServerBrowserResult): Promise<"saved" | "too-large" | "failed"> {
  try {
    const url = await serverResourceUrl(machinePath(machineId, `browser/results/${result.id}`));
    const link = document.createElement("a");
    link.href = url;
    link.download = result.name;
    document.body.append(link);
    link.click();
    link.remove();
    if (url.startsWith("blob:")) setTimeout(() => revokeResourceUrl(url), 60_000);
    return "saved";
  } catch (error) {
    return error instanceof RelayResourceTooLargeError ? "too-large" : "failed";
  }
}

/**
 * The selected PC's own browser as this page shows it (`machineId`, null when no PC is selected): beside the pane on a `wide`
 * window, else from More (`offered`) as a sheet of its tabs and the one opened from it over the whole screen (`sheet`).
 * Its tabs are read (`useServerBrowserTabs`) only while one of those can show; `live` is the tab shown large, while that
 * PC still lists it.
 */
export function useServerBrowserPanel(machineId: string | null, wide: boolean, sessions?: MachineSessionRegistry) {
  const hosts = useRunsBrowser(machineId, sessions);
  const [opened, setOpened] = useState<"cards" | "live" | null>(null);
  // a sheet is one PC's on a narrow window: another PC or a wide window puts it away
  useEffect(() => { setOpened(null); }, [machineId, wide]);
  const state = useServerBrowserTabs(machineId !== null && (wide || opened !== null) ? machineId : null, sessions);
  const tabs = state?.tabs ?? null;
  const [shown, setShown] = useState<{ machineId: string; id: string } | null>(null);
  const live = machineId !== null && shown?.machineId === machineId ? tabs?.find((tab) => tab.id === shown.id) ?? null : null;
  const open = useCallback((id: string) => {
    if (machineId === null) return;
    setShown({ machineId, id });
    if (!wide) setOpened("live");
  }, [machineId, wide]);
  const close = useCallback(() => { setShown(null); setOpened(null); }, []);
  const openSheet = useCallback(() => setOpened("cards"), []);
  // the tab opened from the sheet, or the sheet itself, also while its list is on its way or once that tab is gone
  const sheet = wide || machineId === null || opened === null ? null : opened === "live" && live !== null ? "live" : "cards";
  return { tabs, results: state?.results ?? [], browser: state?.browser ?? null, live, open, close, offered: hosts && !wide && machineId !== null, sheet, openSheet };
}

/** how long a PC has to bring a window forward: a browser that hangs answers nothing, and the card's button waits for the answer */
const SHOW_TAB_DEADLINE_MS = 8000;

/**
 * Brings an agent's window in the person's own browser to the front on that PC; false when the PC did not (the window
 * is gone, a device that only watches) or did not answer in time.
 */
export async function showServerBrowserTab(machineId: string, id: string): Promise<boolean> {
  try {
    return (await apiFetch(machinePath(machineId, `browser/tabs/${id}/front`), { method: "POST", headers: { "x-herdr-machine": "1" }, signal: AbortSignal.timeout(SHOW_TAB_DEADLINE_MS) })).ok;
  } catch {
    return false;
  }
}

/** a still picture of one of those tabs as a data URL, kept nowhere; null when the server has none */
export async function serverBrowserPicture(machineId: string, id: string): Promise<string | null> {
  try {
    const answer = await apiFetch(machinePath(machineId, `browser/tabs/${id}/picture`), { cache: "no-store" });
    if (!answer.ok || answer.headers.get("content-type") !== "image/jpeg") { void answer.body?.cancel().catch(() => {}); return null; }
    const bytes = new Uint8Array(await answer.arrayBuffer());
    let binary = "";
    for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    return `data:image/jpeg;base64,${btoa(binary)}`;
  } catch {
    return null;
  }
}

/** the server's word on downloading Chrome for Testing for this page's own PC (POST and GET /api/browser/chrome); null when it is none */
export function chromeDownloadState(value: unknown): ChromeDownloadState | null {
  const answer = typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
  switch (answer["state"]) {
    case "idle": return { state: "idle" };
    case "installing": return { state: "installing" };
    case "downloading": return { state: "downloading", received: Number(answer["received"]) || 0, total: Number(answer["total"]) || 0 };
    case "failed": return { state: "failed", error: text(answer["error"]) ?? "" };
    default: {
      const error = typeof answer["error"] === "object" && answer["error"] !== null ? text((answer["error"] as Record<string, unknown>)["message"]) : null;
      return error === null ? null : { state: "failed", error };
    }
  }
}

/** reads how the download goes, or starts it (`start`); a failure to reach the PC is a failed download */
export async function chromeDownload(start = false): Promise<ChromeDownloadState> {
  try {
    const answer = await apiFetch(SERVER_BROWSER_CHROME, start ? { method: "POST" } : { cache: "no-store" });
    return chromeDownloadState(await answer.json()) ?? { state: "failed", error: `HTTP ${answer.status}` };
  } catch (error) {
    return { state: "failed", error: error instanceof Error ? error.message : String(error) };
  }
}

export type LiveEnd = "closed" | "time" | "busy" | "none" | "large" | "lost";

export interface LiveView {
  /** the newest picture of the tab (an object URL), null before the first */
  picture: string | null;
  paused: "slow" | "idle" | null;
  ended: LiveEnd | null;
}

/**
 * The tab as it changes (server/browser-host/live.ts), while the page is in sight: its socket closes when the page is
 * hidden, so no picture is drawn for nobody, and opens again when it shows. `drawn` says the shown picture was drawn
 * (an ack, where the PC asked for them); `resume` goes on after a pause for a viewer that said nothing for a while.
 */
export function useServerBrowserLive(machineId: string, tab: string): LiveView & { drawn: () => void; resume: () => void } {
  const [view, setView] = useState<LiveView>({ picture: null, paused: null, ended: null });
  const [shown, setShown] = useState(() => document.visibilityState !== "hidden");
  const socket = useRef<WebSocketLike | null>(null);
  const acks = useRef(false);
  useEffect(() => {
    const seen = () => setShown(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, []);
  useEffect(() => {
    if (!shown) return;
    setView({ picture: null, paused: null, ended: null });
    const url = `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}${machinePath(machineId, "browser/live")}?tab=${encodeURIComponent(tab)}`;
    const opened = getTransport().openSocket(url);
    opened.binaryType = "arraybuffer";
    socket.current = opened;
    let picture: string | null = null;
    let ended = false;
    opened.onmessage = (event) => {
      // a socket this view already left (hidden, another tab) tells it nothing more
      if (socket.current !== opened) return;
      if (typeof event.data !== "string") {
        const next = URL.createObjectURL(new Blob([event.data as ArrayBuffer], { type: "image/jpeg" }));
        if (picture !== null) URL.revokeObjectURL(picture);
        picture = next;
        // a picture ends a slow pause, never one for a viewer that said nothing for a while: that waits for Keep watching
        setView((before) => ({ ...before, picture: next, paused: before.paused === "idle" ? "idle" : null }));
        return;
      }
      let told: { type?: unknown; ack?: unknown; reason?: unknown };
      try {
        told = JSON.parse(event.data) as typeof told;
      } catch {
        return;
      }
      if (told.type === "hello") acks.current = told.ack === true;
      if (told.type === "paused" && (told.reason === "slow" || told.reason === "idle")) setView((before) => ({ ...before, paused: told.reason as "slow" | "idle" }));
      if (told.type === "ended") {
        ended = true;
        const reason = told.reason;
        setView((before) => ({ ...before, ended: reason === "closed" || reason === "time" || reason === "busy" || reason === "none" || reason === "large" ? reason : "lost" }));
      }
    };
    opened.onclose = () => { if (socket.current === opened && !ended) setView((before) => ({ ...before, ended: "lost" })); };
    return () => {
      ended = true;
      socket.current = null;
      opened.close();
      if (picture !== null) URL.revokeObjectURL(picture);
    };
  }, [machineId, tab, shown]);
  const say = useCallback((type: "ack" | "resume") => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify({ type }));
  }, []);
  const drawn = useCallback(() => { if (acks.current) say("ack"); }, [say]);
  const resume = useCallback(() => {
    setView((before) => ({ ...before, paused: null }));
    say("resume");
  }, [say]);
  return { ...view, drawn, resume };
}
