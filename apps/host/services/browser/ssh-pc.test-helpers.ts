/**
 * A PC connected over SSH, for tests of its browser panels: a real MachineManager and BrowserPanels over an SSH
 * connection whose port forwards are stand-ins. They record what was opened, what still listens and what was closed.
 */
import { spyOn } from "bun:test";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import type { CompletionTracker } from "../../panes/completion.ts";
import { MachineManager } from "../machines/machines.ts";
import { SshConnection } from "../machines/ssh.ts";
import type { PushService } from "../notify/push-payload.ts";
import { BrowserPanels } from "./browser-panels.ts";

export const pane = (pane_id: string, tab_id: string, terminal_id: string): HerdrPane => ({ pane_id, tab_id, terminal_id, workspace_id: "w1", agent_status: "idle", focused: false, revision: 0 });
export const roster = (panes: HerdrPane[], herdr_lifetime: string | undefined = "life-1"): SessionSnapshot =>
  ({ agents: [], layouts: [], panes, protocol: 1, tabs: [], version: "test", workspaces: [], ...(herdr_lifetime === undefined ? {} : { herdr_lifetime }) });

/**
 * The PC `desk`, connected, with the pane `w1:p1` in the tab `w1:t1`. The nth forward it opens listens on local port
 * 30000 + n; `opened` and `closed` name the remote ports in order, `listening` the local ports still open. The next
 * forward asked for after `holdNext(until)` stays in the opening, asked for and not yet listening, until `until` resolves.
 */
export function sshPc(dir: string) {
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, async () => { throw new Error("local fixture offline"); });
  type Runtime = { machine: Machine; ssh?: SshConnection };
  const internals = manager as unknown as { machines: Map<string, Runtime>; runtime(machine: Machine): Runtime };
  const target = { destination: "fixture-pc" };
  const ssh = new SshConnection(target, dir);
  Object.assign(ssh, { master: { exitCode: null, signalCode: null, kill() {} } });
  const runtime = internals.runtime({ id: "desk", kind: "ssh", name: "Desk", target, enabled: true, state: "connected", snapshot: roster([pane("w1:p1", "w1:t1", "desk-a")], "desk-life"), error: null });
  runtime.ssh = ssh;
  internals.machines.set("desk", runtime);
  const listening = new Set<number>();
  const opened: number[] = [];
  const closed: number[] = [];
  let held: Promise<void> | undefined;
  const forward = spyOn(ssh, "forward").mockImplementation(async (remote) => {
    const until = held;
    held = undefined;
    await until;
    const local = 30_000 + opened.push(remote);
    listening.add(local);
    return { port: local, listening: () => listening.has(local), close: async () => { if (listening.delete(local)) closed.push(remote); } };
  });
  const panels = new BrowserPanels({
    stateDir: dir, machines: () => manager.list(),
    forward: (id, remotePort, bind, signal) => manager.forwardWebPort(id, remotePort, bind, 7317, signal, "panel"),
    release: (id, remotePort, bind) => manager.releaseWebPort(id, remotePort, bind),
  });
  return {
    panels, manager, listening, opened, closed,
    holdNext(until: Promise<void>): void { held = until; },
    async [Symbol.asyncDispose]() { await manager.stop(); forward.mockRestore(); },
  };
}
