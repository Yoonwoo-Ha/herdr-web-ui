import type { BrowserPanel, BrowserPanelDisplay } from "../protocol/browser-panel.ts";
import { browserRequests } from "./browser-requests.ts";
import { OvisError, assertKnownKeys } from "./errors.ts";
import { type OvisTransport, assertValidMachineId, requestJson } from "./transport.ts";

export interface BrowserPanelOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface OpenBrowserPanelOptions extends BrowserPanelOptions {
  /** `viewer`, the only profile there is: the page uses the profile of the browser that shows it. */
  readonly profile?: string | undefined;
}

export interface CloseBrowserPanelOptions extends BrowserPanelOptions {
  /** Let go for this tab alone; without it the panel closes for every tab that holds it. */
  readonly tabId?: string | undefined;
}

/**
 * A PC's browser panels (packages/protocol/browser-panel.ts): pages that PC serves on its own localhost, each shown
 * as a panel of the tab it was opened from. The panel is drawn by the app's own window, in that browser's profile;
 * these calls open, read and close what the server keeps, and start no browser. A refusal rejects with an OvisError
 * under the protocol's own code (`BrowserRefusal`), as `browser_wrong_pc` for an address of another computer.
 */
export interface BrowserApi {
  list(options?: BrowserPanelOptions): Promise<BrowserPanel[]>;
  /** Opens `url`, an address of the pane's own PC such as `http://localhost:5173/`, as a panel of that pane's tab. */
  open(paneId: string, url: string, options?: OpenBrowserPanelOptions): Promise<BrowserPanel>;
  get(panelId: string, options?: BrowserPanelOptions): Promise<BrowserPanel>;
  /** The address a window on the server's own PC frames; for a page of an SSH PC, a port the server forwards to it. */
  display(panelId: string, options?: BrowserPanelOptions): Promise<BrowserPanelDisplay>;
  /** Null once no tab holds the panel: it is gone, and so is the port the server forwarded for it. */
  close(panelId: string, options?: CloseBrowserPanelOptions): Promise<BrowserPanel | null>;
}

const SIGNAL_KEYS = ["signal"] as const;
const OPEN_KEYS = ["profile", "signal"] as const;
const CLOSE_KEYS = ["tabId", "signal"] as const;

function requireText(value: string, field: string, context: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new OvisError({ kind: "usage", code: "invalid_arguments", message: `${context} requires a non-empty ${field}.` });
  }
  return value;
}

function checked<T extends object>(options: T | undefined, keys: readonly string[], context: string): T | undefined {
  if (options !== undefined) assertKnownKeys(options as unknown as Record<string, unknown>, keys, context);
  return options;
}

export function createBrowserApi(transport: OvisTransport, machineId = "local"): BrowserApi {
  const pc = assertValidMachineId(machineId);
  const requests = browserRequests((url, init) => requestJson(transport, url, init));
  return {
    async list(options) {
      return requests.list(pc, checked(options, SIGNAL_KEYS, "browser.list")?.signal);
    },
    async open(paneId, url, options) {
      requireText(paneId, "paneId", "browser.open");
      requireText(url, "url", "browser.open");
      const { profile, signal } = checked(options, OPEN_KEYS, "browser.open") ?? {};
      return requests.open({ machine_id: pc, pane_id: paneId, url, ...(profile !== undefined ? { profile } : {}) }, signal);
    },
    async get(panelId, options) {
      requireText(panelId, "panelId", "browser.get");
      return requests.get(panelId, checked(options, SIGNAL_KEYS, "browser.get")?.signal);
    },
    async display(panelId, options) {
      requireText(panelId, "panelId", "browser.display");
      return requests.display(panelId, checked(options, SIGNAL_KEYS, "browser.display")?.signal);
    },
    async close(panelId, options) {
      requireText(panelId, "panelId", "browser.close");
      const { tabId, signal } = checked(options, CLOSE_KEYS, "browser.close") ?? {};
      return requests.close(panelId, tabId, signal);
    },
  };
}
