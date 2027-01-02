/**
 * A browser panel: a web page shown as a panel of a tab. The server the app talks to keeps which tabs hold which page
 * (apps/host/services/browser/browser-panels.ts), so the panel is the same after a reconnect, a reload or a restart of
 * that server. A page is one of two kinds:
 * - a page a PC serves on its own localhost (a dev server's `localhost:5173`), which the window that shows the panel
 *   frames itself;
 * - any other http(s) address, a site, which only the agent's browser on this PC draws (browser-control.ts): the panel
 *   shows that browser's frames while an agent drives the page, whether or not the site lets itself be framed.
 *
 * What a panel is, stated on every record:
 * - `machine_id`: the PC the page is opened on. A localhost page is that PC's own; a site is opened on this PC alone.
 * - `runs_in`: where the page is drawn. `viewer`: the window that looks at it, in the app's own frame
 *   (apps/web/src/components/WebPanel.tsx). `pc`: the agent's browser on that PC, while an agent drives it.
 * - `profile`: whose cookies and sign-ins the page uses. `viewer`: that window's own browser profile. `agent`: the
 *   agent browser's own profile on that PC (browser-control.ts), never the person's browser profile.
 * - `owners`: the tabs that hold it open, each by the pane it stands beside. `placement: "pane"`: in that pane's own
 *   panel, as an agent placed it; without it, where the window's Open files setting puts a page. Closing it for a tab
 *   lets go of that tab alone; once no tab holds it, the panel is gone. Nothing else is ended: the server the
 *   page comes from and the tab's panes run on.
 */

import { LOCAL_MACHINE } from "./machines.ts";

/**
 * GET lists, POST opens; `/<id>` reads or closes one; `/<id>/display` names the address a window frames. Every change
 * of the list is told to the windows as a `browser-panels` machine event (packages/protocol/machines.ts), on the socket
 * they already hold: an agent opens and closes pages with no window asking. Each change is also a `browser-panels`
 * frame to every socket of this PC (socket-frames.ts), so an Ovis this PC is paired with hears it on its status socket.
 *
 * A PC paired with another Ovis as one of its devices (machines.ts `pairedPc`: relay, address) runs its own Ovis, which
 * keeps the panels its agents open, its own pages under `local`. The Ovis it is paired with (the hub) keeps none for
 * it, and passes its windows that PC's own reads and closes and the person's side of a control
 * (`/api/machines/<id>/browser-panels`, apps/host/services/machines/pc-browser-panels.ts). A panel's ID names a panel
 * of the Ovis that keeps it alone: a window keeps such a panel apart from its own server's (`pcPanels`).
 */
export const BROWSER_PANELS_PATH = "/api/browser-panels";
/** The pane an SDK caller opens a page for, wherever it puts that. A header, as an Ovis of before refuses a body with a field it does not know. */
export const FOR_PANE_HEADER = "x-ovis-for-pane";
/** The panels one PC keeps. One more takes the place of the first whose page nobody uses any more, and is refused where there is none (`browser_panels_full`). */
export const MAX_PANELS_PER_PC = 8;
const MAX_URL_LENGTH = 2048;

export const BROWSER_PANEL_ID = /^[A-Za-z0-9_-]{8,64}$/;

export type BrowserPanelProfile = "viewer" | "agent";
export const VIEWER_PROFILE = "viewer" satisfies BrowserPanelProfile;
export const AGENT_PROFILE = "agent" satisfies BrowserPanelProfile;

/** Where a tab shows a page: `pane`, in the own panel of the pane it stands beside, as an agent placed it. */
export type BrowserPanelPlacement = "pane";

/** A tab that holds a panel open, by the pane the page stands beside; `terminal_id` tells that pane from a later one of the same ID. */
export interface BrowserPanelOwner {
  tab_id: string;
  pane_id: string;
  terminal_id?: string;
  placement?: BrowserPanelPlacement;
}

