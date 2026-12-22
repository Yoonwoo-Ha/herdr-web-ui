/**
 * Every route the host serves under /api/, one row each, by its path after `/api/`: whether another PC is asked for it, how
 * long, and who may read it. The checks on that boundary (machine-routing.ts, permission-manager.ts,
 * pc-browser-panels.ts) are made from these rows, so a path with no row is asked of no PC, and a row that leaves a field
 * out does not compile.
 *
 * A new route gets its row here: route-paths.conventions.test.ts fails without it. What each path answers is recorded in
 * apps/host/fixtures/route-answers.txt (routes/route-answers.test.ts).
 */
import { BROWSER_PANEL_ID } from "../../../../packages/protocol/browser-panel.ts";

export type RouteRow = {
  /** `/api/machines/local/<path>` is this PC's own route */
  readonly local: boolean;
  /**
   * What the drive check makes of a GET by a device that only watches. A change it asks for is refused whatever stands here,
   * and the route's own handler may still refuse the read.
   *   passes                the check lets it through
   *   refused               by admission, and again before another PC is asked
   *   refused-at-admission  by admission alone, for this PC and for another
   *   refused-at-hub        only before another PC is asked: this PC's own answer is up to its handler
   */
  readonly watcher: "passes" | "refused" | "refused-at-admission" | "refused-at-hub";
} & (
  /** no other PC is asked for it */
  | { readonly pc: null }
  /** `account-records`: by POST alone, once this PC's account is on; `move`: by an owner alone (machine-api.ts) */
  | { readonly pc: "api" | "account-records" | "move"; readonly wait: Wait }
  /** a paired PC's own browser panels (pc-browser-panels.ts): every method not named is refused here */
  | {
    readonly pc: "panel"; readonly wait: Wait; readonly methods: readonly string[];
    /** the person's side of a control */
    readonly person: boolean;
    /** a read of a control, with its frame */
    readonly control: boolean;
  }
);

/** How long another PC is waited for: `long` where it may wait for an agent to start, `install` for a download there. */
type Wait = "short" | "long" | "install";

