import type { BrowserPanel, BrowserPanelDisplay } from "../protocol/browser-panel.ts";
import type { ActionResult, AgentAction, BrowserControl, ControlState, PageRead } from "../protocol/browser-control.ts";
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

/**
 * An agent's control of one panel's page (packages/protocol/browser-control.ts): the page is a headless browser on the
 * panel's PC with an empty profile, and every call names the key the control started with. While the person uses the
 * page in the panel, a call that would change it is refused with `browser_control_paused`; `read` and `screenshot`
 * still answer. Once the control has ended (its pane, its tab's hold or the panel is gone) every call is refused with
 * `browser_control_ended`.
 */
export interface BrowserDriver {
  readonly panelId: string;
  /** Needed for every call; keep it to this task, never in a file or a log. */
  readonly key: string;
  /** Opens another address of this PC's own (`localhost`, `127.0.0.1` and a port); any other is `browser_wrong_pc`. */
  navigate(url: string, options?: BrowserPanelOptions): Promise<ActionResult>;
  /** The page's text and its clickable or typable elements, each with a selector for `click` and `type`. */
  read(options?: BrowserPanelOptions & { readonly selector?: string | undefined }): Promise<PageRead>;
  /** Clicks the element a selector names, or the point `{ x, y }` of the page (CSS pixels of its 1280x800 view). */
  click(target: string | { readonly x: number; readonly y: number }, options?: BrowserPanelOptions): Promise<ActionResult>;
  /** Types into the focused element, or into the one `selector` names after clicking it; `submit` presses Enter after. */
  type(text: string, options?: BrowserPanelOptions & { readonly selector?: string | undefined; readonly submit?: boolean | undefined }): Promise<ActionResult>;
  press(key: string, options?: BrowserPanelOptions): Promise<ActionResult>;
  scroll(dy: number, options?: BrowserPanelOptions & { readonly dx?: number | undefined }): Promise<ActionResult>;
  /** The page's view as a PNG, base64. */
  screenshot(options?: BrowserPanelOptions): Promise<{ mime: "image/png"; data: string }>;
  /** Who holds the page and what was last done; no image (`screenshot` takes one). */
  state(options?: BrowserPanelOptions): Promise<ControlState>;
  end(options?: BrowserPanelOptions): Promise<void>;
}

export interface CloseBrowserPanelOptions extends BrowserPanelOptions {
  /** Let go for this tab alone; without it the panel closes for every tab that holds it. */
  readonly tabId?: string | undefined;
}

/**
 * A PC's browser panels (packages/protocol/browser-panel.ts): pages that PC serves on its own localhost, each shown
 * as a panel of the tab it was opened from. The panel is drawn by the app's own window, in that browser's profile;
 * `list`, `open`, `get`, `display` and `close` open, read and close what the server keeps and start no browser.
 * `control` is the one that does: a headless browser on the panel's PC for an agent there to drive (BrowserDriver).
 * A refusal rejects with an OvisError under the protocol's own code (`BrowserRefusal`), as `browser_wrong_pc` for an
 * address of another computer.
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
  /**
   * Starts the control of a panel's page for the agent in `paneId`, a pane of a tab that holds the panel. No one is
   * asked: the person sees the page and what is done to it in the panel, and takes it over by using it.
   */
  control(panelId: string, paneId: string, options?: BrowserPanelOptions): Promise<{ control: BrowserControl; driver: BrowserDriver }>;
  /** The driver of a control started earlier, from its key. */
  driver(panelId: string, key: string): BrowserDriver;
  /** Who holds the panel's page and what was last done, without the image. */
  controlState(panelId: string, options?: BrowserPanelOptions): Promise<ControlState>;
}

const SIGNAL_KEYS = ["signal"] as const;
const OPEN_KEYS = ["profile", "signal"] as const;
const CLOSE_KEYS = ["tabId", "signal"] as const;
const READ_KEYS = ["selector", "signal"] as const;
const TYPE_KEYS = ["selector", "submit", "signal"] as const;
const SCROLL_KEYS = ["dx", "signal"] as const;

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
  const driver = (panelId: string, key: string): BrowserDriver => {
    requireText(panelId, "panelId", "browser.driver");
    requireText(key, "key", "browser.driver");
    const act = (action: AgentAction, signal?: AbortSignal): Promise<ActionResult> => requests.act(panelId, key, action, signal);
    return {
      panelId, key,
      navigate: (url, options) => act({ kind: "navigate", url: requireText(url, "url", "browser.navigate") }, checked(options, SIGNAL_KEYS, "browser.navigate")?.signal),
      async read(options) {
        const { selector, signal } = checked(options, READ_KEYS, "browser.read") ?? {};
        const result = await act(selector === undefined ? { kind: "read" } : { kind: "read", selector }, signal);
        if (result.kind !== "read") throw new OvisError({ kind: "protocol", code: "unexpected_response", message: "browser.read got no page back." });
        return result.page;
      },
      click: (target, options) => act(typeof target === "string" ? { kind: "click", selector: target } : { kind: "click", x: target.x, y: target.y }, checked(options, SIGNAL_KEYS, "browser.click")?.signal),
      type(text, options) {
        const { selector, submit, signal } = checked(options, TYPE_KEYS, "browser.type") ?? {};
        return act({ kind: "type", text, ...(selector === undefined ? {} : { selector }), ...(submit === undefined ? {} : { submit }) }, signal);
      },
      press: (pressed, options) => act({ kind: "press", key: pressed }, checked(options, SIGNAL_KEYS, "browser.press")?.signal),
      scroll(dy, options) {
        const { dx, signal } = checked(options, SCROLL_KEYS, "browser.scroll") ?? {};
        return act({ kind: "scroll", dy, ...(dx === undefined ? {} : { dx }) }, signal);
      },
      async screenshot(options) {
        const result = await act({ kind: "screenshot" }, checked(options, SIGNAL_KEYS, "browser.screenshot")?.signal);
        if (result.kind !== "screenshot") throw new OvisError({ kind: "protocol", code: "unexpected_response", message: "browser.screenshot got no image back." });
        return { mime: result.mime, data: result.data };
      },
      state: (options) => requests.controlState(panelId, undefined, checked(options, SIGNAL_KEYS, "browser.state")?.signal, false),
      end: (options) => requests.endControl(panelId, key, checked(options, SIGNAL_KEYS, "browser.end")?.signal),
    };
  };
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
    async control(panelId, paneId, options) {
      requireText(panelId, "panelId", "browser.control");
      requireText(paneId, "paneId", "browser.control");
      const { control, key } = await requests.startControl(panelId, paneId, checked(options, SIGNAL_KEYS, "browser.control")?.signal);
      return { control, driver: driver(panelId, key) };
    },
    driver,
    async controlState(panelId, options) {
      requireText(panelId, "panelId", "browser.controlState");
      return requests.controlState(panelId, undefined, checked(options, SIGNAL_KEYS, "browser.controlState")?.signal, false);
    },
  };
}
