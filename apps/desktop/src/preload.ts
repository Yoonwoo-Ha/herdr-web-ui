import { contextBridge, ipcRenderer, webFrame } from "electron";
import { linkHold } from "./openLink.ts";
import { applyMacTitleBar, isMacTitleBarState, macTitleBarFromArgv, type MacTitleBarState } from "./titleBar.ts";

// the starting state comes with the window's arguments; main pushes each change, and the live state again once a page loads
if (process.platform === "darwin") {
  let latestTitleBar: MacTitleBarState | null = macTitleBarFromArgv(process.argv);
  const syncTitleBar = (): void => {
    if (document.documentElement) applyMacTitleBar(document.documentElement, latestTitleBar, webFrame.getZoomFactor());
  };
  syncTitleBar();
  document.addEventListener("readystatechange", syncTitleBar);
  window.addEventListener("DOMContentLoaded", syncTitleBar, { once: true });
  window.addEventListener("resize", syncTitleBar);
  ipcRenderer.on("ovis:titlebar", (_event, state: unknown) => {
    latestTitleBar = isMacTitleBarState(state) ? state : null;
    syncTitleBar();
  });
}

// the update the app has downloaded (main.ts UpdateLine, or null), for the connection screen and the
// server's pages alike: main answers only those
contextBridge.exposeInMainWorld("ovisUpdate", {
  current: (): Promise<unknown> => ipcRenderer.invoke("ovis:update"),
  onChange: (listener: (update: unknown) => void): (() => void) => {
    const heard = (_event: unknown, update: unknown) => listener(update);
    ipcRenderer.on("ovis:update", heard);
    return () => { ipcRenderer.removeListener("ovis:update", heard); };
  },
  /** Restart to Update; settles only when Ovis keeps running after it (a .deb's password prompt cancelled) */
  install: (): Promise<void> => ipcRenderer.invoke("ovis:update-install"),
  close: (version: string): void => ipcRenderer.send("ovis:update-close", version),
  // Settings → About: the app's version and its own check (main.ts appUpdate, updates.ts AppUpdateState)
  state: (): Promise<unknown> => ipcRenderer.invoke("ovis:update-state"),
  onState: (listener: (state: unknown) => void): (() => void) => {
    const heard = (_event: unknown, state: unknown) => listener(state);
    ipcRenderer.on("ovis:update-state", heard);
    return () => { ipcRenderer.removeListener("ovis:update-state", heard); };
  },
  /** checks now, and downloads what it finds: what follows comes through onState */
  check: (): Promise<void> => ipcRenderer.invoke("ovis:update-check"),
  /** Get beta updates: "beta" or "stable", then a check on that channel; the state's channel follows */
  setChannel: (channel: string): Promise<void> => ipcRenderer.invoke("ovis:update-channel", channel),
});

// only the app's own connection screen gets the bridge, never a page the server serves
const isConnectionScreen = location.protocol === "file:";
if (isConnectionScreen) {
  contextBridge.exposeInMainWorld("ovisDesktop", {
    status: () => ipcRenderer.invoke("ovis:status"),
    onStatus: (listener: (status: unknown) => void) => {
      ipcRenderer.on("ovis:status", (_event, status: unknown) => listener(status));
    },
    retry: () => ipcRenderer.send("ovis:retry"),
    // a failed start's action the page showed ({ action }, or { action: "free-port", pid }): main runs it only while its
    // own status still offers exactly that (startFailure.ts requestedAction)
    act: (request: unknown) => ipcRenderer.send("ovis:act", request),
    showLogs: () => ipcRenderer.send("ovis:logs"),
  });
} else {
  // the pane an ovis:// link names (main.ts openLink, openLink.ts), as a query of the deep link's
  // names: main tells only its own server's page, as soon as it has loaded, so the one link that
  // came before the page listens is held for it (openLink.ts linkHold)
  const links = linkHold();
  ipcRenderer.on("ovis:open-link", (_event, query: unknown) => links.receive(query));
  contextBridge.exposeInMainWorld("ovisLink", {
    onOpen: (listener: (query: string) => void): void => links.onOpen(listener),
  });
  // a clicked alert (apps/web/src/lib/notifications.ts) brings back a window hidden in the tray or minimised
  contextBridge.exposeInMainWorld("ovisWindow", { show: (): void => ipcRenderer.send("ovis:window-show") });
  // Settings → Browser for links (apps/web/src/lib/externalLink.ts): a page names a browser main found by its id, never a program
  contextBridge.exposeInMainWorld("ovisBrowsers", {
    list: (): Promise<unknown> => ipcRenderer.invoke("ovis:browsers"),
    choose: (id: string | null): Promise<void> => ipcRenderer.invoke("ovis:browser-choose", id),
    open: (url: string): void => ipcRenderer.send("ovis:browser-open", url),
  });
  // Settings → About → Terminal command (main.ts, terminalCommand.ts): where the `ovis` command is, and adding it
  contextBridge.exposeInMainWorld("ovisCommand", {
    state: (): Promise<unknown> => ipcRenderer.invoke("ovis:command"),
    install: (): Promise<unknown> => ipcRenderer.invoke("ovis:command-install"),
  });
  // Settings → Runtime (main.ts, coreSession.ts): which switch of hc session the app offers, and that switch
  contextBridge.exposeInMainWorld("ovisSession", {
    state: (): Promise<unknown> => ipcRenderer.invoke("ovis:session"),
    switch: (): Promise<unknown> => ipcRenderer.invoke("ovis:session-switch"),
  });
  // the server's pages sign in to the account through the system browser (apps/web/src/accountSignIn.ts);
  // passed via webPreferences.additionalArguments to avoid a synchronous renderer IPC round-trip on load,
  // and exposed only on the local server's own loopback origin (main enforces ours() on start/open too)
  const isLocalServerPage = location.protocol === "http:" && (location.hostname === "127.0.0.1" || location.hostname === "localhost");
  const accountArgPrefix = "--ovis-account-service=";
  const rawAccountArg = isLocalServerPage ? process.argv.find((arg) => arg.startsWith(accountArgPrefix)) : undefined;
  let named: { service?: unknown; providers?: unknown } | null = null;
  if (rawAccountArg !== undefined) {
    try { named = JSON.parse(rawAccountArg.slice(accountArgPrefix.length)) as { service?: unknown; providers?: unknown } | null; } catch { named = null; }
  }
  if (typeof named?.service === "string") {
    contextBridge.exposeInMainWorld("ovisAccount", {
      service: named.service,
      providers: Array.isArray(named.providers) ? named.providers.filter((name): name is string => typeof name === "string") : [],
      start: (): Promise<string> => ipcRenderer.invoke("ovis:account-start"),
      open: (url: string): Promise<string> => ipcRenderer.invoke("ovis:account-open", url),
    });
  }
}
