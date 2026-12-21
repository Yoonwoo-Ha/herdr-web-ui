import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PaneInfo, PaneLayoutSnapshot, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import { herdrImportSocket, importUnavailable, moveUnavailable, planMove, tabTree, type MoveFacts } from "./runtime-move.ts";

// herdr 0.9.5's answer for a tab split right, then its right pane split down (isolated test session)
const layout: PaneLayoutSnapshot = {
  workspace_id: "w1", tab_id: "w1:t1", focused_pane_id: "w1:p1", zoomed: false,
  area: { x: 0, y: 0, width: 120, height: 40 },
  splits: [
    { id: "split_0_root", direction: "right", ratio: 0.5, rect: { x: 0, y: 0, width: 120, height: 40 } },
    { id: "split_1_1", direction: "down", ratio: 0.5, rect: { x: 60, y: 0, width: 60, height: 40 } },
  ],
  panes: [
    { pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 60, height: 40 } },
    { pane_id: "w1:p2", focused: false, rect: { x: 60, y: 0, width: 60, height: 20 } },
    { pane_id: "w1:p3", focused: false, rect: { x: 60, y: 20, width: 60, height: 20 } },
  ],
};

describe("moveUnavailable", () => {
  it("offers no move on Windows, where Settings still switches to herdr-core", () => {
    const facts = { serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null } as const;
    expect(moveUnavailable("herdr", facts, "linux")).toBeNull();
    // the move ends panes through Unix process groups, and its lock refuses Windows (runtime-move-lock.ts)
    expect(moveUnavailable("herdr", facts, "win32")).toBe("runtime_locked");
  });
});

describe("the desktop app's import", () => {
  it("is offered while herdr's socket is on this PC, never on Windows", () => {
    expect(importUnavailable("/home/u/.config/herdr/herdr.sock", "linux")).toBeNull();
    expect(importUnavailable("/home/u/.config/herdr/herdr.sock", "darwin")).toBeNull();
    expect(importUnavailable(null, "linux")).toBe("no_herdr_tui");
    // the wait ends commands through Unix process groups, and the move's lock refuses Windows (runtime-move-lock.ts)
    expect(importUnavailable("C:\\Users\\u\\AppData\\Roaming\\herdr\\herdr.sock", "win32")).toBe("runtime_locked");
  });

  const root = mkdtempSync("/tmp/ovis-import-sock-");
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  /** a socket something listens on, as herdr's is while it runs */
  const listening = (path: string) => {
    mkdirSync(join(path, ".."), { recursive: true });
    return Bun.listen({ unix: path, socket: { data() {} } });
  };

  it("reads herdr's own socket in its config folder, then in ~/.config/herdr, and never the one HERDR_SOCKET names", () => {
    const home = join(root, "a");
    const xdg = join(home, "xdg");
    const named = listening(join(home, "named", "herdr.sock"));
    const fallback = listening(join(home, ".config", "herdr", "herdr.sock"));
    const env = { HOME: home, XDG_CONFIG_HOME: xdg, HERDR_SOCKET: join(home, "named", "herdr.sock") };
    try {
      expect(herdrImportSocket(env, "linux")).toBe(join(home, ".config", "herdr", "herdr.sock"));
      const own = listening(join(xdg, "herdr", "herdr.sock"));
      try { expect(herdrImportSocket(env, "linux")).toBe(join(xdg, "herdr", "herdr.sock")); } finally { own.stop(true); }
    } finally { named.stop(true); fallback.stop(true); }
  });

  it("finds none where only a plain file sits, nor on Windows", () => {
    const home = join(root, "b");
    mkdirSync(join(home, ".config", "herdr"), { recursive: true });
    writeFileSync(join(home, ".config", "herdr", "herdr.sock"), "");
    expect(herdrImportSocket({ HOME: home }, "linux")).toBeNull();
    const sock = listening(join(root, "c", ".config", "herdr", "herdr.sock"));
    try { expect(herdrImportSocket({ HOME: join(root, "c"), APPDATA: join(root, "c") }, "win32")).toBeNull(); } finally { sock.stop(true); }
  });
});

describe("tabTree", () => {
  it("rebuilds herdr's split tree from its split paths", () => {
    expect(tabTree(layout, ["w1:p1", "w1:p2", "w1:p3"])).toEqual({
      split: "right", ratio: 0.5, first: { pane: "w1:p1" }, second: { split: "down", ratio: 0.5, first: { pane: "w1:p2" }, second: { pane: "w1:p3" } },
    });
  });

  it("lays panes side by side when the splits do not describe the tab", () => {
    expect(tabTree({ ...layout, splits: [] }, ["w1:p1", "w1:p2", "w1:p3"])).toEqual({
      split: "right", ratio: 2 / 3, first: { split: "right", ratio: 0.5, first: { pane: "w1:p1" }, second: { pane: "w1:p2" } }, second: { pane: "w1:p3" },
    });
  });
});

