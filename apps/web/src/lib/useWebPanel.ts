import { useCallback, useEffect, useRef, useState } from "react";

import { WEB_PANEL_KEY as HISTORY_KEY, WEB_PANEL_BELOW_KEY as BELOW_KEY, SHEET_HISTORY_KEY, sheetStep, webPagesBelow, withoutWebPanel } from "./historyKeys.ts";
import { backUnderCurrentEntry } from "./historyNavigation.ts";
import { outsideSettings, settingsEntry } from "./settingsHistory.ts";
import { panelUrl, pcPageOf, siteOf, wantsPanel, webPage as pageFor, type WebLinkTarget } from "./webPanel.ts";

function webPanelFromState(state: unknown): string | null {
  if (state === null || typeof state !== "object") return null;
  const entry = (state as Record<string, unknown>)[HISTORY_KEY];
  if (entry === null || typeof entry !== "object") return null;
  const url = (entry as Record<string, unknown>).url;
  if (typeof url !== "string") return null;
  return pcPageOf(url) !== null || siteOf(url) !== null ? url : panelUrl(url, window.location);
}

function pagesBelow(state: unknown): number {
  return webPagesBelow(outsideSettings(state));
}

function panelState(state: unknown, url: string, below = pagesBelow(state)): Record<string, unknown> {
  return { ...withoutWebPanel(outsideSettings(state)), [HISTORY_KEY]: { url }, ...(below > 0 ? { [BELOW_KEY]: below } : {}) };
}

/**
 * The page shown over the app in a popup, held in a history entry of its own: Back closes it, Forward and a reload
 * restore it. A page that stands beside a pane is no popup and is none of this (lib/docPanels.ts).
 */
export function useWebPanel(webLinks: WebLinkTarget) {
  const [webPage, setWebPage] = useState<string | null>(() => webPanelFromState(window.history.state));
  const ownsEntry = useRef(webPage !== null);
  const closingWebPage = useRef(false);

  useEffect(() => {
    const onPop = (event: PopStateEvent): void => {
      if (sheetStep.holds(event) || sheetStep.taking(event)) return;
      closingWebPage.current = false;
      const next = webPanelFromState(event.state);
      if (next !== null) {
        ownsEntry.current = true;
        setWebPage(next);
      } else if (ownsEntry.current && settingsEntry(event.state) === null) {
        ownsEntry.current = false;
        setWebPage(null);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const openWebPage = useCallback((uri: string, shiftKey: boolean, machineId: string, reopening = false, kept = false) => {
    if (!reopening && !wantsPanel(webLinks, shiftKey)) return false;
    const url = pageFor(uri, machineId, window.location, kept);
    if (url === null) return false;
    const state = window.history.state;
    const sheet = state !== null && typeof state === "object" && typeof (state as Record<string, unknown>)[SHEET_HISTORY_KEY] === "string";
    const over = ownsEntry.current && webPanelFromState(state) !== null;
    if (over && !sheet) window.history.replaceState(panelState(state, url), "");
    else window.history.pushState(panelState(state, url, over ? pagesBelow(state) + 1 : 0), "");
    ownsEntry.current = true;
    closingWebPage.current = false;
    setWebPage(url);
    return true;
  }, [webLinks]);

  const closeWebPage = useCallback((replaced = false) => {
    if (closingWebPage.current) return;
    const state = window.history.state;
    if (!replaced && webPanelFromState(state) !== null) {
      closingWebPage.current = true;
      // past the pages stacked under this one too, or the one under it would show again (#3054)
      backUnderCurrentEntry(1 + pagesBelow(state))?.catch(() => { closingWebPage.current = false; });
      return;
    }
    if (replaced && settingsEntry(state) === null && webPanelFromState(state) !== null) window.history.replaceState(withoutWebPanel(outsideSettings(state)), "");
    ownsEntry.current = false;
    setWebPage(null);
  }, []);

  return { webPage, openWebPage, closeWebPage };
}
