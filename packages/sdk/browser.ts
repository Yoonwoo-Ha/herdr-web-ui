import { BROWSER_REFUSALS, browserPanelUrl, isLocalhostPage, type BrowserPanel, type BrowserPanelDisplay, type BrowserRefusal } from "../protocol/browser-panel.ts";
import { machinePath } from "../protocol/machines.ts";
import { agentAction, KEY_HEADER, keysOf, NO_REASON, handOverReason, isOwnBrowser, optionChoice, type OptionChoice, type OwnBrowserId, type ActionResult, type AgentAction, type Awaited, type BrowserControl, type Collected, type ControlHolder, type ControlState, type OpenTab, type PageRead } from "../protocol/browser-control.ts";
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
  /** An empty profile for a new page alone, gone with it, instead of the agent profile and its sign-ins. */
  readonly fresh?: boolean | undefined;
  /**
   * In the person's own browser, with what they are signed in to there, instead of in Ovis's: `true` for the one that they have connected,
   * or `"chrome"` or `"aside"` for the one that they named. They connect that in Ovis's settings, and
   * are asked once for each conversation whether its agent may work there: this waits for their answer for about 25 seconds and then
   * fails with `browser_own_asked`; call it again to go on waiting. Where Ovis cannot tell the agent's conversations apart they are asked once
   * for each turn, and any call of the driver may wait and fail so. Such a page has no DevTools Protocol (`driver.cdp` is null).
   */
  readonly own?: boolean | OwnBrowserId | undefined;
  /** With `own`: a copy of that tab of theirs, by its `id` from `tabs`, with what they have typed in it and their sign-in. Their own tab stays as it is. */
  readonly tab?: string | undefined;
}

export interface ControlStateOptions extends BrowserPanelOptions {
  /** The `seq` of an earlier answer: this one comes once something has changed since, or after about 25 seconds. While the person holds the page, only that they no longer do is a change. */
  readonly after?: number | undefined;
}

/**
 * Where a tool that speaks the Chrome DevTools Protocol connects to the controlled page, on this PC's loopback:
 * `chromium.connectOverCDP(cdp.url, { headers: cdp.headers })` in Playwright. The connection sees one browser holding
 * this one page and the windows that it opens; its cookie reads are refused (a script it runs in the page sees what
 * `document.cookie` shows), it sends no file, opens no page of its own and does not size this one: it is 1280x800, or as
 * large as the window that shows it to the person. A page that a window stands in front of gets no input. While the person
 * has the page, as they press or type there, every command fails with `browser_control_paused`, a read too, and no event comes. It closes once the page
 * is the agent's again, to be connected anew, and when the control ends.
 */
