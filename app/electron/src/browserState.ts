import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addressPcEndpoints, browserBlockedSites, type BrowserPolicy, type OvisEndpoint } from "../../../shared/browser-policy.ts";

export interface BrowserState {
  enabled: boolean;
  policy: BrowserPolicy;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/**
 * The built-in browser as the server's state folder has it: on only when its shared setting is
 * (preferences.json, written by the server alone) and the app was not started with a debugging
 * port, which would hand every page of the app, the Ovis window's included, to whoever reaches it.
 * The policy refuses this PC's Ovis server on any loopback name at `serverPort`, and every PC added by its
 * address (address-pcs.json). This PC's other addresses are refused at every port by the tabs' guard, which
 * reads them anew on each request (BrowserTabs, `ownAddresses`).
 */
export function readBrowserState(stateDir: string, serverPort: number | null, debugging: boolean): BrowserState {
  const preferences = readJson(join(stateDir, "preferences.json"));
  const settings = typeof preferences === "object" && preferences !== null ? (preferences as { settings?: unknown }).settings : null;
  const shared = typeof settings === "object" && settings !== null ? settings as Record<string, unknown> : {};
  const blocked = browserBlockedSites(shared["browserBlockedSites"]);
  const ovis: OvisEndpoint[] = [...(serverPort === null ? [] : [{ host: "localhost", port: serverPort }]), ...addressPcEndpoints(readJson(join(stateDir, "address-pcs.json")))];
  return { enabled: !debugging && shared["builtInBrowser"] === true, policy: { blocked, ovis } };
}

/** Chromium's switches that open the app's pages to a debugger from outside */
export function debuggingSwitch(has: (name: string) => boolean): boolean {
  return has("remote-debugging-port") || has("remote-debugging-pipe");
}


/**
 * Whether tabs nobody looks at may be drawn off the screen (browserTabs.ts's stage): Linux under X11 only so far. macOS
 * and Windows may list such a window (Mission Control, Alt+Tab) or stop painting it as occluded, until checked there;
 * Wayland does not place a window off the screen.
 */
export function stageSupported(platform: string, env: Record<string, string | undefined>): boolean {
  return platform === "linux" && env["XDG_SESSION_TYPE"] !== "wayland" && !env["WAYLAND_DISPLAY"];
}

/**
 * Whether a frame is the app's server page, the only one the built-in browser answers (main.ts's IPC): a top frame whose
 * real origin is the server's and whose address is on it. A subframe, a file's HTML the server shows in an opaque origin,
 * or another site's page is not.
 */
/** A request to the server at `server` (its http origin), its WebSocket (`ws:`/`wss:`, as webRequest names it) included. */
export function serverRequest(url: string, server: string | null): boolean {
  if (server === null) return false;
  try {
    const target = new URL(url);
    if (target.protocol === "ws:") target.protocol = "http:";
    else if (target.protocol === "wss:") target.protocol = "https:";
    return target.origin === server;
  } catch {
    return false;
  }
}

export function serverFrame(frame: { parent: unknown; origin: string; url: string } | null | undefined, server: string | null): boolean {
  if (frame == null || frame.parent !== null || server === null || frame.origin !== server) return false;
  try {
    return new URL(frame.url).origin === server;
  } catch {
    return false;
  }
}
