/**
 * Hands a page what the app does for it: a page of Ovis its part (packages/wire/desktop-app.ts), and the app's own page its
 * own (view.ts). The main process says which of the two this is, and looks again at each request who asks.
 */
import { contextBridge, ipcRenderer } from "electron";
import type { AppAlert, OvisApp } from "../../../packages/wire/desktop-app.ts";
import type { Press, Shown, StartBridge } from "./view.ts";

/** Hands on what the main process says on `channel`; what came before somebody listens waits, the last one alone. */
function heard<T>(channel: string): (listener: (said: T) => void) => void {
  let last: { said: T } | null = null, listening: ((said: T) => void) | null = null;
  ipcRenderer.on(channel, (_event, said: T) => { if (listening) listening(said); else last = { said }; });
  return (listener) => {
    listening = listener;
    if (last) listener(last.said);
    last = null;
  };
}

const who = ipcRenderer.sendSync("ovis:who") as { page: "start" } | { page: OvisApp["window"]; version: string } | null;
if (who?.page === "start") {
  contextBridge.exposeInMainWorld("ovisStart", { onView: heard<Shown>("ovis:view"), press: (press: Press) => ipcRenderer.send("ovis:press", press) } satisfies StartBridge);
} else if (who) {
  contextBridge.exposeInMainWorld("ovisApp", {
    version: who.version, window: who.page,
    alert: (alert: AppAlert) => ipcRenderer.invoke("ovis:alert", alert),
    takeBack: (tag) => ipcRenderer.send("ovis:take-back", tag),
    isSeen: () => ipcRenderer.invoke("ovis:is-seen"),
    tell: (waiting) => ipcRenderer.send("ovis:tell", waiting),
    show: (open) => ipcRenderer.send("ovis:show", open),
    onOpen: heard<string>("ovis:open"),
    signIn: { returns: () => ipcRenderer.invoke("ovis:sign-in-returns"), open: (page) => ipcRenderer.invoke("ovis:sign-in", page), end: () => ipcRenderer.send("ovis:sign-in-end") },
    ...who.page === "tray" && { tray: {
      fits: (height) => ipcRenderer.send("ovis:fits", height), hide: () => ipcRenderer.send("ovis:hide"), quit: () => ipcRenderer.send("ovis:quit"),
      onUpdate: heard<string | null>("ovis:update"), update: () => ipcRenderer.send("ovis:install"),
    } satisfies NonNullable<OvisApp["tray"]> },
  } satisfies OvisApp);
}
// a Mac has the buttons of a window without a bar over its page, which leaves their row free (apps/web/client/style.css)
if (who && process.platform === "darwin" && who.page !== "tray") {
  const bar = (): void => { document.documentElement?.setAttribute("data-window-buttons", ""); };
  bar();
  document.addEventListener("readystatechange", bar);
  ipcRenderer.on("ovis:full-screen", (_event, is: boolean) => { document.documentElement.toggleAttribute("data-window-buttons", !is); });
}