export interface BrowserPanel {
  id: string;
  machine_id: string;
  /** the page as its PC names it, such as `http://localhost:5173/`, or a site's address */
  url: string;
  runs_in: "viewer" | "pc";
  profile: BrowserPanelProfile;
  owners: BrowserPanelOwner[];
  /** when it was first opened, on the server's clock (ms since the epoch) */
  opened_at: number;
}

export interface BrowserPanelList { panels: BrowserPanel[] }

/**
 * POST /api/browser-panels: `url` opened for the tab of `pane_id`, a pane of the PC `machine_id` (this PC when left
 * out), standing beside that pane; `placement: "pane"` puts it in that pane's own panel whatever the window's settings.
 */
export interface OpenBrowserPanelRequest {
  machine_id?: string;
  pane_id: string;
  url: string;
  profile?: string;
  placement?: BrowserPanelPlacement;
}
export interface BrowserPanelOpened { panel: BrowserPanel }

/**
 * POST /api/browser-panels/<id>/display: the address the asking window frames. It is the page's own
 * address, which a window on another device reads under the name it reached this PC by.
 */
export interface BrowserPanelDisplay { url: string }

/** DELETE /api/browser-panels/<id>[?tab_id=]: `panel` is null once no tab holds it; with `tab_id`, only that tab lets go. */
export interface BrowserPanelClosed { panel: BrowserPanel | null }

/** Where a person connects their own Chrome, by the names that their screen has for it in each of its languages. */
const MY_CHROME = "Browser → My browsers (브라우저 → 내 브라우저, ブラウザー → 自分のブラウザー, 浏览器 → 我的浏览器)";

/** Where to go on without it. */
const IN_OVIS = "Ovis's own browser is not signed in where they are. Where they asked for theirs, go on there only if they say so. Where they did not, hand the page over there for the sign-in.";