const pane = (id: string, extra: Partial<PaneInfo>): PaneInfo => ({
  pane_id: id, terminal_id: `term-${id}`, workspace_id: "w1", tab_id: "w1:t1", focused: false, cwd: "/work", agent_status: "unknown", revision: 0, ...extra,
});
const session = (agent: string, value: string) => ({ agent, kind: "id", source: `herdr:${agent}`, value });
const snapshot = (panes: PaneInfo[]): SessionSnapshot => ({
  agents: [], layouts: [], panes, protocol: 1, version: "0.9.5",
  tabs: [{ tab_id: "w1:t1", workspace_id: "w1", label: "1", number: 1, pane_count: panes.length, focused: false, agent_status: "unknown" }],
  workspaces: [{ workspace_id: "w1", label: "ovis", number: 1, active_tab_id: "w1:t1", focused: false, agent_status: "unknown", pane_count: panes.length, tab_count: 1 }],
});
const facts: MoveFacts = {
  findResume: async (agent, id) => id === "listed" ? [agent, "--resume", id] : null,
  processInfo: async (id) => id === "editing"
    ? { pane_id: id, shell_pid: 10, foreground_process_group_id: 20, foreground_processes: [{ pid: 20, name: "vim" }] }
    : id === "unread" ? undefined : { pane_id: id, shell_pid: 10, foreground_process_group_id: 10 },
  inputEmpty: async (id, agent) => id === "typed" ? false : agent === "claude" ? true : null,
  holdsPending: (id) => id === "queued",
};

describe("planMove", () => {
  it("says what becomes of each pane, without touching any", async () => {
    const plan = await planMove(snapshot([
      pane("claude", { agent: "claude", agent_status: "idle", agent_session: session("claude", "listed") }),
      pane("codex", { agent: "codex", agent_status: "done", agent_session: session("codex", "gone") }),
      pane("shell", {}),
      pane("editing", {}),
      pane("unread", {}),
      pane("working", { agent: "codex", agent_status: "working" }),
      pane("asking", { agent: "claude", agent_status: "blocked" }),
      pane("queued", { agent: "claude", agent_status: "idle" }),
      pane("typed", { agent: "claude", agent_status: "idle" }),
      pane("copilot", { agent: "copilot", agent_status: "idle" }),
      pane("ended", { agent_session: session("pi", "listed") }),
      pane("ended-elsewhere", { agent_session: session("codex", "live") }),
      pane("live", { agent: "codex", agent_status: "working", agent_session: session("codex", "live") }),
    ]), facts);
    expect(Object.fromEntries(plan.panes.map((entry) => [entry.pane_id, entry.verdict]))).toEqual({
      claude: { kind: "resume", agent: "claude", session_id: "listed", argv: ["claude", "--resume", "listed"], ended: false },
      // its input line cannot be read: the exit could send what is typed there
      codex: { kind: "needs_you", agent: "codex" },
      shell: { kind: "shell" },
      editing: { kind: "busy", reason: "command_running", agent: null, command: "vim" },
      unread: { kind: "busy", reason: "command_running", agent: null, command: "?" },
      working: { kind: "busy", reason: "agent_working", agent: "codex", command: null },
      asking: { kind: "busy", reason: "agent_waiting", agent: "claude", command: null },
      queued: { kind: "busy", reason: "agent_working", agent: "claude", command: null },
      typed: { kind: "needs_you", agent: "claude" },
      copilot: { kind: "needs_you", agent: "copilot" },
      ended: { kind: "resume", agent: "pi", session_id: "listed", argv: ["pi", "--resume", "listed"], ended: true },
      "ended-elsewhere": { kind: "shell" },
      live: { kind: "busy", reason: "agent_working", agent: "codex", command: null },
    });
    expect(plan.ready).toBe(false);
  });

  it("starts a pane whose folder is gone in the home folder, not in a folder that cannot be entered", async () => {
    // herdr names a deleted folder "<path> (deleted)"; a shell started there fails, and with it the whole move
    const plan = await planMove(snapshot([pane("gone", { cwd: "/no/such/folder (deleted)" }), pane("here", { cwd: process.cwd() })]), facts);
    expect(plan.panes.map((entry) => [entry.pane_id, entry.cwd])).toEqual([["gone", null], ["here", process.cwd()]]);
  });

  it("reopens one conversation in one pane only", async () => {
    const plan = await planMove(snapshot([
      pane("first", { agent: "claude", agent_status: "idle", agent_session: session("claude", "listed") }),
      pane("second", { agent: "claude", agent_status: "idle", agent_session: session("claude", "listed") }),
    ]), facts);
    expect(plan.panes.map((entry) => entry.verdict.kind)).toEqual(["resume", "needs_you"]);
    expect(plan.ready).toBe(false);
  });

  it("holds an unlisted Claude session and fingerprints the terminal even when the pane ID is reused", async () => {
    const live = pane("claude", { agent: "claude", agent_status: "idle", agent_session: session("claude", "lost") });
    const first = await planMove(snapshot([live]), facts);
    expect(first.ready).toBeFalse();
    expect(first.panes[0]!.verdict.kind).toBe("needs_you");
    const next = await planMove(snapshot([{ ...live, terminal_id: "replacement" }]), facts);
    expect(next.revision).not.toBe(first.revision);
  });

  it("names a new revision when a pane changes", async () => {
    const before = await planMove(snapshot([pane("a", { agent: "codex", agent_status: "working" })]), facts);
    const after = await planMove(snapshot([pane("a", { agent: "codex", agent_status: "idle" })]), facts);
    expect(after.revision).not.toBe(before.revision);
  });

  it("reports migration blockers and core differences separately", async () => {
    const blocked = await planMove(snapshot([
      pane("shell", { cwd: process.cwd() }),
      pane("agent", { cwd: process.cwd(), agent: "codex", agent_status: "working" }),
      pane("needs-you", { cwd: process.cwd(), agent: "copilot", agent_status: "idle" }),
    ]), facts);
    expect(blocked.readiness).toEqual({
      blockers: ["active_panes", "agent_needs_you"],
      warnings: ["scrollback_not_moved", "pane_history_controls_change", "herdr_plugins_unavailable", "agent_status_may_be_less_detailed"],
    });

    const commandOnly = await planMove(snapshot([pane("editing", {})]), facts);
    expect(commandOnly.readiness?.blockers).toEqual(["active_panes"]);
    expect(commandOnly.readiness?.warnings).not.toContain("agent_status_may_be_less_detailed");

    const shellOnly = await planMove(snapshot([pane("shell", { cwd: process.cwd() })]), facts);
    expect(shellOnly.readiness).toEqual({
      blockers: [],
      warnings: ["scrollback_not_moved", "pane_history_controls_change", "herdr_plugins_unavailable"],
    });
  });
});