export const ROUTES = {
  "access": { pc: null, local: false, watcher: "passes" },
  "access/tailscale/open": { pc: null, local: false, watcher: "passes" },
  "access/tailscale/serve": { pc: null, local: false, watcher: "passes" },
  "account/enroll": { pc: null, local: false, watcher: "passes" },
  "account/link": { pc: null, local: false, watcher: "passes" },
  "account/move": { pc: null, local: false, watcher: "passes" },
  "account/one-press": { pc: null, local: false, watcher: "passes" },
  "account/pc-proof": { pc: null, local: false, watcher: "passes" },
  "account/records": { pc: "account-records", wait: "short", local: false, watcher: "passes" },
  "account/relay-account": { pc: null, local: false, watcher: "passes" },
  "account/ssh-add": { pc: null, local: false, watcher: "passes" },
  // a Disconnect here has that PC read its account now (removeDevice.ts refreshConnectedPcs), as the hosted list does
  // over its own session; here account/routes.ts refuses a watching device itself
  "account/status": { pc: "api", wait: "short", local: false, watcher: "refused-at-hub" },
  "agent-catalog": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "agent-catalog/install": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "agent-skills": { pc: null, local: false, watcher: "passes" },
  "agent/commands": { pc: "api", wait: "short", local: true, watcher: "refused" },
  "agent/rename": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "agents": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "agents/models": { pc: "api", wait: "short", local: true, watcher: "refused-at-admission" },
  "alerts/webhook": { pc: null, local: false, watcher: "passes" },
  "alerts/webhook/test": { pc: null, local: false, watcher: "passes" },
  // a Collie's questions: another PC's are answered on that PC itself (ask-routes.ts)
  "asks": { pc: null, local: false, watcher: "refused" },
  "asks/answer": { pc: null, local: false, watcher: "passes" },
  "asks/create": { pc: null, local: false, watcher: "passes" },
  "asks/send": { pc: null, local: false, watcher: "passes" },
  "asks/withdraw": { pc: null, local: false, watcher: "passes" },
  "audit": { pc: null, local: false, watcher: "passes" },
  "auth": { pc: null, local: false, watcher: "passes" },
  "bridge": { pc: null, local: false, watcher: "passes" },
  // a paired PC's own panels, read, closed and taken over by a window here (pc-browser-panels.ts)
  "browser-panels": { pc: "panel", wait: "short", local: false, watcher: "passes", methods: ["GET"], person: false, control: false },
  "browser-panels/:panel_id": { pc: "panel", wait: "short", local: false, watcher: "passes", methods: ["GET", "DELETE"], person: false, control: false },
  "browser-panels/:panel_id/control": { pc: "panel", wait: "short", local: false, watcher: "passes", methods: ["GET"], person: false, control: true },
  "browser-panels/:panel_id/control/act": { pc: null, local: false, watcher: "passes" },
  "browser-panels/:panel_id/control/hand-back": { pc: "panel", wait: "short", local: false, watcher: "passes", methods: ["POST"], person: true, control: false },
  "browser-panels/:panel_id/control/input": { pc: "panel", wait: "short", local: false, watcher: "passes", methods: ["POST"], person: true, control: false },
  "browser-panels/:panel_id/display": { pc: null, local: false, watcher: "passes" },
  "cliproxy": { pc: null, local: false, watcher: "passes" },
  "cliproxy/callback": { pc: null, local: false, watcher: "passes" },
  "cliproxy/login": { pc: null, local: false, watcher: "passes" },
  "commands/artifact": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "commands/exec": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "commands/jobs": { pc: "api", wait: "long", local: true, watcher: "passes" },
  "commands/worker": { pc: "api", wait: "long", local: true, watcher: "passes" },
  "connection-diagnostics": { pc: null, local: false, watcher: "passes" },
  // a read of the delegated tasks may wait for a change
  "delegations": { pc: "api", wait: "long", local: true, watcher: "passes" },
  "delegations/cancel": { pc: null, local: true, watcher: "passes" },
  "delegations/create": { pc: null, local: true, watcher: "passes" },
  "devices": { pc: null, local: false, watcher: "passes" },
  "devices/:device_id": { pc: null, local: false, watcher: "passes" },
  "devices/joins/seen": { pc: null, local: false, watcher: "passes" },
  "devices/pair": { pc: null, local: false, watcher: "passes" },
  "devices/pair/cancel": { pc: null, local: false, watcher: "passes" },
  "devices/pair/start": { pc: null, local: false, watcher: "passes" },
  "devices/revoke-all": { pc: null, local: false, watcher: "passes" },
  "devices/tailnet-nodes": { pc: null, local: false, watcher: "passes" },
  "devices/tailnet-nodes/answer": { pc: null, local: false, watcher: "passes" },
  "devices/tailnet-nodes/block": { pc: null, local: false, watcher: "passes" },
  "fonts": { pc: null, local: false, watcher: "passes" },
  "fonts/:file": { pc: null, local: false, watcher: "passes" },
  "fs/favicon": { pc: "api", wait: "short", local: false, watcher: "refused-at-admission" },
  "fs/file": { pc: "api", wait: "short", local: false, watcher: "refused-at-admission" },
  "fs/page-media/:media_id": { pc: null, local: false, watcher: "refused-at-admission" },
  "fs/stat": { pc: "api", wait: "short", local: false, watcher: "refused-at-admission" },
  "fs/text": { pc: "api", wait: "short", local: false, watcher: "refused-at-admission" },
  "ghostty-config": { pc: null, local: false, watcher: "passes" },
  "health": { pc: null, local: false, watcher: "passes" },
  "herdr-ui": { pc: null, local: false, watcher: "passes" },
  "herdr/update": { pc: null, local: false, watcher: "passes" },
  "integrations": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "layout/ratio": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "machines": { pc: null, local: false, watcher: "passes" },
  "machines/:machine_id": { pc: null, local: false, watcher: "passes" },
  "machines/:machine_id/forward": { pc: null, local: false, watcher: "passes" },
  "machines/:machine_id/update": { pc: null, local: false, watcher: "passes" },
  "machines/:machine_id/update-bridge": { pc: null, local: false, watcher: "passes" },
  "machines/address": { pc: null, local: false, watcher: "passes" },
  "machines/events": { pc: null, local: false, watcher: "passes" },
  "machines/install": { pc: null, local: false, watcher: "passes" },
  "machines/install/:job_id": { pc: null, local: false, watcher: "passes" },
  "machines/legacy-relay": { pc: null, local: false, watcher: "passes" },
  "machines/legacy-relay/:id": { pc: null, local: false, watcher: "passes" },
  "machines/runtime/move-all": { pc: null, local: false, watcher: "passes" },
  "machines/settings": { pc: null, local: false, watcher: "passes" },
  "machines/setup": { pc: null, local: false, watcher: "passes" },
  "machines/setup/:job_id": { pc: null, local: false, watcher: "passes" },
  "machines/ssh-candidates": { pc: null, local: false, watcher: "passes" },
  "machines/update-all": { pc: null, local: false, watcher: "passes" },
  "native-tasks": { pc: null, local: false, watcher: "refused" },
  "native-tasks/assign": { pc: null, local: false, watcher: "passes" },
  "native-tasks/cancel": { pc: null, local: false, watcher: "passes" },
  "native-tasks/report": { pc: null, local: false, watcher: "passes" },
  "native-tasks/start": { pc: null, local: false, watcher: "passes" },
  "pane/artifacts": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/background-agent": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/btw": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/clear": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/close": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/commands": { pc: "api", wait: "short", local: true, watcher: "refused" },
  "pane/conversation": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/conversation/image": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/conversation/search": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/conversation/tool-output": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/docs": { pc: "api", wait: "short", local: true, watcher: "refused" },
  "pane/files": { pc: "api", wait: "short", local: true, watcher: "refused" },
  "pane/find": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/focus": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/image": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/input": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/keys": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/model": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/move": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/omo-tasks": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/plan": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/prompt": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/prompt/answer": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/read": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/rename": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/resize": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/scroll": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/selection": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/side-question": { pc: "api", wait: "long", local: true, watcher: "passes" },
  "pane/side-question/close": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/split": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/summary": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/swap": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pane/zoom": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "pc-links": { pc: null, local: false, watcher: "passes" },
  "plugin/action": { pc: "api", wait: "short", local: true, watcher: "refused" },
  "plugins/actions": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "portal": { pc: null, local: false, watcher: "passes" },
  "portal/invite": { pc: null, local: false, watcher: "passes" },
  "portal/start": { pc: null, local: false, watcher: "passes" },
  "portal/stop": { pc: null, local: false, watcher: "passes" },
  "preferences": { pc: null, local: false, watcher: "passes" },
  "push": { pc: null, local: false, watcher: "passes" },
  "push/status": { pc: null, local: false, watcher: "passes" },
  "push/subscribe": { pc: null, local: false, watcher: "passes" },
  "push/test": { pc: null, local: false, watcher: "passes" },
  "relay": { pc: null, local: false, watcher: "passes" },
  "relay/direct": { pc: null, local: false, watcher: "passes" },
  "relay/offer": { pc: null, local: false, watcher: "passes" },
  "relay/offer/keep": { pc: null, local: false, watcher: "passes" },
  "relay/reset-identity": { pc: null, local: false, watcher: "passes" },
  "relay/start": { pc: null, local: false, watcher: "passes" },
  "relay/stop": { pc: null, local: false, watcher: "passes" },
  // what that PC counted of its own relay traffic; nothing else of its relay is asked for
  "relay/usage": { pc: "api", wait: "short", local: false, watcher: "passes" },
  "runtime": { pc: null, local: false, watcher: "passes" },
  "runtime/move": { pc: "move", wait: "short", local: false, watcher: "passes" },
  "runtime/move-suggestion": { pc: null, local: false, watcher: "passes" },
  "runtime/move/end-previous": { pc: "move", wait: "short", local: false, watcher: "passes" },
  "runtime/move/install": { pc: "move", wait: "install", local: false, watcher: "passes" },
  "runtime/move/reopen": { pc: "move", wait: "short", local: false, watcher: "passes" },
  "runtime/move/stop": { pc: "move", wait: "short", local: false, watcher: "passes" },
  "runtime/move/stop-all": { pc: "move", wait: "short", local: false, watcher: "passes" },
  "seen": { pc: null, local: false, watcher: "passes" },
  "session": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "session/passive": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "sessions/history": { pc: "api", wait: "short", local: true, watcher: "refused" },
  "sessions/resume": { pc: "api", wait: "long", local: true, watcher: "passes" },
  "sessions/stopped": { pc: "api", wait: "long", local: true, watcher: "passes" },
  "system": { pc: "api", wait: "short", local: false, watcher: "passes" },
  "tab/close": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "tab/create": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "tab/move": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "tab/move-to-workspace": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "tab/rename": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "telemetry": { pc: null, local: false, watcher: "passes" },
  "updates": { pc: null, local: false, watcher: "passes" },
  "updates/cancel": { pc: null, local: false, watcher: "passes" },
  "updates/check": { pc: null, local: false, watcher: "passes" },
  "updates/install": { pc: null, local: false, watcher: "passes" },
  "updates/installed": { pc: null, local: false, watcher: "passes" },
  "updates/notes": { pc: null, local: false, watcher: "passes" },
  "usage": { pc: null, local: false, watcher: "passes" },
  "usage/accounts": { pc: null, local: false, watcher: "passes" },
  "usage/login": { pc: null, local: false, watcher: "passes" },
  "usage/login/cancel": { pc: null, local: false, watcher: "passes" },
  "usage/login/code": { pc: null, local: false, watcher: "passes" },
  "usage/login/prompt": { pc: null, local: false, watcher: "passes" },
  "usage/peer": { pc: null, local: false, watcher: "passes" },
  "usage/shared": { pc: "api", wait: "short", local: false, watcher: "passes" },
  "usage/statusline": { pc: "api", wait: "short", local: false, watcher: "passes" },
  "voice": { pc: null, local: false, watcher: "passes" },
  "voice/config": { pc: null, local: false, watcher: "passes" },
  "voice/transcribe": { pc: null, local: false, watcher: "passes" },
  "workspace/clone": { pc: "api", wait: "long", local: true, watcher: "passes" },
  "workspace/close": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "workspace/create": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "workspace/diff/file": { pc: "api", wait: "short", local: true, watcher: "refused-at-admission" },
  "workspace/diff/files": { pc: "api", wait: "short", local: true, watcher: "refused-at-admission" },
  "workspace/diff/refs": { pc: "api", wait: "short", local: true, watcher: "refused-at-admission" },
  "workspace/directories": { pc: "api", wait: "short", local: true, watcher: "refused-at-admission" },
  "workspace/git-resolve": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "workspace/git/branches": { pc: "api", wait: "short", local: true, watcher: "refused-at-admission" },
  "workspace/git/log": { pc: "api", wait: "short", local: true, watcher: "refused-at-admission" },
  "workspace/git/show": { pc: "api", wait: "short", local: true, watcher: "refused-at-admission" },
  "workspace/github/sign-in": { pc: "api", wait: "short", local: true, watcher: "refused-at-admission" },
  "workspace/github/status": { pc: "api", wait: "short", local: true, watcher: "refused-at-admission" },
  "workspace/move": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "workspace/pr": { pc: "api", wait: "short", local: true, watcher: "refused-at-admission" },
  "workspace/pr/log": { pc: "api", wait: "short", local: true, watcher: "refused-at-admission" },
  "workspace/pr/merge": { pc: "api", wait: "short", local: true, watcher: "refused-at-admission" },
  "workspace/prs": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "workspace/rename": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "worktree/create": { pc: "api", wait: "long", local: true, watcher: "passes" },
  "worktree/create-checked": { pc: null, local: true, watcher: "passes" },
  "worktree/inventory": { pc: "api", wait: "short", local: true, watcher: "refused" },
  "worktree/list": { pc: "api", wait: "short", local: true, watcher: "refused" },
  "worktree/open": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "worktree/remove": { pc: "api", wait: "short", local: true, watcher: "passes" },
  "worktree/remove-checked": { pc: null, local: true, watcher: "passes" },
} as const satisfies Readonly<Record<string, RouteRow>>;

