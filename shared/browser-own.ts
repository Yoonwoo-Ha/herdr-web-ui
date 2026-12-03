/**
 * The person's own browsers an agent's browser calls can drive instead of the Ovis one (server/browser-host/own.ts finds
 * them, host.ts attaches to the one chosen): Chromium browsers the person opened to agents once, from
 * chrome://inspect/#remote-debugging ("Allow remote debugging for this browser instance"). Such a browser writes the
 * port of its debugging socket in DevToolsActivePort in its user data folder, which is where each is looked for.
 *
 * The shared `agentBrowser` setting names the one agents use: "ovis" (the Ovis browser: the desktop app's built-in one,
 * or the one a PC's server runs) or one of these ids. Absent, or any other value, is "ovis".
 */
export const OWN_BROWSERS = [
  { id: "chrome", name: "Chrome", folders: { darwin: "Google/Chrome", linux: "google-chrome", win32: "Google\\Chrome\\User Data" } },
  { id: "edge", name: "Edge", folders: { darwin: "Microsoft Edge", linux: "microsoft-edge", win32: "Microsoft\\Edge\\User Data" } },
  { id: "brave", name: "Brave", folders: { darwin: "BraveSoftware/Brave-Browser", linux: "BraveSoftware/Brave-Browser", win32: "BraveSoftware\\Brave-Browser\\User Data" } },
  { id: "ego", name: "ego lite", folders: { darwin: "Citro Labs/ego lite" } },
  { id: "vivaldi", name: "Vivaldi", folders: { darwin: "Vivaldi", linux: "vivaldi", win32: "Vivaldi\\User Data" } },
  { id: "chromium", name: "Chromium", folders: { darwin: "Chromium", linux: "chromium", win32: "Chromium\\User Data" } },
] as const satisfies readonly { id: string; name: string; folders: Partial<Record<"darwin" | "linux" | "win32", string>> }[];

export type OwnBrowserId = (typeof OWN_BROWSERS)[number]["id"];
export const OVIS_AGENT_BROWSER = "ovis";
export type AgentBrowserChoice = typeof OVIS_AGENT_BROWSER | OwnBrowserId;

/**
 * How a browser of the person's stands for agents on a PC:
 * - `needs_step`: installed, but not opened to agents (or closed): the one-time step in it is still to do, or it is to open
 * - `ready`: open to agents; Ovis connects when an agent first asks, and the browser asks the person to allow it once
 * - `connected`: Ovis holds its connection now
 */
export type OwnBrowserState = "needs_step" | "ready" | "connected";

export interface OwnBrowserStatus {
  id: OwnBrowserId;
  name: string;
  state: OwnBrowserState;
}

/** GET /api/browser/own: the PC's own browsers that are installed, and the one its agents use */
export interface OwnBrowsersAnswer {
  browsers: OwnBrowserStatus[];
  chosen: AgentBrowserChoice;
}

export function ownBrowser(id: string): (typeof OWN_BROWSERS)[number] | null {
  return OWN_BROWSERS.find((browser) => browser.id === id) ?? null;
}

/** the `agentBrowser` setting as it is read: one of the known browsers, else the Ovis browser */
export function agentBrowserChoice(value: unknown): AgentBrowserChoice {
  return typeof value === "string" && ownBrowser(value) !== null ? value as OwnBrowserId : OVIS_AGENT_BROWSER;
}

/** a server's answer as a page reads it; null when it is none */
export function ownBrowsersAnswer(value: unknown): OwnBrowsersAnswer | null {
  const answer = typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
  if (answer === null || !Array.isArray(answer["browsers"])) return null;
  const browsers = answer["browsers"].flatMap((row): OwnBrowserStatus[] => {
    const each = typeof row === "object" && row !== null ? row as Record<string, unknown> : {};
    const known = typeof each["id"] === "string" ? ownBrowser(each["id"]) : null;
    const state = each["state"];
    return known !== null && (state === "needs_step" || state === "ready" || state === "connected") ? [{ id: known.id, name: known.name, state }] : [];
  });
  return { browsers, chosen: agentBrowserChoice(answer["chosen"]) };
}
