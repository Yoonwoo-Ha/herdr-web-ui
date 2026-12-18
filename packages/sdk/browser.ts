import { BROWSER_REFUSALS, browserPanelUrl, isLocalhostPage, type BrowserPanel, type BrowserPanelDisplay, type BrowserRefusal } from "../protocol/browser-panel.ts";
import { machinePath } from "../protocol/machines.ts";
import { KEY_HEADER, type ActionResult, type AgentAction, type BrowserControl, type ControlState, type PageRead } from "../protocol/browser-control.ts";
import { browserRequests } from "./browser-requests.ts";
import { OvisError, assertKnownKeys } from "./errors.ts";
import { type OvisTransport, assertValidMachineId, readSnapshot, requestJson, sendJson } from "./transport.ts";
import { createWorkspacesApi } from "./workspaces.ts";

export interface BrowserPanelOptions {
  readonly signal?: AbortSignal | undefined;
}

/**
 * Where `open` puts the page, from the pane it is opened for: `beside` that pane (the default); `split`, beside a new
 * pane split off it to the right; `tab`, beside the pane of a new tab in its workspace; `{ paneId }`, beside another
 * pane of the same PC; `{ tabId }`, beside the focused pane of a tab of the same PC.
 */
export type BrowserPlace = "beside" | "split" | "tab" | { readonly paneId: string } | { readonly tabId: string };

export interface OpenBrowserPanelOptions extends BrowserPanelOptions {
  /** The page's own profile, as the panel says it (`viewer` for a localhost page, `agent` for a site); another is refused. */
  readonly profile?: string | undefined;
  readonly place?: BrowserPlace | undefined;
}

/** The panel opened, and the tab and the pane it stands beside, in that pane's own panel. */
export interface BrowserPanelPlaced {
  readonly panel: BrowserPanel;
  readonly tabId: string;
  readonly paneId: string;
}

export interface ControlOptions extends BrowserPanelOptions {
  /** An empty profile for this control alone, gone with it, instead of the agent profile and its sign-ins. */
  readonly fresh?: boolean | undefined;
}

/**
 * Where a tool that speaks the Chrome DevTools Protocol connects to the controlled page, on this PC's loopback:
 * `chromium.connectOverCDP(cdp.url, { headers: cdp.headers })` in Playwright. The connection sees one browser holding
 * this one page; its cookie reads are refused (a script it runs in the page sees what `document.cookie` shows), it
 * sends no file, opens no other page and keeps the page's 1280x800 view, and while the person uses the page a command
 * that acts on it fails with `browser_control_paused`. It closes when the control ends.
 */
export interface BrowserCdp {
  readonly url: string;
  /** the key in its header: keep it to this task, as the key itself */
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * An agent's control of one panel's page (packages/protocol/browser-control.ts): the page is a tab of the agent's
 * browser on this PC, on the agent profile (or a fresh one), and every call names the key the control started with.
 * While the person uses the page in the panel, a call that would change it is refused with `browser_control_paused`;
 * `read` and `screenshot` still answer. Once the control has ended (its pane or the panel is gone) every call is
 * refused with `browser_control_ended`.
 */
export interface BrowserDriver {
  readonly panelId: string;
  /** Needed for every call; keep it to this task, never in a file or a log. */
  readonly key: string;
  /** The page's own DevTools Protocol, from the start's answer; null for a driver made from a key (`driver`), or a server that offers none. */
  readonly cdp: BrowserCdp | null;
  /** Opens another web page, any http(s) address; any other scheme is `browser_not_web`. */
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
 * A PC's browser panels (packages/protocol/browser-panel.ts): web pages shown as panels of its tabs. A page that PC
 * serves on its own localhost is drawn by the app's own window, in that browser's profile; any other site is drawn by
 * the agent's browser on this PC while an agent drives it. `list`, `open`, `get`, `display` and `close` open, read and
 * close what the server keeps and start no browser. `control` is the one that does: a tab of the agent's browser on
 * this PC for an agent here to drive (BrowserDriver). A refusal rejects with an OvisError under the protocol's own
 * code (`BrowserRefusal`), as `browser_not_web` for an address that is no web page.
 */
export interface BrowserApi {
  list(options?: BrowserPanelOptions): Promise<BrowserPanel[]>;
  /**
   * Opens `url`, any http(s) address (a site opens on this PC alone), as a panel standing in the own panel of the pane
   * `place` names, beside `paneId` by default. `split` and `tab` make that pane first, as `workspaces.split` and
   * `workspaces.createTab` do.
   */
  open(paneId: string, url: string, options?: OpenBrowserPanelOptions): Promise<BrowserPanelPlaced>;
  get(panelId: string, options?: BrowserPanelOptions): Promise<BrowserPanel>;
  /** The address a window on the server's own PC frames; for a page of an SSH PC, a port the server forwards to it. */
  display(panelId: string, options?: BrowserPanelOptions): Promise<BrowserPanelDisplay>;
  /** Null once no tab holds the panel: it is gone, and so is the port the server forwarded for it. */
  close(panelId: string, options?: CloseBrowserPanelOptions): Promise<BrowserPanel | null>;
  /**
   * Starts the control of a panel's page for the agent in `paneId`, a pane of this PC. No one is asked: the person sees
   * the page and what is done to it in the panel, and takes it over by using it.
   */
  control(panelId: string, paneId: string, options?: ControlOptions): Promise<{ control: BrowserControl; driver: BrowserDriver }>;
  /** The driver of a control started earlier, from its key. */
  driver(panelId: string, key: string): BrowserDriver;
  /** Who holds the panel's page and what was last done, without the image. */
  controlState(panelId: string, options?: BrowserPanelOptions): Promise<ControlState>;
}

const SIGNAL_KEYS = ["signal"] as const;
const OPEN_KEYS = ["profile", "place", "signal"] as const;
const CONTROL_KEYS = ["fresh", "signal"] as const;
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

function placeOf(place: unknown): BrowserPlace {
  if (place === "beside" || place === "split" || place === "tab") return place;
  if (typeof place === "object" && place !== null && !Array.isArray(place)) {
    const keys = Object.keys(place);
    const [key] = keys;
    const value = (place as Record<string, unknown>)[key ?? ""];
    if (keys.length === 1 && (key === "paneId" || key === "tabId") && typeof value === "string" && value.trim() !== "") return { [key]: value } as BrowserPlace;
  }
  throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "browser.open takes place as beside, split, tab, { paneId } or { tabId }." });
}