export type RoutePath = keyof typeof ROUTES;

/** What a parameter of a path may be; one that is not here stops the server's start. */
const PARAMETERS: Readonly<Record<string, RegExp>> = {
  ":panel_id": BROWSER_PANEL_ID,
  ":device_id": /^[^/]+$/, ":file": /^[^/]+$/, ":id": /^[^/]+$/, ":job_id": /^[^/]+$/, ":machine_id": /^[^/]+$/, ":media_id": /^[^/]+$/,
};

/** The paths of one route. */
export const pathsOf = (route: string): RegExp => new RegExp(`^${route.replace(/:[a-z_]+/g, (name) => {
  const shape = PARAMETERS[name];
  if (shape === undefined) throw new Error(`route-table.ts: ${route} has a parameter with no shape: ${name}`);
  return shape.source.slice(1, -1);
})}$`);

/** The paths of every route whose row is one of `these`; none when no row is. */
export function routesWhere(these: (row: RouteRow) => boolean): RegExp {
  const paths = Object.entries<RouteRow>(ROUTES).filter(([, row]) => these(row)).map(([route]) => pathsOf(route).source.slice(1, -1));
  return paths.length === 0 ? /(?!)/ : new RegExp(`^(?:${paths.join("|")})$`);
}

/**
 * How a path with no row starts where it is told apart from any other unknown one. It is refused all the same, by the
 * dispatcher instead of the alias, or by the drive check before the dispatcher; a row under one says the same as here.
 */
export const LOCAL_STARTS = /^(?:session|agents|integrations|pane\/|workspace\/|worktree\/|tab\/)/;
export const DRIVE_STARTS = /^(?:fs|workspace\/(?:diff|git|github|pr))\//;
