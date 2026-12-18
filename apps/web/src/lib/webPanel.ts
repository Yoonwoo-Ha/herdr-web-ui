import { createContext } from "react";

import { browserPanelUrl, isLocalhostPage, isLoopbackHost } from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";

export const WEB_LINK_TARGETS = ["tab", "panel"] as const;
export type WebLinkTarget = (typeof WEB_LINK_TARGETS)[number];

export interface AppLocation {
  protocol: string;
  hostname: string;
  origin: string;
}

export type WebPanelOpener = (uri: string, shiftKey: boolean, machineId: string) => boolean;

export function shouldOpenWebPage(
  event: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  uri: string,
  openWebPage: WebPanelOpener | null,
  machineId: string,
): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey
    && (openWebPage?.(uri, event.shiftKey, machineId) ?? false);
}

/**
 * Only a page served
 * by the PC this app runs on is framed, on another port than the app's: the app's policy
 * (apps/host/routes/static.ts) frames that host alone, and most other sites refuse to be framed anyway.
 * A loopback name means that PC, so it is reached under the host the browser used for the app:
 * from another computer, `localhost:5173` would be that computer's own. An https app cannot
 * frame an http page (mixed content), so that one opens in a tab too.
 */
export function panelUrl(uri: string, app: AppLocation): string | null {
  if (!/^https?:\/\//i.test(uri)) return null;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (isLoopbackHost(url.hostname)) url.hostname = app.hostname;
  else if (url.hostname.toLowerCase() !== app.hostname.toLowerCase()) return null;
  if (url.origin === app.origin) return null;
  if (app.protocol === "https:" && url.protocol === "http:") return null;
  return url.href;
}

/**
 * A page of this PC as that PC names it, from the address this window frames it at: under `localhost`, whichever
 * name the window reached the PC by. The server keeps a panel's page in that form, so every window reads it alike.
 */
export function ownAddress(framed: string): string {
  const url = new URL(framed);
  url.hostname = "localhost";
  return url.href;
}

const SITE_PAGE = "site:";

/**
 * A site a panel the server keeps shows (packages/protocol/browser-panel.ts), as the web panel keeps it: any web
 * address but a PC's localhost. No window frames it; the agent's browser draws it (components/BrowserPanelSlot.tsx),
 * so it never has the form of an address this window frames.
 */
export function sitePage(uri: string): string | null {
  const address = browserPanelUrl(uri);
  return address === null || isLocalhostPage(address) ? null : `${SITE_PAGE}${address}`;
}

/** The site a page of the web panel is (`sitePage`), by its address, or null for any other page. */
export function siteOf(page: string): string | null {
  if (!page.startsWith(SITE_PAGE)) return null;
  const address = browserPanelUrl(page.slice(SITE_PAGE.length));
  return address === null || isLocalhostPage(address) ? null : address;
}

/** A page's address without its scheme, as its panel and its tab name it: `localhost:5173/app`. */
export function pageLabel(address: string): string {
  const { host, pathname, search } = new URL(address);
  return `${host}${pathname === "/" ? "" : pathname}${search}`;
}

const PC_PAGE = /^pc:([^:]+):(https?:\/\/.+)$/i;

/** A page another PC serves on its own localhost, as that PC names it; a site is never another PC's (sitePage). */
function pcAddress(uri: string): string | null {
  const address = browserPanelUrl(uri);
  return address !== null && isLocalhostPage(address) ? address : null;
}

/**
 * A page another PC serves on its own localhost, as the web panel keeps it: that PC and the page's address there.
 * It is no address this window may frame as it stands (`localhost:5173` here is this window's own PC), so it never
 * has the form of one: the server says where the page is framed (lib/browserPanels.ts). A paired PC's own Ovis keeps
 * sites too, which the agent's browser there draws: such a panel's page has this form as well (`keptPage`).
 */
export const pcPage = (machineId: string, address: string): string => `pc:${encodeURIComponent(machineId)}:${address}`;

export function pcPageOf(page: string): { machineId: string; address: string } | null {
  const match = PC_PAGE.exec(page);
  if (match === null) return null;
  let machineId: string;
  try { machineId = decodeURIComponent(match[1]!); } catch { return null; }
  const address = browserPanelUrl(match[2]!);
  return address === null || machineId === "" || machineId === LOCAL_MACHINE ? null : { machineId, address };
}

/**
 * The page a panel a server keeps shows, by its address and PC (lib/browserPanels.ts): as `webPage` for a kept page of
 * this PC; for another PC, any address its panel names, as only a paired PC's own Ovis keeps a site for it. Never asked
 * for a link a pane shows: such a site of another PC is no panel's (`webPage`).
 */
export function keptPage(url: string, machineId: string, app: AppLocation): string | null {
  if (machineId === LOCAL_MACHINE) return webPage(url, machineId, app, true);
  const address = browserPanelUrl(url);
  return address === null ? null : pcPage(machineId, address);
}

/**
 * A page the web panel shows, as its PC names it: the form the server keeps a panel's page in (lib/browserPanels.ts),
 * and a pane's own panel the page that stands in it (lib/docPanels.ts).
 */
export const pageAddress = (page: string): string => pcPageOf(page)?.address ?? siteOf(page) ?? ownAddress(page);

/**
 * The address a window names a kept page by (`pageAddress`), as the page's own header does: a page of this PC under the
 * host this window frames it at, another PC's as that PC names it.
 */
export const shownAddress = (address: string, machineId: string, app: AppLocation): string =>
  machineId === LOCAL_MACHINE ? panelUrl(address, app) ?? address : address;

/**
 * What the web panel shows for `uri` opened from a pane of `machineId`, or null where it shows nothing: a page of
 * this PC by the address this window frames (panelUrl); where the server keeps it as a panel (`kept`), a site by
 * sitePage and a page of another PC by pcPage.
 */
export function webPage(uri: string, machineId: string, app: AppLocation, kept: boolean): string | null {
  if (machineId === LOCAL_MACHINE) return panelUrl(uri, app) ?? (kept ? sitePage(uri) : null);
  const address = kept ? pcAddress(uri) : null;
  return address === null ? null : pcPage(machineId, address);
}

const LOCAL_PAGE = /^(?:(https?):\/\/)?(localhost|127(?:\.\d{1,3}){3}|\[::1\])?:(\d{1,5})([/?#]\S*)?$/i;

/**
 * The page a palette query names on this PC, or null for any other query. Only a loopback name
 * with a port is read, so a search is never taken for an address. Without a scheme it takes the
 * app's own: an https app frames only https pages, such as a port `tailscale serve` fronts.
 */
export function localPageAddress(query: string, app: Pick<AppLocation, "protocol">): string | null {
  const match = LOCAL_PAGE.exec(query.trim());
  if (match === null) return null;
  const [, scheme = app.protocol.slice(0, -1), host = "localhost", port = "", rest = "/"] = match;
  const number = Number(port);
  if (number < 1 || number > 65535) return null;
  // the pattern lets an octet past 255 through (`127.999.0.1`), which no URL holds
  try {
    return new URL(`${scheme.toLowerCase()}://${host}:${port}${rest}`).href;
  } catch {
    return null;
  }
}

export function wantsPanel(target: WebLinkTarget, shiftKey: boolean): boolean {
  return (target === "panel") !== shiftKey;
}

export const WebPanelContext = createContext<WebPanelOpener | null>(null);
