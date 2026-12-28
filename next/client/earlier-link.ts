/** What a link of the earlier client asks for by name. */
const NAMES = ["machine", "ws", "pane", "view", "file", "sidebar", "settings", "section", "new", "read"];
/** Whole pages of the earlier settings that have a counterpart in the new ones. */
const PAGES = ["appearance", "chat", "terminal", "alerts", "shortcuts", "agents", "permissions", "models", "usage", "runtime", "devices", "github", "experimental", "about", "account"];
/** The groups of the new settings that a link can lead to, by the page they stand on. */
const GROUPS: Readonly<Record<string, readonly string[]>> = {
  appearance: ["typography", "interface", "sidebar", "sidebar-more", "typography-more"], chat: ["conversation", "composer", "quick-replies", "file-viewer"], terminal: ["terminal-more"], alerts: ["alert-pcs"],
  agents: ["agent-skills", "integrations", "install"], usage: ["accounts"], experimental: ["experimental-agents"], devices: ["devices", "remote-more", "sidebar-pcs", "devices-more", "phone-more", "relay", "relay-usage"], github: ["github-accounts"],
};
/** Those the earlier ones call otherwise or keep apart; after a slash the page that begins with it. */
const CALLED: Readonly<Record<string, string>> = {
  "chat-more": "conversation", "composer-more": "composer", "file-viewer-more": "file-viewer", links: "file-viewer", phone: "devices", remote: "devices", connect: "devices", "connect-others": "devices", pcs: "devices",
  "other-accounts": "accounts", "usage-accounts": "accounts", "usage-connection": "accounts", "plan-limits": "/usage", theme: "/appearance", terminal: "/terminal", alerts: "/alerts", shortcuts: "/shortcuts",
  "agents-installed": "/agents", "agent-models": "/models", "agent-claude": "/models", "agent-codex": "/models", "agent-permissions": "/permissions", runtime: "/runtime", github: "/github", experimental: "/experimental",
  account: "/account", updates: "/about", "herdr-update": "/about", telemetry: "/about",
};
/** Where a group of the earlier settings stands now; null where only those have it. */
function placeOf(section: string): { page: string; group?: string } | null {
  const now = Object.hasOwn(CALLED, section) ? CALLED[section]! : section.startsWith("accounts-") ? "accounts" : section;
  if (now.startsWith("/")) return { page: now.slice(1) };
  const page = Object.keys(GROUPS).find((one) => GROUPS[one]!.includes(now));
  return page === undefined ? null : { page, group: now };
}
const OWN = "shell-pc-";

/** What this device knows of what a link names. */
export interface Known {
  /** Whether the list has this PC, which the browser reaches by itself. */
  listed: (server: string) => boolean;
  /** Whether the earlier client keeps a form for new work on this PC, half filled in: that of a `tab` in this workspace, "" for one of any, or null for that of a new workspace. */
  drafted: (machine: string, tab: string | null) => boolean;
  /** A phone app turns alerts on by its own means. */
  inApp: boolean;
}

/** Whether `search` is that of a link of the earlier client. */
export const isEarlier = (search: string): boolean => { const want = new URLSearchParams(search); return NAMES.some((name) => want.has(name)); };

/** The workspace in which a link asks for a tab: the id of a pane of herdr begins with that of its own. */
const homeOf = (want: URLSearchParams): string => want.get("ws") || (/^([^:]+):/.exec(want.get("pane") ?? "")?.[1] ?? "");
/** The form of new work that a link asks for, after the address of its PC, with what the link says for it: the form looks at that itself (new-link.ts). A tab of no workspace is one of its own. null for another kind of thing. */
function newWork(want: URLSearchParams): string | null {
  const kind = want.get("new"), ws = kind === "tab" ? homeOf(want) : "", said = new URLSearchParams(["cwd", "name", "agent", "first"].flatMap((name) => want.getAll(name).map((value) => [name, value]))).toString();
  return kind === "workspace" || kind === "tab" ? `/new${ws ? `/${encodeURIComponent(ws)}` : ""}${said && `?${said}`}` : null;
}

/** The screen that shows what a link of the earlier client does; null where only that can. With the workspace that it names beside the pane, by which the screens see whether it is still the same one (next/client/linked.ts). */
export function arrival(search: string, { listed, drafted, inApp }: Known): string | null {
  const want = new URLSearchParams(search);
  const named = want.get("machine") || "local", machine = named.startsWith(OWN) ? named.slice(OWN.length) : named, pane = want.get("pane"), file = want.get("file");
  if (machine !== named && !listed(machine)) return null;
  const pc = machine === "local" ? "" : `/pc/${encodeURIComponent(machine)}`, ws = want.get("ws"), settings = want.get("settings"), create = want.get("new");
  const read = want.get("read");
  if (read?.trim()) return `${pc}/file/${encodeURIComponent(read)}`;
  if (create) {
    if (settings || file || drafted(named, create === "tab" ? homeOf(want) : null)) return null;
    const work = newWork(want);
    return work && pc + work;
  }
  const section = settings && want.get("section"), place = section ? placeOf(section) : null;
  if (section && !place) return null;
  // a group may have moved to another page since the link was made
  const page = place?.page ?? (settings === "environments" ? "devices" : settings === "integrations" ? "agents" : settings), group = place?.group;
  if (page) {
    if (page === "alerts" && inApp) return null;
    if (page !== "menu" && !PAGES.includes(page)) return null;
    if (!pane && !ws && !file) return page === "menu" ? "/settings" : `/settings/${page}${group ? `?at=${group}` : ""}`;
  }
  if (!pane && file) return null;
  if (!pane && !ws) return "/";
  // Resolve the workspace before laying settings over it. Even without a workspace name, a remote pane may need
  // the earlier screens if its PC is still on an older Ovis.
  const at = pane ? `pane/${encodeURIComponent(pane)}${file ? `/file/${encodeURIComponent(file)}` : want.get("view") === "terminal" ? "/terminal" : ""}` : "";
  const check = ws || pc || page ? `?ws=${encodeURIComponent(ws ?? "")}${page ? `&settings=${page}${group ? `&at=${group}` : ""}` : ""}` : "";
  return `${pc}/${at}${check}`;
}
