/**
 * The person's own browsers on this PC (shared/browser-own.ts): each one's user data folder where the platform keeps it,
 * and in it the DevToolsActivePort file a browser opened to agents writes. Read-only: nothing is started, and nothing
 * leaves the PC.
 */
import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";
import { OWN_BROWSERS, type AgentBrowserChoice, type OwnBrowserId, type OwnBrowsersAnswer } from "../../shared/browser-own.ts";

export interface FoundBrowser {
  id: OwnBrowserId;
  name: string;
  /** its DevToolsActivePort file, which is there only while it is open to agents (chrome.ts attachEndpoint) */
  portFile: string;
  open: boolean;
}

/** where each browser's user data folders are on `platform`: null where the platform has no such place */
function dataRoot(platform: string, env: Record<string, string | undefined>): { root: string; join: (...parts: string[]) => string } | null {
  if (platform === "darwin" && env["HOME"]) return { root: posix.join(env["HOME"], "Library", "Application Support"), join: posix.join };
  if (platform === "linux") {
    const config = env["XDG_CONFIG_HOME"] || (env["HOME"] ? posix.join(env["HOME"], ".config") : null);
    return config === null ? null : { root: config, join: posix.join };
  }
  if (platform === "win32" && env["LOCALAPPDATA"]) return { root: env["LOCALAPPDATA"], join: win32.join };
  return null;
}

/** the browsers of the person's installed on this PC (their user data folder is there), in the order Settings lists them */
export function ownBrowsers(platform: string, env: Record<string, string | undefined>, exists: (path: string) => boolean = existsSync): FoundBrowser[] {
  const place = dataRoot(platform, env);
  if (place === null) return [];
  return OWN_BROWSERS.flatMap((browser): FoundBrowser[] => {
    const folder = (browser.folders as Partial<Record<string, string>>)[platform];
    if (folder === undefined) return [];
    const data = place.join(place.root, ...folder.split(platform === "win32" ? "\\" : "/"));
    if (!exists(data)) return [];
    const portFile = place.join(data, "DevToolsActivePort");
    return [{ id: browser.id, name: browser.name, portFile, open: exists(portFile) }];
  });
}

/** what Settings shows of them (GET /api/browser/own): each one found, `attached` being the id of the one Ovis holds a connection to */
export function ownBrowsersStatus(found: readonly FoundBrowser[], chosen: AgentBrowserChoice, attached: string | null): OwnBrowsersAnswer {
  return { chosen, browsers: found.map(({ id, name, open }) => ({ id, name, state: attached === id ? "connected" : open ? "ready" : "needs_step" })) };
}
