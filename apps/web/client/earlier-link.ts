/** What a link of the earlier client asks for by name. */
const NAMES = ["machine", "ws", "pane", "view", "file", "sidebar", "settings", "section", "new", "read"];
/** Whole pages of the earlier settings that have a counterpart in the new ones. */
const PAGES = ["appearance", "chat", "terminal", "alerts", "shortcuts", "agents", "permissions", "models", "usage", "runtime", "devices", "github", "experimental", "about", "account"];
/** The groups of the new settings that a link can lead to, by the page they stand on. */
const GROUPS: Readonly<Record<string, readonly string[]>> = {
  appearance: ["typography", "interface", "sidebar-more"], chat: ["conversation-more", "composer", "file-viewer"], terminal: ["key-bar", "terminal-more"], alerts: ["alert-when", "alert-pcs"],
  agents: ["agent-skills", "integrations", "install"], usage: ["accounts"], experimental: ["experimental-agents"], devices: ["devices", "remote-more", "sidebar-pcs", "devices-more", "phone-more", "relay", "relay-usage"], github: ["github-accounts"],
};
/** Those the earlier ones call otherwise or keep apart; after a slash the page that begins with it. */
const CALLED: Readonly<Record<string, string>> = {
  sidebar: "sidebar-more", "typography-more": "file-viewer", conversation: "conversation-more", "chat-more": "conversation-more", "composer-more": "composer", "quick-replies": "composer", links: "file-viewer", "file-viewer-more": "file-viewer", phone: "devices", remote: "devices", connect: "devices", "connect-others": "devices", pcs: "devices",
  "other-accounts": "accounts", "usage-accounts": "accounts", "usage-connection": "accounts", "plan-limits": "/usage", theme: "/appearance", terminal: "/terminal", alerts: "/alerts", shortcuts: "/shortcuts",
  "agents-installed": "/agents", "agent-models": "/models", "agent-claude": "/models", "agent-codex": "/models", "agent-permissions": "/permissions", runtime: "/runtime", github: "/github", experimental: "/experimental",
  account: "/account", updates: "/about", "herdr-update": "/about", telemetry: "/about",
};
/** Where a group of the earlier settings stands now; null where there is none like it. */
function placeOf(section: string): { page: string; group?: string } | null {
  const now = Object.hasOwn(CALLED, section) ? CALLED[section]! : section.startsWith("accounts-") ? "accounts" : section;
  if (now.startsWith("/")) return { page: now.slice(1) };
  const page = Object.keys(GROUPS).find((one) => GROUPS[one]!.includes(now));
  return page === undefined ? null : { page, group: now };
}
/** The group that `?at=` of a link leads to by now: one that was made before the groups were put together names an earlier one. */
export const groupNow = (at: string): string => placeOf(at)?.group ?? at;
const OWN = "shell-pc-";

/** Whether `search` is that of a link of the earlier client. */
export const isEarlier = (search: string): boolean => { const want = new URLSearchParams(search); return NAMES.some((name) => want.has(name)); };

/** The workspace in which a link asks for a tab: the id of a pane of herdr begins with that of its own. */
const homeOf = (want: URLSearchParams): string => want.get("ws") || (/^([^:]+):/.exec(want.get("pane") ?? "")?.[1] ?? "");
/** The form of new work that a link asks for, after the address of its PC, with what the link says for it: the form looks at that itself (new-link.ts). A tab of no workspace is one of its own. null for another kind of thing. */
function newWork(want: URLSearchParams): string | null {
  const kind = want.get("new"), ws = kind === "tab" ? homeOf(want) : "", said = new URLSearchParams(["cwd", "name", "agent", "first"].flatMap((name) => want.getAll(name).map((value) => [name, value]))).toString();
  return kind === "workspace" || kind === "tab" ? `/new${ws ? `/${encodeURIComponent(ws)}` : ""}${said && `?${said}`}` : null;
}

/** The screen that shows what a link of the earlier client did, or the nearest one. With the workspace that it names beside the pane, by which the screens see whether it is still the same one (apps/web/client/linked.ts). */
export function arrival(search: string): string {
  const want = new URLSearchParams(search);
  const named = want.get("machine") || "local", machine = named.startsWith(OWN) ? named.slice(OWN.length) : named, pane = want.get("pane"), file = want.get("file");
  const pc = machine === "local" ? "" : `/pc/${encodeURIComponent(machine)}`, ws = want.get("ws"), settings = want.get("settings"), create = want.get("new");
  const read = want.get("read");
  if (read?.trim()) return `${pc}/file/${encodeURIComponent(read)}`;
  const work = create && newWork(want);
  if (work) return pc + work;
  const section = settings && want.get("section"), place = section ? placeOf(section) : null;
  // a group may have moved to another page since the link was made, and a page that is gone leads to all of them
  const whole = settings === "environments" ? "devices" : settings === "integrations" ? "agents" : settings;
  const page = place?.page ?? (whole && (PAGES.includes(whole) ? whole : placeOf(whole)?.page ?? "menu")), group = place?.group;
  if (page) {
    if (!pane && !ws) return page === "menu" ? "/settings" : `/settings/${page}${group ? `?at=${group}` : ""}`;
  }
  // by its whole path a file needs no pane
  if (!pane && file && /^(?:\/|[A-Za-z]:[\\/])/.test(file)) return `${pc}/file/${encodeURIComponent(file)}`;
  if (!pane && !ws) return `${pc}/`;
  // Resolve the workspace before laying settings over it. Even without a workspace name, a remote pane may need
  // the earlier screens if its PC is still on an older Ovis.
  const at = pane ? `pane/${encodeURIComponent(pane)}${file ? `/file/${encodeURIComponent(file)}` : want.get("view") === "terminal" ? "/terminal" : ""}` : "";
  const check = ws || pc || page ? `?ws=${encodeURIComponent(ws ?? "")}${page ? `&settings=${page}${group ? `&at=${group}` : ""}` : ""}` : "";
  return `${pc}/${at}${check}`;
}