/** Why the server will not open, show or close a panel, each with the status it answers. */
export const BROWSER_REFUSALS = {
  browser_not_web: { status: 400, message: "A browser panel opens an http or https address, without a user name or password in it." },
  browser_profile_not_shared: { status: 403, message: "A browser panel uses the profile of the browser that shows it. No other profile is shared with it." },
  browser_panel_closed: { status: 404, message: "This browser panel is closed." },
  browser_panels_full: { status: 409, message: `This PC keeps at most ${MAX_PANELS_PER_PC} browser panels, and the pages of all of them are in use. Close one of yours that nobody needs, or tell the person.` },
  browser_pc_unsupported: { status: 501, message: "Browser panels show pages of this PC." },
  browser_relay_unsupported: { status: 501, message: "A page on a PC's localhost cannot be shown through the relay. Open Ovis at the PC's own address." },
  browser_control_unavailable: { status: 501, message: "An agent can drive a page of this PC only, in a Chrome, Chromium, Edge or Brave installed on it." },
  browser_control_not_yours: { status: 403, message: "The key is not this control's." },
  browser_control_elsewhere: { status: 403, message: "An agent drives a page from this PC itself: on its own loopback, not forwarded and not through the relay." },
  browser_control_person_only: { status: 403, message: "Only the person, in the panel of an Ovis window, can use the page or hand it back." },
  browser_control_held: { status: 409, message: "Another agent drives this page. browser.open with its address opens one of your own." },
  browser_control_paused: { status: 409, message: "The person has this page just now, and nothing was done. Do not ask them to give it back. Where they only use it, call browser.read: it waits until they have left it alone, and tells what is there then. Where you handed it over, ovis sdk follow PANEL_ID waits until they are done; if they write to you instead, call browser.read: the page is yours with that." },
  browser_page_used: { status: 409, message: "The person has used this page since you looked at it last, and nothing was done now. It is yours again: read it (browser.read), and go on from what is there." },
  browser_control_ended: { status: 404, message: "This control ended, or Ovis was started again. Start a new one." },
  browser_dialog_open: { status: 409, message: "A dialog of the page is open, and the page stands still until it is answered. browser.state says what it asks. Answer it, or hand the page to the person, who answers it then." },
  browser_leads_to_file: { status: 409, message: "That address leads to a file and no page. It is saved in the folder for downloads of the computer whose browser this is, and the page stays where it is. This PC saves none over 2 GB." },
  browser_action_failed: { status: 422, message: "The page did not do it." },
  browser_own_none: { status: 409, message: `The person has no browser of their own connected to Ovis, or not the one that you named. They do that in Ovis's settings: ${MY_CHROME}. Tell them so, by the names in their language. ${IN_OVIS}` },
  browser_own_unsupported: { status: 501, message: `This Ovis runs on Windows, where it cannot work in the person's own browser. Tell them so. ${IN_OVIS}` },
  browser_own_asked: { status: 409, message: "Ovis asks the person whether you may work in their own browser, and they have not answered yet. Make the same call again to go on waiting." },
  browser_own_refused: { status: 403, message: "The person has said no to you working in their own browser. Ask again only if they tell you to." },
  browser_own_away: { status: 409, message: `The person's own browser is not reached just now: its computer may be off or asleep, nobody may be signed in at its screen, or the browser is closed there. Ovis's settings say why: ${MY_CHROME}. Tell the person, by the names in their language. ${IN_OVIS}` },
  browser_own_paused: { status: 409, message: `The person has paused their own browser for agents: you can neither act there nor read anything of it now. Your pages there stay as they are. Do not try again by yourself. Tell the person that they turn it on in Ovis's settings: ${MY_CHROME}, by the names in their language. Ovis's own browser is not signed in where they are: go on there only if they say so.` },
  browser_own_tabs: { status: 409, message: "The person's own browser does not say which tabs are open. Only one that Ovis's own extension connects does, in its newest version. Ask them for the address of the page." },
  browser_own_tab_gone: { status: 404, message: "That tab is not open in the person's own browser any more. browser.tabs says which are." },
  browser_own_address: { status: 403, message: "In the person's own browser an agent goes wherever that gets to, but not to Ovis, on any of their PCs: use the SDK for that." },
} as const satisfies Record<string, { status: number; message: string }>;
export type BrowserRefusal = keyof typeof BROWSER_REFUSALS;

/** Fixed explanations an ended browser control may give its caller. The SDK allowlists these sentences. */
export const BROWSER_CONTROL_END_REASONS = {
  paneClosed: "The pane that this page was driven from is closed, and the page with it: what stood in its forms is gone. Ask the person before you open it again.",
  pageClosed: "This page was closed, and what stood in its forms is gone. Ask the person before you open it again.",
  unused: "Nobody used this page for three hours after your turn, so it was closed. browser.control opens it anew at its address.",
  browserClosed: "This page closed itself, or its browser ended. browser.control opens it anew at its address.",
  ownClosed: "This page in the person's own Chrome is closed: by itself, by somebody there, or as nobody used it. browser.control with own opens it anew at its address.",
  ownStrayed: "This page in the person's own Chrome is closed: Ovis itself stands at that address, which no agent opens there. Do not open it again: use the SDK for what Ovis does.",
  ownWarned: "This page in the person's own Chrome is closed: Chrome shows a warning there in place of the site, as where its certificate is wrong, and only the person gets past that. Do not open that address again. Tell them, if the task needs it.",
  ownTaken: "You may not work in the person's own Chrome any more, and the page is closed. Ask again only if they tell you to.",
  ownDisconnected: "The person has disconnected their own Chrome from Ovis, and the page is closed.",
} as const;

/** The browsers that Ovis can run for the pages of a PC (apps/host/services/browser/headless-page.ts), as people know them, each by what is in the name of its file. */
export const BROWSER_NAMES = { edge: "Edge", brave: "Brave", chromium: "Chromium", chrome: "Chrome" } as const;
const KNOWN: readonly string[] = Object.values(BROWSER_NAMES);

