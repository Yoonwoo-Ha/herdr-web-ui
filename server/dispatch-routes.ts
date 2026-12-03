/**
 * The method/path surface dispatched for an account session. A path prefix is not a
 * registration: in particular, a new control under a known prefix gets no authority.
 * Relay controls use the same registrations to select their handler.
 */
export const RELAY_CONTROLS = {
  code: "/api/relay/code", cancelCode: "/api/relay/code/cancel",
  offer: "/api/relay/offer", keep: "/api/relay/offer/keep",
  link: "/api/relay/link", close: "/api/relay/link/close",
  start: "/api/relay/start", stop: "/api/relay/stop", reset: "/api/relay/reset-identity",
  direct: "/api/relay/direct", pairing: "/api/relay/pairing", join: "/api/relay/join",
} as const;

/** The Tailscale changes this PC's own window alone may ask for (dispatch.ts ownWindow): serve Ovis on the tailnet, open the app. */
export const TAILSCALE_CONTROLS = { serve: "/api/access/tailscale/serve", open: "/api/access/tailscale/open" } as const;

// P5: driving the terminal on this PC, not administering its relay or other PCs.
export const LOCAL_DRIVE_POSTS: readonly string[] = [
  "pane/input", "pane/keys", "pane/find", "pane/scroll", "pane/rename", "pane/close", "pane/image",
  "pane/split", "pane/zoom", "pane/swap", "pane/move", "pane/resize", "pane/clear", "pane/focus",
  "pane/prompt/answer", "layout/ratio", "workspace/create", "workspace/rename", "workspace/close",
  "pane/turn/cancel", "pane/turn/release", "pane/turn/cancel-children", "pane/model", "fap",
  "workspace/move", "workspace/directories", "workspace/pr/merge", "worktree/create", "worktree/open",
  "worktree/remove", "tab/create", "tab/rename", "tab/close", "tab/move", "tab/move-to-workspace",
  "agent/rename", "sessions/resume", "plugin/action", "seen", "connection-diagnostics",
  "agent-catalog/install", "agent-catalog/sign-in", "usage/statusline", "usage/login", "usage/login/code",
  "usage/login/cancel", "usage/accounts", "cliproxy/login", "cliproxy/callback", "voice/transcribe", "telemetry",
].map(path => `/api/${path}`);

/** Settings → Memory's changes (server/memory/routes.ts): a person driving this PC makes them, an account's phone too. */
export const MEMORY_POSTS: readonly string[] = ["add", "edit", "confirm", "remove", "discard", "discard-run"].map(action => `/api/memory/${action}`);

export const DISPATCH_MUTATIONS = {
  POST: [
    ...Object.values(RELAY_CONTROLS), ...LOCAL_DRIVE_POSTS,
    "/api/devices/pair", "/api/devices/pair/start", "/api/devices/pair/cancel", "/api/devices/revoke-all", "/api/devices/joins/seen",
    "/api/devices/tailnet-nodes/block", "/api/devices/tailnet-nodes/answer",
    "/api/account/link", "/api/account/enroll", "/api/account/introduce", "/api/account/records",
    "/api/account/relay-account", "/api/account/one-press", "/api/account/approval", "/api/account/move", "/api/account/pc-proof", "/api/account/ssh-add", "/api/alerts/webhook", "/api/alerts/webhook/test",
    "/api/push/subscribe", "/api/push/status", "/api/push/test", "/api/runtime",
    "/api/runtime/move", "/api/runtime/move/install", "/api/runtime/move/stop", "/api/runtime/move/stop-all",
    "/api/updates/install", "/api/updates/check", "/api/updates/cancel", "/api/herdr/update",
    "/api/account/lock", "/api/account/unlock", "/api/account/forget", "/api/account/confirm", "/api/account/confirm-page", "/api/account/leave",
    "/api/auth", "/api/portal/start", "/api/portal/stop", "/api/portal/invite",
    ...Object.values(TAILSCALE_CONTROLS),
    ...MEMORY_POSTS,
  ],
  PUT: ["/api/alerts/webhook", "/api/fs/text", "/api/preferences", "/api/cliproxy", "/api/voice/config"],
  PATCH: ["/api/devices/:id"],
  DELETE: ["/api/devices/:id", "/api/alerts/webhook", "/api/agent-tools/always", "/api/push/subscribe", "/api/runtime/move",
    "/api/auth", "/api/usage/accounts", "/api/cliproxy", "/api/cliproxy/login"],
} as const;

/**
 * The browser this PC runs for its agents (server/browser-host/routes.ts, live.ts), whose paths carry a tab's or a
 * download's id: its tabs, their pictures and live view, and what they downloaded are read as a pane's screen is (the
 * desktop window's tree and an account's phone show them beside that PC's panes), and the files a person holding a tab
 * gives its file chooser drive it. What the agents did in a browser (`steps`) is read as their tabs are.
 */
export const SERVER_BROWSER_READS = /^\/api\/browser\/(?:tabs(?:\/[A-Za-z0-9_-]{1,64}\/picture)?|results(?:\/[A-Za-z0-9_-]{1,64})?|live|steps|own)$/;
export const SERVER_BROWSER_DRIVES = /^\/api\/browser\/tabs\/[A-Za-z0-9_-]{1,64}\/(?:files(?:\/\d{1,2})?|front)$/;

export function dispatchMutationRegistered(method: string, pathname: string): boolean {
  if ((method === "PUT" || method === "POST") && SERVER_BROWSER_DRIVES.test(pathname)) return true;
  const row = pathname.replace(/^\/api\/devices\/[0-9a-f]{16}$/, "/api/devices/:id");
  return Object.entries(DISPATCH_MUTATIONS).some(([verb, paths]) => verb === method && paths.some(path => path === row));
}

export const DISPATCH_READS: ReadonlySet<string> = new Set([
  "machines", "preferences", "seen", "session", "sessions/history", "health", "agent-tools/always", "system", "herdr-ui", "devices", "access",
  "account/introduction", "account/status", "push", "relay", "updates", "updates/notes", "updates/installed", "runtime/move",
  "usage", "usage/statusline", "usage/login", "usage/login/prompt", "voice", "fonts", "cliproxy", "cliproxy/login", "telemetry",
  "agents", "agents/models", "agent-catalog", "integrations", "memory", "plugins/actions", "plugin/action", "agent/commands",
  "pane/read", "pane/scroll", "pane/selection", "pane/commands", "pane/files", "pane/docs",
  "pane/conversation", "pane/conversation/search", "pane/conversation/image", "pane/conversation/tool-output",
  "pane/summary", "pane/omo-tasks", "pane/background-agent", "pane/plan", "pane/artifacts", "pane/btw", "pane/prompt", "pane/model",
  "workspace/directories", "workspace/diff/files", "workspace/diff/file", "workspace/diff/refs",
  "workspace/git/log", "workspace/git/branches", "workspace/git/show", "workspace/pr", "workspace/pr/log",
  "worktree/list", "worktree/inventory", "fs/stat", "fs/file", "fs/favicon", "fs/text",
].map(path => `/api/${path}`));
