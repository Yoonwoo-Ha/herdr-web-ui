import {
  BROWSER_PANELS_PATH, FOR_PANE_HEADER,
  type BrowserPanel, type BrowserPanelClosed, type BrowserPanelDisplay, type BrowserPanelList, type BrowserPanelOpened, type OpenBrowserPanelRequest,
} from "../protocol/browser-panel.ts";
import {
  ACT_SEGMENT, CONTROL_SEGMENT, HAND_BACK_SEGMENT, HAND_OVER_SEGMENT, INPUT_SEGMENT, KEY_HEADER, TABS_SEGMENT,
  type ActionResult, type AgentAction, type BrowserControl, type ControlInputRequest, type ControlStarted, type ControlState, type OpenTab, type OpenTabs, type OpenTabsRequest, type PersonInput, type StartControlRequest,
} from "../protocol/browser-control.ts";
import type { SdkCallName } from "./calls.ts";

/** `name`: the write this is, as the SDK calls it (calls.ts). */
type Ask = <T>(url: string, init: RequestInit, name?: SdkCallName) => Promise<T>;

const NAMES: Readonly<Record<AgentAction["kind"], SdkCallName>> = {
  navigate: "browser.navigate", read: "browser.read", wait: "browser.wait", collect: "browser.collect", click: "browser.click", hover: "browser.hover", select: "browser.select", type: "browser.type", press: "browser.press", scroll: "browser.scroll", screenshot: "browser.screenshot",
  "close-window": "browser.close_window", "give-files": "browser.give_files", "answer-dialog": "browser.answer_dialog",
};
const FROM_APP = { "x-herdr-machine": "1" };
const read = (signal?: AbortSignal): RequestInit => ({ method: "GET", cache: "no-store", ...(signal && { signal }) });
const post = (body: unknown, headers: Record<string, string>, signal?: AbortSignal): RequestInit => ({
  method: "POST", headers: { ...FROM_APP, ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(signal && { signal }),
});

/**
 * The browser panel routes (packages/protocol/browser-panel.ts) as wire values. They are asked of the server the
 * caller talks to, which keeps the panels of all its PCs: a PC is named in the request, never in the path. `base` is
 * another Ovis's routes reached through it, a paired PC's own (`/api/machines/<id>/browser-panels`): that PC answers
 * in its own words, its own pages as `local`.
 */
export function browserRequests(ask: Ask, base: string = BROWSER_PANELS_PATH) {
  const one = (id: string, rest = ""): string => `${base}/${encodeURIComponent(id)}${rest}`;
  return {
    async list(machineId?: string, signal?: AbortSignal): Promise<BrowserPanel[]> {
      const url = machineId === undefined ? base : `${base}?machine_id=${encodeURIComponent(machineId)}`;
      return (await ask<BrowserPanelList>(url, read(signal))).panels;
    },
    /** `forPane`: the pane of the agent that asks. */
    async open(request: OpenBrowserPanelRequest, signal?: AbortSignal, forPane?: string): Promise<BrowserPanel> {
      const init = { method: "POST", headers: { ...FROM_APP, "content-type": "application/json", ...(forPane !== undefined && /^[!-~]+$/.test(forPane) && { [FOR_PANE_HEADER]: forPane }) }, body: JSON.stringify(request), ...(signal && { signal }) };
      return (await ask<BrowserPanelOpened>(base, init, "browser.open")).panel;
    },
    async get(id: string, signal?: AbortSignal): Promise<BrowserPanel> {
      return (await ask<BrowserPanelOpened>(one(id), read(signal))).panel;
    },
    display(id: string, signal?: AbortSignal): Promise<BrowserPanelDisplay> {
      return ask<BrowserPanelDisplay>(one(id, "/display"), { method: "POST", headers: FROM_APP, ...(signal && { signal }) }, "browser.display");
    },
    async close(id: string, tabId?: string, signal?: AbortSignal): Promise<BrowserPanel | null> {
      const query = tabId === undefined ? "" : `?tab_id=${encodeURIComponent(tabId)}`;
      return (await ask<BrowserPanelClosed>(one(id, query), { method: "DELETE", headers: FROM_APP, ...(signal && { signal }) }, "browser.close")).panel;
    },
    /**
     * The panel's control and, with `frame`, its newest frame; with `after`, once they differ from the state numbered
     * `after` (or ~25 s). Without `frame` the image (about 100 KB) is left out. `key`: of the agent that has the control.
     */
    controlState(id: string, after?: number, signal?: AbortSignal, frame = true, key?: string): Promise<ControlState> {
      const query = [...(after === undefined ? [] : [`after=${after}`]), ...(frame ? [] : ["frame=0"])].join("&");
      return ask<ControlState>(one(id, `/${CONTROL_SEGMENT}${query === "" ? "" : `?${query}`}`), { ...read(signal), ...(key !== undefined && { headers: { [KEY_HEADER]: key } }) });
    },
    startControl(id: string, paneId: string, signal?: AbortSignal, { fresh = false, own = false, tab }: Pick<StartControlRequest, "fresh" | "own" | "tab"> = {}): Promise<ControlStarted> {
      return ask<ControlStarted>(one(id, `/${CONTROL_SEGMENT}`), post({ pane_id: paneId, ...(fresh ? { fresh } : {}), ...(own ? { own } : {}), ...(tab !== undefined && { tab }) } satisfies StartControlRequest, {}, signal), "browser.control");
    },
    async tabs(paneId: string, own?: OpenTabsRequest["own"], signal?: AbortSignal): Promise<OpenTab[]> {
      return (await ask<OpenTabs>(`${base}/${TABS_SEGMENT}`, post({ pane_id: paneId, ...(own !== undefined && { own }) } satisfies OpenTabsRequest, {}, signal), "browser.tabs")).tabs;
    },
    async act(id: string, key: string, action: AgentAction, signal?: AbortSignal): Promise<ActionResult> {
      return (await ask<{ result: ActionResult }>(one(id, `/${CONTROL_SEGMENT}/${ACT_SEGMENT}`), post({ action }, { [KEY_HEADER]: key }, signal), NAMES[action.kind])).result;
    },
    async handOver(id: string, key: string, reason: string, signal?: AbortSignal): Promise<BrowserControl> {
      return (await ask<{ control: BrowserControl }>(one(id, `/${CONTROL_SEGMENT}/${HAND_OVER_SEGMENT}`), post({ reason }, { [KEY_HEADER]: key }, signal), "browser.hand_over")).control;
    },
    async endControl(id: string, key: string, signal?: AbortSignal): Promise<void> {
      await ask<unknown>(one(id, `/${CONTROL_SEGMENT}`), { method: "DELETE", headers: { ...FROM_APP, [KEY_HEADER]: key }, ...(signal && { signal }) }, "browser.end");
    },
    /** `meant`: the page or the window that it is for (`ControlInputRequest`). */
    async input(id: string, input: PersonInput, meant?: string, signal?: AbortSignal): Promise<BrowserControl> {
      const request: ControlInputRequest = { input, ...(meant !== undefined && { target_id: meant }) };
      return (await ask<{ control: BrowserControl }>(one(id, `/${CONTROL_SEGMENT}/${INPUT_SEGMENT}`), post(request, {}, signal))).control;
    },
    async handBack(id: string, signal?: AbortSignal): Promise<BrowserControl> {
      return (await ask<{ control: BrowserControl }>(one(id, `/${CONTROL_SEGMENT}/${HAND_BACK_SEGMENT}`), post(undefined, {}, signal))).control;
    },
  };
}
