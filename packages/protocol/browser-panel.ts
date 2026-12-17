/**
 * A browser panel: a page a PC serves on its own localhost (a dev server's `localhost:5173`), shown as a panel of the
 * tab it was opened from. The server the app talks to keeps which tabs hold which page
 * (apps/host/services/browser/browser-panels.ts), so the panel is the same after a reconnect, a reload or a restart of
 * that server.
 *
 * What a panel is, stated on every record:
 * - `machine_id`: the PC that serves the page. Its address is that PC's own, never another PC's.
 * - `runs_in`: where the page is drawn. `viewer`: the window that looks at it, in the app's own frame
 *   (apps/web/src/components/WebPanel.tsx). No browser is started on the PC for a panel.
 * - `profile`: whose cookies and sign-ins the page uses. `viewer`: that window's own browser profile. No other profile
 *   is shared with a panel.
 * - `owners`: the tabs that hold it open. Closing it for a tab lets go of that tab alone; once no tab holds it, the
 *   panel is gone and so is what the server kept open for it (an SSH PC's port forward). Nothing else is ended: the
 *   server the page comes from and the tab's panes run on.
 */

/** GET lists, POST opens; `/<id>` reads or closes one; `/<id>/display` names the address a window frames. */
export const BROWSER_PANELS_PATH = "/api/browser-panels";
/**
 * The panels one PC keeps, and the ports of an SSH PC the server forwards at once
 * (apps/host/services/machines/port-forward.ts): one number, since each panel of an SSH PC needs a port of its own
 * at most. A panel past it is refused (`browser_panels_full`); none is shown at the cost of another one's port.
 */
export const MAX_PANELS_PER_PC = 8;
const MAX_URL_LENGTH = 2048;

export const BROWSER_PANEL_ID = /^[A-Za-z0-9_-]{8,64}$/;

export type BrowserPanelProfile = "viewer";
export const VIEWER_PROFILE: BrowserPanelProfile = "viewer";

/** A tab that holds a panel open, by the pane it was opened from; `terminal_id` tells that pane from a later one of the same ID. */
export interface BrowserPanelOwner {
  tab_id: string;
  pane_id: string;
  terminal_id?: string;
}

export interface BrowserPanel {
  id: string;
  machine_id: string;
  /** the page as its PC names it, such as `http://localhost:5173/` */
  url: string;
  runs_in: "viewer";
  profile: BrowserPanelProfile;
  owners: BrowserPanelOwner[];
  /** when it was first opened, on the server's clock (ms since the epoch) */
  opened_at: number;
}

export interface BrowserPanelList { panels: BrowserPanel[] }

/** POST /api/browser-panels: the pane's own PC serves `url`; `machine_id` is this PC when left out. */
export interface OpenBrowserPanelRequest {
  machine_id?: string;
  pane_id: string;
  url: string;
  profile?: string;
}
export interface BrowserPanelOpened { panel: BrowserPanel }

/**
 * POST /api/browser-panels/<id>/display: the address the asking window frames. A page of this PC keeps its own
 * address, which a window on another device reads under the name it reached this PC by; a page of an SSH PC is
 * the port this server forwards to it on its own loopback, which only a window on this PC reaches.
 */
export interface BrowserPanelDisplay { url: string }

/** DELETE /api/browser-panels/<id>[?tab_id=]: `panel` is null once no tab holds it; with `tab_id`, only that tab lets go. */
export interface BrowserPanelClosed { panel: BrowserPanel | null }