describe("an idle Agy the move would end", () => {
  const agyFacts: MoveFacts = { ...facts, inputEmpty: async (_id, agent) => agent === "agy" ? true : null, findResume: async (agent, id) => id === "listed" ? [agent, "--conversation", id] : null };
  it("reopens one bound to a conversation it can find, starts afresh one bound to none, and stops for one it cannot reopen", async () => {
    const plan = await planMove(snapshot([
      pane("found", { agent: "agy", agent_status: "idle", agent_session: { agent: "agy", kind: "id", source: "ovis:agy", value: "listed" } }),
      pane("none", { agent: "agy", agent_status: "idle" }),
      pane("lost", { agent: "agy", agent_status: "idle", agent_session: { agent: "agy", kind: "id", source: "ovis:agy", value: "not-listed" } }),
      pane("unread", { agent: "agy", agent_status: "idle", agent_session: { agent: "agy", kind: "id", source: "ovis:agy", value: "" } }),
    ]), agyFacts);
    const kinds = Object.fromEntries(plan.panes.map((each) => [each.pane_id, each.verdict.kind]));
    // its store names a conversation the history lookup does not list: ending it would start a new one and lose it
    expect(kinds["lost"]).toBe("needs_you");
    // one Ovis could not read: no id to reopen it by, so it is not taken for none
    expect(kinds["unread"]).toBe("needs_you");
    expect(kinds["none"]).toBe("fresh");
    expect(plan.ready).toBe(false);
  });
});

describe("an idle OmO the move would end", () => {
  const omoFacts: MoveFacts = { ...facts, inputEmpty: async (_id, agent) => agent === "omo" ? true : null, findResume: async (agent, id) => id === "listed" ? [agent, "--session-id", id] : null };
  const bound = (value: string) => ({ agent: "omo", kind: "id", source: "ovis:omo", value });
  it("reopens one on a session it can find, starts afresh one with none, and stops for one it cannot reopen or read", async () => {
    const plan = await planMove(snapshot([
      pane("found", { agent: "omo", agent_status: "idle", agent_session: bound("listed") }),
      pane("none", { agent: "omo", agent_status: "idle" }),
      pane("lost", { agent: "omo", agent_status: "idle", agent_session: bound("not-listed") }),
      pane("unread", { agent: "omo", agent_status: "idle", agent_session: bound("") }),
    ]), omoFacts);
    expect(Object.fromEntries(plan.panes.map((each) => [each.pane_id, each.verdict.kind]))).toEqual({ found: "resume", none: "fresh", lost: "needs_you", unread: "needs_you" });
    expect(plan.ready).toBe(false);
  });
});

it.each(["claude", "codex"])("holds %s with no trusted report even when its prompt appears empty", async agent => {
  const current = pane("p", { agent, agent_status: "idle" });
  const move = await planMove(snapshot([current]), { ...facts, inputEmpty: async () => true });
  expect(move.panes[0]?.verdict).toEqual({ kind: "needs_you", agent });
  expect(move.ready).toBe(false);
});
