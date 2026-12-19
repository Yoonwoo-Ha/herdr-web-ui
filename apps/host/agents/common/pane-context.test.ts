import { expect, it } from "bun:test";
import { resolveAgent } from "./pane-context.ts";

const session = (agent: string) => ({ agent, kind: "id", source: `herdr:${agent}`, value: "s1" }) as const;

// herdr labels a pane `agent` when its OSC 7501 report names no app it knows (herdr 3e31b84, 275f864)
it("reads herdr's generic agent label as no label: the foreground process or the reported session names the agent", () => {
  expect(resolveAgent({ agent: "agent" }, { omo: null, foregroundAgent: "codex" }).agent).toBe("codex");
  expect(resolveAgent({ agent: "agent", agent_session: session("claude") }).agent).toBe("claude");
  expect(resolveAgent({ agent: "agent", agent_session: session("claude") }, { omo: null, foregroundAgent: "pi" }).agent).toBe("pi");
  expect(resolveAgent({ agent: "agent" }, { omo: {} }).agent).toBe("omo");
});

it("keeps the generic label when nothing else names the agent", () => {
  expect(resolveAgent({ agent: "agent" }).agent).toBe("agent");
  expect(resolveAgent({ agent: "agent", agent_session: null }, { omo: null }).agent).toBe("agent");
});

it("keeps a named label ahead of the foreground process and the session", () => {
  expect(resolveAgent({ agent: "claude", agent_session: session("codex") }, { omo: null, foregroundAgent: "codex" }).agent).toBe("claude");
  expect(resolveAgent({ agent: "gentle-shell" }).agent).toBe("pi");
  expect(resolveAgent({ agent: null, agent_session: session("codex") }).agent).toBe("codex");
  expect(resolveAgent({}).agent).toBeNull();
});