/**
 * What `browser_control_unavailable` says instead where there is a browser and it did not start. Any that is not one of BROWSER_NAMES
 * has no name here: that is text of the PC, which the SDK shows to nobody.
 */
export const browserNotStarted = (name: string): string => `Pages of this PC open in ${KNOWN.includes(name) ? name : "the browser that OVIS_CHROME_PATH names"}, which did not start. Tell the person which one that is, and that Ovis's log on this PC says why.`;
/** Every one of those sentences. */
export const BROWSER_NOT_STARTED: readonly string[] = [...KNOWN, ""].map(browserNotStarted);

/** Safe to repeat through the SDK without exposing field content or a page address. */
export const ELEMENT_REFUSALS = {
  stale: "That reference is stale. Read the page again.",
  not_found: "No element of the page matches that. Read the page again.",
  not_select: "That is no <select> element. Click a list that the page has made itself, then the option in it.",
  hidden: "That list is not shown.",
  covered: "Another element covers that list.",
  disabled: "That list is disabled.",
  changed: "The latest read did not find that option at that index of this list. Read the page again before you name one by its index.",
  no_option: "The list has no such option. browser.read says which it has, each with its value, label and index.",
  no_index: "The accessibility tree tells no index of an option. Name it by its value or label, or read the page without accessibility.",
  ambiguous: "Several options of the list are called that. Name the one by its index.",
  option_disabled: "That option is disabled.",
  kept: "The page did not keep that choice, though it may have acted on it. Read the page before you try again.",
  extension: "The Ovis extension in that browser is too old for this. The person has to update it there.",
} as const;

/** Why nothing was pressed, waited for or gathered (`browser_action_failed`), once that was waited for. The SDK allowlists these sentences too; none names what the page has. */
export const PAGE_REFUSALS = {
  hidden: "That element is not shown. Open what it stands in first, or read the page again.",
  covered: "Something else lies over that element, as a dialog or a banner. Read the page, and close that first.",
  disabled: "That element is disabled. The page wants something else first: read the page.",
  resized: "The page has another size than your last screenshot has. Take a new one, and click by that.",
  windows: "A window has opened or closed since your last screenshot. Take a new one, and click by that.",
  moved: "The person has scrolled the page since your last screenshot. Take a new one, and click by that.",
  no_window: "No window stands in front of the page.",
  answered: "That dialog is not open any more. browser.state says what is.",
  no_tree: "This page has no accessibility tree. Read it without accessibility.",
  not_there: "That did not come in this time. Read the page to see what is there, or make the same call again to go on waiting.",
  not_gone: "That is still there after this time. Read the page, or make the same call again to go on waiting.",
  selector: "The page cannot read that selector. Write it as in CSS.",
  field: "The page cannot read one of these fields. Write each as selector, selector@attribute or @attribute.",
} as const;
const UNLOADED = /^The page did not load(?: \(net::ERR_[A-Z_]{1,60}\))?\.$/;
/** Why another page is not there. Chrome's own name for that is told, which says whether it is worth another try. */
export const unloaded = (error: unknown): string => {
  const [name] = error instanceof Error ? /\bnet::ERR_[A-Z_]{1,60}\b/.exec(error.message) ?? [] : [];
  return `The page did not load${name === undefined ? "" : ` (${name})`}.`;
};
export const isUnloaded = (message: unknown): boolean => typeof message === "string" && UNLOADED.test(message);

