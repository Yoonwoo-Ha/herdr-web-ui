import { spyOn } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { driverApprovals } from "../agents/agent-driver.ts";
import { ApprovalHub } from "../approvals/hub.ts";
import { relay } from "../approvals/relay.ts";
import * as herdr from "../herdr/client.ts";

export const command = "echo selected";

export function permissionHooks(root: string, pane: string, foregroundPid: number, pinned = false) {
  const dir = join(root, "h");
  const held = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  let count = 0;
  const open = () => new ApprovalHub(dir, driverApprovals, { onHeld: () => (++count === 1 ? held : second).resolve() });
  let approvals = open();
  approvals.launchArgs("claude", pane, [], "2.1.330");
  if (pinned) {
    approvals.stop();
    const saved = join(dir, "launches.json");
    const entries = JSON.parse(readFileSync(saved, "utf8")) as object[];
    writeFileSync(saved, JSON.stringify(entries.map(entry => ({ ...entry, pinned: "acceptEdits" }))));
    approvals = open();
    approvals.resume();
  }
  const file = readdirSync(dir).find(name => name.endsWith(".key"));
  if (!file) throw new Error("Claude launch did not install its hook");
  const key = readFileSync(join(dir, file), "utf8");
  const send = (event: object, pid = foregroundPid) => relay(approvals.address, key, JSON.stringify(event), pid);
  const ask = (session_id: string | undefined, pid = foregroundPid) => send({
    session_id, permission_mode: "default", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command },
  }, pid);
  return { approvals, held: held.promise, second: second.promise, ask, send };
}

export async function pauseRead(pane: string) {
  const info = await herdr.paneProcessInfo(pane);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  spyOn(herdr, "paneProcessInfo").mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return info;
  });
  return { started: started.promise, release: release.resolve };
}

export async function screenPermission(pane: string, changes: {
  initial?: string;
  duringRead?: () => Promise<void>;
  duringConfirm?: (screen: string) => string;
  duringLastScreen?: () => void;
  duringForeground?: (screen: string) => string;
} = {}) {
  let screen = changes.initial ?? `● Bash(touch made.txt)\n${"─".repeat(80)}\n Bash command\n   touch made.txt\n   Create the file\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel · Tab to amend\n`;
  const row = { ...await herdr.agentGet(pane), agent_status: "blocked" as const };
  spyOn(herdr, "sessionSnapshot").mockResolvedValue({ panes: [row], layouts: [], agents: [], tabs: [], workspaces: [], protocol: 1, version: "test" });
  const read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screen, pane_id: pane, tab_id: "tab", workspace_id: "work",
    revision: 1, truncated: false, source: "visible", format: "text" }));
  if (changes.duringRead) {
    const snapshot = await herdr.paneRead({ paneId: pane, source: "detection" });
    read.mockImplementationOnce(async () => {
      await changes.duringRead!();
      return snapshot;
    });
  }
  const writes: string[] = [];
  spyOn(herdr, "paneSendKeys").mockImplementation(async (_id, keys, _socket, guard, confirm) => {
    if (changes.duringConfirm) {
      const info = await herdr.paneProcessInfo(pane);
      spyOn(herdr, "paneProcessInfo").mockImplementationOnce(async () => {
        screen = changes.duringConfirm!(screen);
        return info;
      });
    }
    if (changes.duringForeground) {
      const info = await herdr.paneProcessInfo(pane);
      spyOn(herdr, "paneProcessInfo").mockImplementation(async () => {
        screen = changes.duringForeground!(screen);
        return info;
      });
    }
    if (changes.duringLastScreen) {
      const current = await herdr.paneRead({ paneId: pane, source: "detection" });
      read.mockImplementationOnce(async () => {
        changes.duringLastScreen!();
        return current;
      });
    }
    if ((!confirm || await confirm()) && (!guard || guard())) {
      writes.push(...keys);
      screen = "";
    }
  });
  return writes;
}
