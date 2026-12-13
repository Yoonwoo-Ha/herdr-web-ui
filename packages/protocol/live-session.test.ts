import { expect, it } from "bun:test";
import { OPENCODE_LAST_SEEN_SOURCE } from "./opencode-session.ts";
import { agentSessionKey, sameAgentSession, sessionBinding } from "./live-session.ts";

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
