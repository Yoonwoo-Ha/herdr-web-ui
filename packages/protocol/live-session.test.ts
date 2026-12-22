import { expect, it } from "bun:test";
import { OPENCODE_LAST_SEEN_SOURCE } from "./opencode-session.ts";
import { agentSessionKey, boundConversation, sameAgentSession, sameBoundSession, samePaneSession, sessionBinding } from "./live-session.ts";

const session = { agent: "claude", kind: "id", source: "herdr:claude", value: "s" };
const pane = { terminal_id: "term", pane_id: "p", agent: "claude", agent_session: session };

it("compares reported sessions by their fields even across differently serialized machine snapshots", () => {
  expect(sameAgentSession(session, { value: "s", source: "herdr:claude", kind: "id", agent: "claude" })).toBe(true);
  expect(sameAgentSession(null, undefined)).toBe(true);
  expect(agentSessionKey({ ...session, source: "herdr", value: "claude:s" })).not.toBe(agentSessionKey(session));
  for (const change of [{ source: "other" }, { agent: "pi" }, { kind: "path" }, { value: "new" }]) {
    expect(sameAgentSession(session, { ...session, ...change })).toBe(false);
  }
});

it("keeps pane, terminal, agent session, and runtime lifetime distinct", () => {
  const binding = sessionBinding(pane, "original");
  expect(binding).toBeTruthy();
  expect(sessionBinding(pane)).toBeNull();
  expect(sessionBinding({ ...pane, agent_session: null }, "original")).toBeNull();
  expect(sessionBinding({ ...pane, agent: "omo" }, "original")).toBeNull();
  expect(sessionBinding({ ...pane, agent_session: { ...session, source: OPENCODE_LAST_SEEN_SOURCE } }, "original")).toBeNull();
  expect(sessionBinding(pane, "replacement")).not.toBe(binding);
  for (const change of [{ pane_id: "another" }, { terminal_id: "another" }, { agent: "other" }, { agent_session: null }]) {
    expect(sessionBinding({ ...pane, ...change }, "original")).not.toBe(binding);
  }
});

it("keeps the wire keys of sessions without a selection unchanged", () => {
  const key = '["claude","id","herdr:claude","s"]';
  expect(agentSessionKey(session)).toBe(key);
  expect(sessionBinding(pane, "original")).toBe(JSON.stringify(["original", "p", JSON.stringify(["term", "claude", key])]));
});

it("invalidates a pane and its target when Codex selects the same thread again", () => {
  const selected = (value: string, selection: string) => ({
    ...pane, agent: "codex", workspace_id: "w", tab_id: "t", revision: 1, agent_status: "idle", focused: false,
    agent_session: { agent: "codex", kind: "id", source: "ovis:codex", value, selection },
  });
  const first = selected("thread-a", "one");
  const next = selected("thread-b", "two");
  const again = selected("thread-a", "three");
  expect(samePaneSession(first, selected("thread-a", "one"))).toBe(true);
  expect(samePaneSession(first, again)).toBe(false);
  expect(sameAgentSession(first.agent_session, again.agent_session)).toBe(false);
  const targets = [first, next, again].map(row => sessionBinding(row, "original"));
  expect(targets).not.toContain(null);
  expect(new Set(targets).size).toBe(3);
});

it("refuses a host selection that does not identify a Codex thread", () => {
  const codex = { agent: "codex", kind: "id", source: "ovis:codex", value: "thread" };
  for (const change of [{}, { selection: "" }, { selection: "bad token" }, { selection: "one", value: " " },
    { selection: "one", kind: "path" }, { selection: "one", agent: "claude" }]) {
    const reported = { ...codex, ...change };
    expect(sessionBinding({ ...pane, agent: reported.agent, agent_session: reported }, "original")).toBeNull();
  }
});

it("knows a Claude or Codex session again under a new selection, and no other session, pane, runtime or Pi branch", () => {
  const bound = (agent: string, value: string, selection: string, { pane = "p", terminal = "t", lifetime = "r" } = {}) => sessionBinding({
    pane_id: pane, terminal_id: terminal, agent, agent_session: { agent, kind: "id", source: `ovis:${agent}`, value, selection },
  }, lifetime)!;
  for (const agent of ["claude", "codex"]) {
    const first = bound(agent, "one", "a");
    expect(sameBoundSession(first, first)).toBe(true);
    expect(sameBoundSession(first, bound(agent, "one", "b"))).toBe(true);
    expect(sameBoundSession(first, bound(agent, "two", "a"))).toBe(false);
    for (const place of [{ pane: "q" }, { terminal: "u" }, { lifetime: "s" }]) expect(sameBoundSession(first, bound(agent, "one", "a", place))).toBe(false);
  }
  expect(sameBoundSession(bound("claude", "one", "a"), bound("codex", "one", "a"))).toBe(false);
  expect(sameBoundSession(bound("pi", "one", "a"), bound("pi", "one", "b"))).toBe(false);
  for (const odd of ["", "null", "[]", "no json"]) expect(sameBoundSession(odd, odd)).toBe(false);
});

it("names the same conversation across a moved pane, a new host's selection and another reporter, and no other one", () => {
  const bound = (agent: string, value: string, selection: string, paneId = "p", terminal = "term") => boundConversation(sessionBinding({ pane_id: paneId, terminal_id: terminal, agent,
    agent_session: { agent, kind: "id", source: `ovis:${agent}`, value, selection } }, "original")!);
  const asked = bound("claude", "talk-1", "one");
  expect(bound("claude", "talk-1", "two", "moved")).toBe(asked);
  for (const other of [bound("claude", "talk-2", "one"), bound("codex", "talk-1", "one"), bound("claude", "talk-1", "one", "p", "other")]) expect(other).not.toBe(asked);
  expect(boundConversation(sessionBinding({ ...pane, agent: "codex", agent_session: { agent: "codex", kind: "id", source: "herdr:codex", value: "thread" } }, "original")!))
    .toBe(bound("codex", "thread", "thread"));
  // one Pi file holds every branch
  expect(bound("pi", "file", "branch-1")).not.toBe(bound("pi", "file", "branch-2"));
});
