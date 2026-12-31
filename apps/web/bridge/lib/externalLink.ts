/**
 * The one way the client opens an address outside the app: an address opened from code (`openExternal`) and a tab held in a click for a sign-in (`reserveTab`).
 * The shell decides which browser shows it (a tab here; the system browser in the apps). `kind`
 * names what the address is, for the place that will route it: `link` a page on the web,
 * `sign-in` a sign-in page, `ovis` an Ovis page (another PC's, a file in a tab of its own).
 * In the Mac app a web `link` opens in the browser chosen in Settings (`linkBrowsers`); every
 * other address keeps to the system browser. apps/web/src/conventions.test.ts keeps every other file off
 * target="_blank" and window.open.
 */
import { isWebLink } from "../../../../packages/protocol/terminal-links.ts";
import { inDesktopApp, inNativeApp } from "./nativeApp.ts";
import { safariAddress } from "./safariLinks.ts";

export type ExternalLinkKind = "link" | "sign-in" | "ovis";

export interface LinkBrowserChoices {
  browsers: { id: string; name: string }[];
  systemDefault: string | null;
  /** null: the system default */
  chosen: string | null;
}

/** The retired Mac app's browsers for web links; a page names one by its id. */
export interface LinkBrowsers {
  list(): Promise<LinkBrowserChoices | null>;
  choose(id: string | null): Promise<void>;
  open(url: string): void;
}

/** A web address the chosen browser takes: never this app's own pages, which the app keeps (a new Ovis window). */
function choosesBrowser(kind: ExternalLinkKind, url: string): boolean {
  if (kind !== "link" || !isWebLink(url)) return false;
  try { return typeof location === "undefined" || new URL(url).origin !== location.origin; } catch { return false; }
}

export function linkBrowsers(): LinkBrowsers | null {
  const bridge = typeof window === "undefined" ? undefined : (window as Window & { ovisBrowsers?: Partial<LinkBrowsers> }).ovisBrowsers;
  return typeof bridge?.list === "function" && typeof bridge.choose === "function" && typeof bridge.open === "function" ? bridge as LinkBrowsers : null;
}

/**
 * Whether this page can keep a browser tab to reuse. The phone apps and the desktop app hand an
 * external address to the system browser, so the window they give back is never that tab.
 */
export function canReuseExternalLinkTab(): boolean {
  return !inNativeApp() && !inDesktopApp();
}

/**
 * A URI this app opens in a new tab: an http(s) address and nothing else. Both link paths in
 * PaneTerminal answer to it, so a line crafted to look like a link cannot hand the browser a
 * scheme of its own choosing (`javascript:`, `data:`, an OS handler).
 */
export { isWebLink };

/**
 * Makes an http(s) link opener. Each instance owns at most one reusable tab. A browser lets a page
 * steer a tab of another site only as its opener, so the reused tab keeps its opener: the site in it
 * can see and navigate this tab. That is why reuse is a setting, off by default; a new tab has none.
 */
export function createWebLinkOpener(): (uri: string, reuse: boolean) => void {
  let reusable: Window | null = null;
  const newTab = (uri: string): void => {
    const link = document.createElement("a");
    link.href = uri;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.click();
  };
  return (uri, reuse) => {
    const address = safariAddress(uri);
    if (address !== uri) {
      newTab(address);
      return;
    }

    if (!reuse || !canReuseExternalLinkTab()) {
      newTab(uri);
      return;
    }
    try {
      if (reusable === null || reusable.closed) {
        reusable = window.open(uri, "_blank");
        if (reusable === null) newTab(uri);
        return;
      }
      reusable.location.href = uri;
      reusable.focus();
    } catch {
      // the browser refused to open or steer that tab (say, it no longer counts this page as its opener): a click never does nothing
      reusable = null;
      newTab(uri);
    }
  };
}

const openWebLink = createWebLinkOpener();

/**
 * Opens `url` outside the app from code. An http(s) address reuses the one external tab when
 * `reuse` (the "Reuse tab for external links" setting, for a plain click); any other address gets
 * a tab of its own, with no opener or referrer.
 */
export function openExternal(url: string, kind: ExternalLinkKind, reuse = false): void {
  const browsers = choosesBrowser(kind, url) ? linkBrowsers() : null;
  if (browsers) browsers.open(url);
  else if (isWebLink(url)) openWebLink(url, reuse);
  else window.open(url, "_blank", "noopener,noreferrer");
}

/**
 * A blank tab opened in the click itself, before anything is awaited (a tab opened later is a
 * popup the browser blocks), to send to a sign-in page once the service names it. The page it gets
 * has no handle on this one. Null when the browser blocked it.
 */
export function reserveTab(): Window | null {
  const tab = window.open("about:blank", "_blank");
  if (tab !== null) tab.opener = null;
  return tab;
}