export function createBrowserApi(transport: OvisTransport, machineId = "local"): BrowserApi {
  const pc = assertValidMachineId(machineId);
  const requests = browserRequests((url, init) => requestJson(transport, url, init));
  const workspaces = createWorkspacesApi(transport, pc);
  /** The pane the page is to stand beside; `made` for one made for it (`split`, `tab`), which goes again if the page is refused. */
  const paneFor = async (paneId: string, place: BrowserPlace, signal?: AbortSignal): Promise<{ pane: string; made: boolean }> => {
    if (place === "beside") return { pane: paneId, made: false };
    if (place === "split") return { pane: (await workspaces.split(paneId, "right", { signal })).pane.pane_id, made: true };
    if (typeof place === "object" && "paneId" in place) return { pane: place.paneId, made: false };
    const { panes } = await readSnapshot(transport, pc, { signal });
    if (place === "tab") {
      const own = panes.find((pane) => pane.pane_id === paneId);
      if (own === undefined) throw new OvisError({ kind: "not_found", code: "pane_not_found", message: "This pane is closed." });
      return { pane: (await workspaces.createTab(own.workspace_id, { signal })).pane_id, made: true };
    }
    const inTab = panes.filter((pane) => pane.tab_id === place.tabId);
    const front = inTab.find((pane) => pane.focused) ?? inTab[0];
    if (front === undefined) throw new OvisError({ kind: "not_found", code: "tab_not_found", message: "No tab of this PC has that ID." });
    return { pane: front.pane_id, made: false };
  };
  /** What the server would refuse of the page whatever pane it stands beside, said before a pane is made for it. */
  const refusal = (url: string, profile: string | undefined): BrowserRefusal | null => {
    const address = browserPanelUrl(url);
    if (address === null) return "browser_not_web";
    const local = isLocalhostPage(address);
    if (profile !== undefined && profile !== (local ? "viewer" : "agent")) return "browser_profile_not_shared";
    return !local && pc !== "local" ? "browser_wrong_pc" : null;
  };
  const driver = (panelId: string, key: string, cdpUrl: string | null = null): BrowserDriver => {
    requireText(panelId, "panelId", "browser.driver");
    requireText(key, "key", "browser.driver");
    const act = (action: AgentAction, signal?: AbortSignal): Promise<ActionResult> => requests.act(panelId, key, action, signal);
    return {
      panelId, key, cdp: cdpUrl === null ? null : { url: cdpUrl, headers: { [KEY_HEADER]: key } },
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
      const { profile, place, signal } = checked(options, OPEN_KEYS, "browser.open") ?? {};
      const where = place === undefined ? "beside" : placeOf(place);
      const refused = refusal(url, profile);
      if (refused !== null) throw new OvisError({ kind: BROWSER_REFUSALS[refused].status === 403 ? "forbidden" : "usage", code: refused, message: BROWSER_REFUSALS[refused].message });
      const { pane: beside, made } = await paneFor(paneId, where, signal);
      let panel: BrowserPanel;
      try {
        panel = await requests.open({ machine_id: pc, pane_id: beside, url, placement: "pane", ...(profile !== undefined ? { profile } : {}) }, signal);
      } catch (error) {
        // the split or tab made for a page the server refused is no one's: it goes, and the refusal is told
        if (made) await sendJson(transport, "POST", machinePath(pc, "pane/close"), { pane_id: beside }).catch(() => undefined);
        throw error;
      }
      const owner = panel.owners.find((held) => held.pane_id === beside);
      if (owner === undefined) throw new OvisError({ kind: "protocol", code: "unexpected_response", message: "browser.open got no tab back for the pane." });
      return { panel, tabId: owner.tab_id, paneId: owner.pane_id };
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
      const { fresh, signal } = checked(options, CONTROL_KEYS, "browser.control") ?? {};
      if (fresh !== undefined && typeof fresh !== "boolean") throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "browser.control takes fresh as true or false." });
      const { control, key, cdp } = await requests.startControl(panelId, paneId, signal, fresh === true);
      return { control, driver: driver(panelId, key, cdp?.url ?? null) };
    },
    driver: (panelId, key) => driver(panelId, key),
    async controlState(panelId, options) {
      requireText(panelId, "panelId", "browser.controlState");
      return requests.controlState(panelId, undefined, checked(options, SIGNAL_KEYS, "browser.controlState")?.signal, false);
    },
  };
}