export interface BrowserCdp {
  readonly url: string;
  /** the key in its header: keep it to this task, as the key itself */
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * An agent's control of one panel's page (packages/protocol/browser-control.ts): the page is a tab of the agent's
 * browser on this PC, on the agent profile (or a fresh one), and every call names the key the control started with.
 * While a window that the page opened is open, every call is of the newest one, and says `window`. While a dialog of the page
 * is open it stands still: the call that it opened on answers with it, and any other than `answerDialog`, `closeWindow`,
 * `handOver`, `state` and `end` is refused with `browser_dialog_open`. Where a field of the page asks for a file, the call that
 * it asked on answers with `file`: `giveFiles` gives it one, or the person does once they have the page.
 * The person has the page by using it, at any time, and nobody is asked. `read`, `screenshot`, `wait` and `collect` then wait
 * until they have left it alone, for up to 25 seconds. Any other call but `state` is refused with `browser_control_paused`, one that
 * was under way too. Once they have done more there than to scroll, such a call is refused one time with `browser_page_used`, unless you
 * have looked at the page since: read what they have done before you go on. A page that
 * was handed over (`handOver`) refuses all of them until the person is done. Once the control has ended (by `end`, with its pane or the panel, or as nobody used the
 * page for three hours) every call is refused with `browser_control_ended`, one that was under way too.
 */
type ElementTarget = string | { readonly ref: string; readonly snapshotId?: string | undefined };

export interface BrowserDriver {
  readonly panelId: string;
  /** Needed for every call; keep it to this task, never in a file or a log. */
  readonly key: string;
  /** The page's own DevTools Protocol, from the start's answer; null for a driver made from a key (`driver`), or a server that offers none. */
  readonly cdp: BrowserCdp | null;
  /** Opens another web page, any http(s) address; any other scheme is `browser_not_web`. */
  navigate(url: string, options?: BrowserPanelOptions): Promise<ActionResult>;
  /**
   * The page's text and its clickable or typable elements, those in its frames and shadow roots too, each with a short ref for `click`, `type`
   * and `select`, what it has by now, and the options of a `<select>`. `visible`: only what is in view.
   */
  read(options?: BrowserPanelOptions & { readonly selector?: string | undefined; readonly accessibility?: boolean | undefined; readonly visible?: boolean | undefined }): Promise<PageRead>;
  /** Waits until that is there and can be seen, or with `gone` until it is not, for `ms` at most: 10 seconds, or up to 25. It fails after that. */
  wait(sought: Awaited, options?: BrowserPanelOptions & { readonly gone?: boolean | undefined; readonly ms?: number | undefined }): Promise<ActionResult>;
  /** Gathers what a list of the page repeats, each item once, and scrolls on for more: 50 of them, or up to `limit`. */
  collect(what: Collected, options?: BrowserPanelOptions): Promise<Extract<ActionResult, { kind: "collected" }>>;
  /** Move the pointer over a control without pressing it. */
  hover(target: ElementTarget, options?: BrowserPanelOptions): Promise<ActionResult>;
  /** Clicks the element a selector or ref names, once it is there, can be seen and is free, for which it has some seconds, or the point `{ x, y }` of the page as the latest `screenshot` shows it. */
  click(target: string | { readonly x: number; readonly y: number } | { readonly ref: string; readonly snapshotId?: string | undefined }, options?: BrowserPanelOptions): Promise<ActionResult>;
  /** Types into the focused element, or into the one a selector or ref names after clicking it; `clear` has the text replace all that the field has, `submit` presses Enter after. */
  type(text: string, options?: BrowserPanelOptions & { readonly selector?: string | undefined; readonly ref?: string | undefined; readonly snapshotId?: string | undefined; readonly clear?: boolean | undefined; readonly submit?: boolean | undefined }): Promise<ActionResult>;
  /**
   * Chooses one option of the `<select>` that a selector or ref names, by its `value` (which a string is, too), its visible `label` or its `index`, as `read`
   * tells them, and the page hears `input` and `change`. Where several can be chosen it is the only one afterwards. Use it instead of
   * `click` and `press`: a click opens a menu that hears no key on a Mac.
   */
  select(target: ElementTarget, option: string | OptionChoice, options?: BrowserPanelOptions): Promise<ActionResult>;
  press(key: string, options?: BrowserPanelOptions): Promise<ActionResult>;
  scroll(dy: number, options?: BrowserPanelOptions & { readonly dx?: number | undefined }): Promise<ActionResult>;
  /** The page's view as a PNG, base64. */
  screenshot(options?: BrowserPanelOptions): Promise<{ mime: "image/png"; data: string; window?: true }>;
  /** Closes the window in front of the page, never the page. */
  closeWindow(options?: BrowserPanelOptions): Promise<ActionResult>;
  /** Answers the dialog that is open, by the ID in the `dialog` of an answer or of `state`: `accept` is its OK, or that the page may be left; `text` is for a prompt. */
  answerDialog(dialog: string, accept: boolean, options?: BrowserPanelOptions & { readonly text?: string | undefined }): Promise<ActionResult>;
  /** Gives the field that asks for a file, by the ID in the `file` of an answer or of `state`, these files of this PC, by their whole paths: several only where it takes `many`. None that Ovis keeps to itself, as keys and `.env`. */
  giveFiles(file: string, paths: readonly string[], options?: BrowserPanelOptions): Promise<ActionResult>;
  /** Who holds the page and what was last done; no image (`screenshot` takes one), and no address or title while the person holds it, nor while their yes for their own Chrome does not hold. */
  state(options?: ControlStateOptions): Promise<ControlState>;
  /**
   * Gives the page to the person, for what is theirs to do there: a sign-in, a code, a file, the last press where they keep that. `reason` tells them
   * what, on their devices' alerts too: a line of plain text, without an address. The page is theirs until they give it back, have
   * signed in where it asked for a password, or close it, which `state` with `after` waits for; or until the next call here but `state` after they
   * have said something to the agent in its pane.
   */
  handOver(reason: string, options?: BrowserPanelOptions): Promise<BrowserControl>;
  /** Gives the control up. The page stays open for the person, and this agent goes on in it with its next `control` in the same conversation, where Ovis can tell that; `close` closes it. */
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
   * Opens `url`, any http(s) address, as a panel standing in the own panel of the pane
   * `place` names, beside `paneId` by default. `split` and `tab` make that pane first, as `workspaces.split` and
   * `workspaces.createTab` do.
   */
  open(paneId: string, url: string, options?: OpenBrowserPanelOptions): Promise<BrowserPanelPlaced>;
  get(panelId: string, options?: BrowserPanelOptions): Promise<BrowserPanel>;
  /** The address a window frames. */
  display(panelId: string, options?: BrowserPanelOptions): Promise<BrowserPanelDisplay>;
  /** Null once no tab holds the panel: it is gone. Refused with `browser_control_paused` while the person holds its page. */
  close(panelId: string, options?: CloseBrowserPanelOptions): Promise<BrowserPanel | null>;
  /**
   * Starts the control of a panel's page for the agent in `paneId`, a pane of this PC. No one is asked: the person sees
   * the page and what is done to it in the panel, and takes it over by using it. It is a new page at the panel's address, but for
   * one that the person left to the agents or that this agent left in the same conversation (`end`). `lastPress`: who does the last press that pays,
   * sends an application, posts or deletes, as the person has set it for this PC; an Ovis that takes no hand-over yet names nobody.
   */
  control(panelId: string, paneId: string, options?: ControlOptions): Promise<{ control: BrowserControl; driver: BrowserDriver; lastPress?: ControlHolder }>;
  /**
   * The tabs that the person has open in their own browser themselves, those first that they looked at last. Only a browser that Ovis's own
   * extension connects says which (`browser_own_tabs`). They are asked first, as by `control` with `own`.
   */
  tabs(paneId: string, options?: BrowserPanelOptions & { readonly own?: true | OwnBrowserId | undefined }): Promise<OpenTab[]>;
  /** The driver of a control started earlier, from its key. */
  driver(panelId: string, key: string): BrowserDriver;
  /** Who holds the panel's page and what was last done, without the image. Of a page in the person's own Chrome it says who holds it, and the rest to its driver alone (`BrowserDriver.state`), while their yes holds. */
  controlState(panelId: string, options?: ControlStateOptions): Promise<ControlState>;
}

const SIGNAL_KEYS = ["signal"] as const;
const OPEN_KEYS = ["profile", "place", "signal"] as const;
const CONTROL_KEYS = ["fresh", "own", "tab", "signal"] as const, TABS_KEYS = ["own", "signal"] as const;
const STATE_KEYS = ["after", "signal"] as const;
const CLOSE_KEYS = ["tabId", "signal"] as const;
const READ_KEYS = ["selector", "accessibility", "visible", "signal"] as const;
const WAIT_KEYS = ["gone", "ms", "signal"] as const;
const TYPE_KEYS = ["selector", "ref", "snapshotId", "clear", "submit", "signal"] as const;
const SCROLL_KEYS = ["dx", "signal"] as const;
const ANSWER_KEYS = ["text", "signal"] as const;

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
  const requests = browserRequests((url, init, name) => requestJson(transport, url, init, name));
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
    return pc === "local" ? null : "browser_pc_unsupported";
  };
  const state = (panelId: string, options: ControlStateOptions | undefined, context: string, key?: string): Promise<ControlState> => {
    const { after, signal } = checked(options, STATE_KEYS, context) ?? {};
    return requests.controlState(panelId, after, signal, false, key);
  };
  const driver = (panelId: string, key: string, cdpUrl: string | null = null): BrowserDriver => {
    requireText(panelId, "panelId", "browser.driver");
    requireText(key, "key", "browser.driver");
    const act = (action: AgentAction, signal?: AbortSignal): Promise<ActionResult> => requests.act(panelId, key, action, signal);
    let latestSnapshotId: string | undefined;
    const element = (target: ElementTarget) => {
      if (typeof target === "string") return { selector: target };
      const snapshot = target.snapshotId ?? latestSnapshotId;
      return { ref: target.ref, ...snapshot !== undefined && { snapshot_id: snapshot } };
    };
    return {
      panelId, key, cdp: cdpUrl === null ? null : { url: cdpUrl, headers: { [KEY_HEADER]: key } },
      navigate: (url, options) => act({ kind: "navigate", url: requireText(url, "url", "browser.navigate") }, checked(options, SIGNAL_KEYS, "browser.navigate")?.signal),
      async read(options) {
        const { selector, accessibility, visible, signal } = checked(options, READ_KEYS, "browser.read") ?? {};
        if (accessibility && (selector !== undefined || visible)) throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "An accessibility tree covers the whole page. Omit selector and visible." });
        const result = await act({ kind: "read", ...selector !== undefined && { selector }, ...accessibility && { accessibility }, ...visible && { visible } }, signal);
        if (result.kind !== "read") throw new OvisError({ kind: "protocol", code: "unexpected_response", message: "browser.read got no page back." });
        latestSnapshotId = result.page.snapshot_id;
        return result.page;
      },
      async wait(sought, options) {
        const { gone, ms, signal } = checked(options, WAIT_KEYS, "browser.wait") ?? {}, action = agentAction({ kind: "wait", for: sought, ...gone !== undefined && { gone }, ...ms !== undefined && { ms } });
        if (action === null) throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "browser.wait takes exactly one of text, selector or url, and up to 25000 ms." });
        return act(action, signal);
      },
      async collect(what, options) {
        const { signal } = checked(options, SIGNAL_KEYS, "browser.collect") ?? {}, action = agentAction({ kind: "collect", ...what });
        if (action === null) throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "browser.collect takes items as a selector, fields as names with a selector, selector@attribute or @attribute each, a limit from 1 to 1000 and scrolls from 0 to 100." });
        const result = await act(action, signal);
        if (result.kind !== "collected") throw new OvisError({ kind: "protocol", code: "unexpected_response", message: "browser.collect got no items back." });
        return result;
      },
      hover: (target, options) => act({ kind: "hover", ...element(target) }, checked(options, SIGNAL_KEYS, "browser.hover")?.signal),
      click: (target, options) => {
        let action: AgentAction;
        if (typeof target === "string") action = { kind: "click", selector: target };
        else if ("ref" in target) {
          const snapshot = target.snapshotId ?? latestSnapshotId;
          action = snapshot === undefined ? { kind: "click", ref: target.ref } : { kind: "click", ref: target.ref, snapshot_id: snapshot };
        }
        else action = { kind: "click", x: target.x, y: target.y };
        return act(action, checked(options, SIGNAL_KEYS, "browser.click")?.signal);
      },
      type(text, options) {
        const { selector, ref, snapshotId: givenSnapshotId, clear, submit, signal } = checked(options, TYPE_KEYS, "browser.type") ?? {};
        if (selector !== undefined && ref !== undefined) throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "browser.type takes either selector or ref." });
        const how = { ...(clear === undefined ? {} : { clear }), ...(submit === undefined ? {} : { submit }) };
        const action: AgentAction = ref === undefined
          ? { kind: "type", text, ...(selector === undefined ? {} : { selector }), ...how }
          : (() => {
            const snapshot = givenSnapshotId ?? latestSnapshotId;
            return snapshot === undefined
              ? { kind: "type" as const, text, ref, ...how }
              : { kind: "type" as const, text, ref, snapshot_id: snapshot, ...how };
          })();
        return act(action, signal);
      },
      select(target, given, options) {
        const { signal } = checked(options, SIGNAL_KEYS, "browser.select") ?? {}, option = optionChoice(typeof given === "string" ? { value: given } : given);
        if (option === null) throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "browser.select takes exactly one of value, label or index, from 0 on." });
        return act({ kind: "select", ...element(target), ...option }, signal);
      },
      async press(pressed, options) {
        const { signal } = checked(options, SIGNAL_KEYS, "browser.press") ?? {};
        if (!keysOf(pressed)) throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "browser.press takes a key such as Enter or a, or one with others held, such as Shift+Tab or ControlOrMeta+a." });
        return act({ kind: "press", key: pressed }, signal);
      },
      scroll(dy, options) {
        const { dx, signal } = checked(options, SCROLL_KEYS, "browser.scroll") ?? {};
        return act({ kind: "scroll", dy, ...(dx === undefined ? {} : { dx }) }, signal);
      },
      async screenshot(options) {
        const result = await act({ kind: "screenshot" }, checked(options, SIGNAL_KEYS, "browser.screenshot")?.signal);
        if (result.kind !== "screenshot") throw new OvisError({ kind: "protocol", code: "unexpected_response", message: "browser.screenshot got no image back." });
        return { mime: result.mime, data: result.data, ...(result.window && { window: true }) };
      },
      closeWindow: (options) => act({ kind: "close-window" }, checked(options, SIGNAL_KEYS, "browser.closeWindow")?.signal),
      answerDialog(dialog, accept, options) {
        const { text, signal } = checked(options, ANSWER_KEYS, "browser.answerDialog") ?? {};
        return act({ kind: "answer-dialog", dialog: requireText(dialog, "dialog", "browser.answerDialog"), accept, ...(text === undefined ? {} : { text }) }, signal);
      },
      giveFiles(file, paths, options) {
        const { signal } = checked(options, SIGNAL_KEYS, "browser.giveFiles") ?? {};
        if (!Array.isArray(paths) || paths.length === 0) throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "browser.giveFiles requires at least one path." });
        return act({ kind: "give-files", file: requireText(file, "file", "browser.giveFiles"), paths: paths.map((path: string) => requireText(path, "path", "browser.giveFiles")) }, signal);
      },
      state: (options) => state(panelId, options, "browser.state", key),
      async handOver(given, options) {
        const { signal } = checked(options, SIGNAL_KEYS, "browser.handOver") ?? {}, reason = handOverReason(given);
        if (reason === null) throw new OvisError({ kind: "usage", code: "invalid_arguments", message: NO_REASON });
        return requests.handOver(panelId, key, reason, signal);
      },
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
        panel = await requests.open({ machine_id: pc, pane_id: beside, url, placement: "pane", ...(profile !== undefined ? { profile } : {}) }, signal, paneId);
      } catch (error) {
        // the split or tab made for a page the server refused is no one's: it goes, and the refusal is told
        if (made) await sendJson(transport, "POST", machinePath(pc, "pane/close"), { pane_id: beside }, undefined, "terminals.close").catch(() => undefined);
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
      const { fresh, own, tab, signal } = checked(options, CONTROL_KEYS, "browser.control") ?? {};
      if ([fresh, own].some((given) => given !== undefined && typeof given !== "boolean" && !(given === own && isOwnBrowser(given))) || (fresh && own)) throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "browser.control takes either fresh as true, or own as true, chrome or aside." });
      if (tab !== undefined && (typeof tab !== "string" || tab === "" || !own)) throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "browser.control takes the id of a tab from browser.tabs, with own." });
      const { control, key, cdp, last_press: lastPress } = await requests.startControl(panelId, paneId, signal, { fresh: fresh === true, own: own ?? false, tab });
      return { control, driver: driver(panelId, key, cdp?.url ?? null), ...(lastPress === undefined ? {} : { lastPress }) };
    },
    async tabs(paneId, options) {
      requireText(paneId, "paneId", "browser.tabs");
      const { own, signal } = checked(options, TABS_KEYS, "browser.tabs") ?? {};
      if (own !== undefined && own !== true && !isOwnBrowser(own)) throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "browser.tabs takes own as true, chrome or aside." });
      return requests.tabs(paneId, own, signal);
    },
    driver: (panelId, key) => driver(panelId, key),
    async controlState(panelId, options) {
      requireText(panelId, "panelId", "browser.controlState");
      return state(panelId, options, "browser.controlState");
    },
  };
}
