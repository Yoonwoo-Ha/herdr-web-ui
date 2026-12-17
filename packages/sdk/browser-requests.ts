import {
  BROWSER_PANELS_PATH,
  type BrowserPanel, type BrowserPanelClosed, type BrowserPanelDisplay, type BrowserPanelList, type BrowserPanelOpened, type OpenBrowserPanelRequest,
} from "../protocol/browser-panel.ts";

type Ask = <T>(url: string, init: RequestInit) => Promise<T>;

const FROM_APP = { "x-herdr-machine": "1" };
const one = (id: string, rest = ""): string => `${BROWSER_PANELS_PATH}/${encodeURIComponent(id)}${rest}`;
const read = (signal?: AbortSignal): RequestInit => ({ method: "GET", cache: "no-store", ...(signal && { signal }) });

/**
 * The browser panel routes (packages/protocol/browser-panel.ts) as wire values. They are asked of the server the
 * caller talks to, which keeps the panels of all its PCs: a PC is named in the request, never in the path.
 */
export function browserRequests(ask: Ask) {
  return {
    async list(machineId?: string, signal?: AbortSignal): Promise<BrowserPanel[]> {
      const url = machineId === undefined ? BROWSER_PANELS_PATH : `${BROWSER_PANELS_PATH}?machine_id=${encodeURIComponent(machineId)}`;
      return (await ask<BrowserPanelList>(url, read(signal))).panels;
    },
    async open(request: OpenBrowserPanelRequest, signal?: AbortSignal): Promise<BrowserPanel> {
      const init = { method: "POST", headers: { ...FROM_APP, "content-type": "application/json" }, body: JSON.stringify(request), ...(signal && { signal }) };
      return (await ask<BrowserPanelOpened>(BROWSER_PANELS_PATH, init)).panel;
    },
    async get(id: string, signal?: AbortSignal): Promise<BrowserPanel> {
      return (await ask<BrowserPanelOpened>(one(id), read(signal))).panel;
    },
    /**
     * `x-herdr-update`: the server forwards a port to an SSH PC only for a request that carries it, since no form on
     * another site's page can send a header of its own (update-api.ts updateRequestAllowed). It is no credential: any
     * caller sends it, and what lets one in is the owner's own.
     */
    display(id: string, signal?: AbortSignal): Promise<BrowserPanelDisplay> {
      return ask<BrowserPanelDisplay>(one(id, "/display"), { method: "POST", headers: { ...FROM_APP, "x-herdr-update": "1" }, ...(signal && { signal }) });
    },
    async close(id: string, tabId?: string, signal?: AbortSignal): Promise<BrowserPanel | null> {
      const query = tabId === undefined ? "" : `?tab_id=${encodeURIComponent(tabId)}`;
      return (await ask<BrowserPanelClosed>(one(id, query), { method: "DELETE", headers: FROM_APP, ...(signal && { signal }) })).panel;
    },
  };
}
