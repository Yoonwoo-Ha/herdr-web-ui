import { expect, it } from "bun:test";
import type { ProcessInfo } from "../herdr/client.ts";
import { agentProcessInFront } from "./agent-process.ts";

const front = (group: number | null, ...foreground_processes: { pid: number; name: string; argv?: string[] }[]): ProcessInfo =>
  ({ pane_id: "p", shell_pid: 10, foreground_process_group_id: group, foreground_processes }) as ProcessInfo;
const child = { pid: 30, name: "sleep", argv: ["sleep", "1"] };

it("takes the agent's own program for the one a launch started, before the launcher around it", () => {
  const launcher = { pid: 20, name: "sh", argv: ["/bin/sh", "/home/me/bin/claude"] };
  expect(agentProcessInFront(front(20, launcher, { pid: 21, name: "claude", argv: ["claude"] }), "claude")?.pid).toBe(21);
  expect(agentProcessInFront(front(20, child, launcher), "claude")).toBeNull();
});

it("never takes the pane's shell, nor what its startup file runs", () => {
  const shell = { pid: 10, name: "zsh", argv: ["-zsh"] };
  expect(agentProcessInFront(front(10, shell), "claude")).toBeNull();
  expect(agentProcessInFront(front(10, shell, child), undefined)).toBeNull();
});
