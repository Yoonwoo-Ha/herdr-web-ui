import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { paneProcessInfo, snapshotProcessInfo } from "../herdr/client.ts";
import { stoppedAgentJob } from "../panes/transcript-paths.ts";
import { openCodeNativeState, openCodePanePid, releaseOpenCodePane } from "../panes/opencode-native.ts";

/** Evidence belongs to the snapshot of one herdr, not the pane ID alone. */
export class StatusVerification {
  private readonly shells = new WeakSet<HerdrPane>();
  private readonly checkpoints = new WeakMap<HerdrPane, number>();

  async read(snapshot: { panes: HerdrPane[] }, checkpoint: number, current: () => boolean): Promise<void> {
    if (!current()) return;
    for (const pane of snapshot.panes) this.checkpoints.set(pane, checkpoint);
    // Windows reports only the shell even while its agent runs; it supplies no foreground proof.
    if (process.platform !== "win32") {
      const verified = new Set(openCodeNativeState().panes);
      // `exec opencode` keeps the shell's pid, but not its process identity.
      const shell = /(?:^|\/)-?(?:sh|bash|dash|zsh|fish|ksh|mksh|csh|tcsh|ash|nu)$/u;
      const shellAlone = (info: Awaited<ReturnType<typeof paneProcessInfo>>): info is NonNullable<typeof info> & { shell_pid: number } => {
        const front = info?.foreground_processes?.[0];
        return info?.shell_pid != null && info.foreground_processes?.length === 1 && front?.pid === info.shell_pid
          && shell.test(front.name) && shell.test(front.argv?.[0] ?? front.argv0 ?? front.name);
      };
      await Promise.all(snapshot.panes.map(async (pane) => {
        if (!current() || !verified.has(pane.pane_id) || (pane.agent ? pane.agent !== "opencode" : pane.agent_status !== "unknown")) return;
        const info = snapshotProcessInfo(pane) ?? await paneProcessInfo(pane.pane_id).catch(() => undefined);
        // OpenCode stopped with Ctrl+Z leaves the shell alone in front too, and herdr's label stays: it has not left.
        if (!current() || !shellAlone(info) || await stoppedAgentJob(info.shell_pid, "opencode", { pid: openCodePanePid(pane.pane_id) })) return;
        if (!current()) return;
        const again = await paneProcessInfo(pane.pane_id).catch(() => undefined);
        if (current() && shellAlone(again) && again.shell_pid === info.shell_pid) this.shells.add(pane);
      }));
    }
  }

  reconcile(panes: readonly HerdrPane[]): void {
    const verified = new Set(openCodeNativeState().panes);
    // herdr can keep calling a pane OpenCode after it left (0.9.3 on a loaded host): the shell alone in front says it did
    for (const pane of panes) {
      if (!verified.has(pane.pane_id)) continue;
      const left = pane.agent === "opencode" ? this.shells.has(pane) : pane.agent || pane.agent_status !== "unknown" || this.shells.has(pane);
      if (left) releaseOpenCodePane(pane.pane_id, this.checkpoints.get(pane));
    }
  }
}