/** Why the server will not open, show or close a panel, each with the status it answers. */
export const BROWSER_REFUSALS = {
  browser_wrong_pc: { status: 400, message: "A browser panel shows a page the pane's own PC serves on its localhost, named as localhost and a port." },
  browser_profile_not_shared: { status: 403, message: "A browser panel uses the profile of the browser that shows it. No other profile is shared with it." },
  browser_panel_closed: { status: 404, message: "This browser panel is closed." },
  browser_panels_full: { status: 409, message: `This PC keeps at most ${MAX_PANELS_PER_PC} browser panels. Close one first.` },
  browser_pc_unsupported: { status: 501, message: "Browser panels show pages of this PC and of PCs connected over SSH." },
  browser_relay_unsupported: { status: 501, message: "A page on a PC's localhost cannot be shown through the relay. Open Ovis at the PC's own address." },
  browser_viewer_elsewhere: { status: 501, message: "A page on an SSH PC is forwarded to this PC's own localhost. Open Ovis on this PC to see it." },
  browser_forward_failed: { status: 502, message: "Ovis could not open an SSH port forward to this page." },
  browser_control_unavailable: { status: 501, message: "An agent can drive a page of this PC only, in a Chrome, Chromium, Edge or Brave installed on it." },
  browser_control_not_yours: { status: 403, message: "The pane named is not in a tab that holds this panel, or the key is not this control's." },
  browser_control_elsewhere: { status: 403, message: "An agent drives a page from this PC itself: on its own loopback, not forwarded and not through the relay." },
  browser_control_person_only: { status: 403, message: "Only the person, in the panel of an Ovis window, can use the page or hand it back." },
  browser_control_held: { status: 409, message: "Another agent drives this page. It is free once that agent ends its control or its pane closes." },
  browser_control_paused: { status: 409, message: "The person is using this page. Wait until they hand it back, then read the page again." },
  browser_control_ended: { status: 404, message: "This control has ended: its pane, its tab's hold on the panel or the panel is gone. Start a new one." },
  browser_action_failed: { status: 422, message: "The page did not do it." },
} as const satisfies Record<string, { status: number; message: string }>;
export type BrowserRefusal = keyof typeof BROWSER_REFUSALS;

export const isBrowserRefusal = (code: unknown): code is BrowserRefusal => typeof code === "string" && Object.hasOwn(BROWSER_REFUSALS, code);

const LOOPBACK_HOST = /^(?:localhost|[^.]+(?:\.[^.]+)*\.localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\])$/i;

/** A name that means the PC itself, whichever PC reads it: `localhost`, a `*.localhost` name, `127.x`, `0.0.0.0`, `[::1]`. */
export const isLoopbackHost = (hostname: string): boolean => LOOPBACK_HOST.test(hostname);

/**
 * The page a panel may show, as its PC names it, or null: an http(s) address of the PC's own loopback, without
 * credentials. Any other host is another computer's address, which a panel never frames as the pane's own.
 */
export function browserPanelUrl(given: string): string | null {
  if (given.length > MAX_URL_LENGTH || !/^https?:\/\//i.test(given)) return null;
  let url: URL;
  try { url = new URL(given); } catch { return null; }
  if (url.username !== "" || url.password !== "" || !isLoopbackHost(url.hostname)) return null;
  return url.href;
}

export function browserPanelPort(url: string): number {
  const { port, protocol } = new URL(url);
  return port === "" ? (protocol === "https:" ? 443 : 80) : Number(port);
}

export function forwardedPanelUrl(url: string, host: string, port: number): string {
  const at = new URL(url);
  at.hostname = host;
  at.port = String(port);
  return at.href;
}

/** A PC's roster as far as a panel's owners read it; `lifetime` is its `herdr_lifetime`, absent where none is proven. */
export interface BrowserPanelRoster {
  lifetime?: string | undefined;
  panes: readonly { pane_id: string; tab_id: string; terminal_id: string }[];
}

/**
 * The owners `roster` still shows, each at the tab its pane is in now. `lifetime` is the roster's the panel was opened
 * under: under another one every ID was given out again, so no owner is left. An owner's pane is known by its
 * terminal, which keeps its ID when herdr moves the pane to another tab. Once that pane is closed its tab still
 * holds the panel through another pane, but only where the roster proves it is the same herdr: without that proof a
 * tab of the same ID may be a new one.
 */
export function ownersLeft(owners: readonly BrowserPanelOwner[], lifetime: string | undefined, roster: BrowserPanelRoster): BrowserPanelOwner[] {
  if (lifetime !== undefined && roster.lifetime !== undefined && lifetime !== roster.lifetime) return [];
  const sameHerdr = lifetime !== undefined && roster.lifetime === lifetime;
  const left: BrowserPanelOwner[] = [];
  for (const owner of owners) {
    const known = owner.terminal_id !== undefined && owner.terminal_id !== "";
    const own = known ? roster.panes.find((pane) => pane.terminal_id === owner.terminal_id) : roster.panes.find((pane) => pane.pane_id === owner.pane_id && pane.tab_id === owner.tab_id);
    const heir = own ?? (known && !sameHerdr ? undefined : roster.panes.find((pane) => pane.tab_id === owner.tab_id));
    if (heir === undefined || left.some((kept) => kept.tab_id === heir.tab_id)) continue;
    left.push({ tab_id: heir.tab_id, pane_id: heir.pane_id, ...(heir.terminal_id === "" ? {} : { terminal_id: heir.terminal_id }) });
  }
  return left;
}