/** Why a page got no file from its agent (`browser_action_failed`). The SDK allowlists these sentences too; none says what a file or a page is called. */
export const FILE_NOT_GIVEN = {
  gone: "No field asks for that file any more. browser.state says what is asked for; press the field again for another ID.",
  kept: "The field did not take that. It asks for it still.",
  one: "The field takes one file.",
  folder: "The field asks for a whole folder, which Ovis cannot give it.",
  large: "Files for a page in the person's own Chrome may have 32 MB together. None was given.",
  path: "A file is given by its whole path on this PC.",
  missing: "There is no such file on this PC, or Ovis may not read it.",
  secret: "Ovis gives no page keys, passwords and its own records. Do not copy them elsewhere to give them: tell the person.",
  ordinary: "This is no ordinary file, or it has a second name on the disk. Give a copy of it.",
  never: "This Ovis gives a page no file of this PC.",
} as const;

/** Why the text of a field was not replaced (`browser.type` with `clear`), by what the page says of it (packages/browser/page-scripts.ts). The SDK allowlists these sentences too; none names the field. */
export const FIELD_NOT_REPLACED = {
  unsupported: "That is no text field that can be written in, so clear cannot replace what it has. Nothing was typed.",
  nested: "That editor has other editors or fields in it, which clear would take away too. Nothing was typed. Name the part whose text is to be replaced.",
  readonly: "That field can only be read. Nothing was typed.",
  frame: "That is a frame, and clear cannot reach the fields in it. Nothing was typed.",
  nothing: "No field has the keyboard. Name one by its selector or ref. Nothing was typed.",
  elsewhere: "The field does not have the keyboard after the click, so clear would replace something else. Nothing was typed. Read the page again.",
  unmarked: "The page did not let all of the field be selected, so clear could not replace it. Nothing was typed.",
  untaken: "The page did not take the text in place of what the field has, so Enter was not pressed. Read the page before you go on.",
  cut: "The field took only the beginning of the text, so Enter was not pressed. Read the page before you go on.",
  left: "The text is in the field, but the keyboard went elsewhere, so Enter was not pressed. Read the page before you go on.",
  old: "The Ovis extension in the person's own browser is too old for clear. Nothing was typed. Tell the person to update it.",
} as const;

export const isBrowserRefusal = (code: unknown): code is BrowserRefusal => typeof code === "string" && Object.hasOwn(BROWSER_REFUSALS, code);

const LOOPBACK_HOST = /^(?:localhost|[^.]+(?:\.[^.]+)*\.localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\])$/i;

/** A name that means the PC itself, whichever PC reads it: `localhost`, a `*.localhost` name, `127.x`, `0.0.0.0`, `[::1]`. */
export const isLoopbackHost = (hostname: string): boolean => LOOPBACK_HOST.test(hostname);

/**
 * The page a panel may show, or null: an http(s) address without credentials, which would be shown to everyone who
 * sees the panel. Any other scheme (`file:`, `chrome:`, `javascript:`, `data:`) is no web page.
 */
export function browserPanelUrl(given: string): string | null {
  if (!/^https?:\/\//i.test(given)) return null;
  let url: URL;
  try { url = new URL(given); } catch { return null; }
  // measured as it is kept: an address the server took always reads back the same after a restart
  if (url.username !== "" || url.password !== "" || url.href.length > MAX_URL_LENGTH) return null;
  return url.href;
}

/** Whether a panel's page is one its PC serves on its own localhost, which a window frames; any other is a site. */
export const isLocalhostPage = (url: string): boolean => isLoopbackHost(new URL(url).hostname);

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
    left.push({ tab_id: heir.tab_id, pane_id: heir.pane_id, ...(heir.terminal_id === "" ? {} : { terminal_id: heir.terminal_id }), ...(owner.placement === undefined ? {} : { placement: owner.placement }) });
  }
  return left;
}

/**
 * A paired PC's own list (its `GET /api/browser-panels`) as a window of the hub knows that PC: its own pages, `local`
 * there, under its machine ID here. A panel it keeps for a PC of its own is left out.
 */
export function pcPanels(machineId: string, listed: readonly BrowserPanel[]): BrowserPanel[] {
  return listed.flatMap((panel) => panel.machine_id === LOCAL_MACHINE ? [{ ...panel, machine_id: machineId }] : []);
}
