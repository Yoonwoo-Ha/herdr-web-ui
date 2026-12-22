import { expect, it } from "bun:test";
import type { ProcessInfo } from "../herdr/client.ts";
import { launchedInFront } from "./agent-process.ts";

const front = (group: number | null, ...foreground_processes: { pid: number; name: string; argv?: string[] }[]): ProcessInfo =>
  ({ pane_id: "p", shell_pid: 10, foreground_process_group_id: group, foreground_processes }) as ProcessInfo;
const child = { pid: 30, name: "sleep", argv: ["sleep", "1"] };

it("takes the agent's own program for the one a launch started, before the launcher around it", () => {
  const launcher = { pid: 20, name: "sh", argv: ["/bin/sh", "/home/me/bin/claude"] };
  expect(launchedInFront(front(20, launcher, { pid: 21, name: "claude", argv: ["claude"] }), "claude").agent).toBe(21);
  // a launcher of the person's own that names no agent's program: the job it runs in, not what it runs at the moment
  expect(launchedInFront(front(20, child, launcher), "claude")).toEqual({ agent: null, job: 20 });
  expect(launchedInFront(front(null, launcher, child), "claude")).toEqual({ agent: null, job: 20 });
});

it("never takes the pane's shell, nor what its startup file runs", () => {
  const shell = { pid: 10, name: "zsh", argv: ["-zsh"] };
  expect(launchedInFront(front(10, shell), "claude")).toEqual({ agent: null, job: null });
  expect(launchedInFront(front(10, shell, child), undefined)).toEqual({ agent: null, job: null });
});
