import { useState } from "react";
import type { Workspace } from "../../../../packages/wire/v1.ts";
import { change } from "../layout.ts";
import { useNeedsList } from "../list-live.ts";
import { lockedBy } from "../locks.ts";
import type { PcView } from "../pc.ts";
import { panesOf } from "../pcs.ts";
import { runOf } from "../run.ts";
import { Sure } from "../sure.tsx";
import { t } from "../words.ts";
import { words } from "./menu-words.ts";
import type { Layout } from "./tabs.tsx";

/** Asks, and ends all that runs in a workspace, after that in those of its worktrees `under` it. So many of them `stays` open without it. */
export function CloseWorkspace({ pc, workspace, layout, under, stays, onClose }: { pc: PcView; workspace: Workspace; layout: Layout; under: readonly Workspace[]; stays: number; onClose: () => void }) {
  useNeedsList(true);
  const [sent, setSent] = useState(false), [failed, setFailed] = useState<string | null>(null);
  const all = [...under, workspace], ends = all.flatMap((one) => panesOf(pc, one));
  const close = async (): Promise<void> => {
    if (sent) return;
    // somebody may have locked one since: then none of them goes
    const locked = lockedBy(pc.address, ...all.map(({ id }) => ({ do: "close_workspace" as const, workspace: id })));
    if (locked) return setFailed(t.isLocked(locked.title));
    setSent(true);
    setFailed(null);
    // those of the worktrees first: the PC keeps one that would take others with it unasked
    for (const { id } of all) {
      const outcome = await change(pc.address, { do: "close_workspace", workspace: id, repo: under.length > 0 ? workspace.repo?.id : undefined, run: runOf(pc) });
      if ("pane" in outcome) continue;
      setFailed("failed" in outcome ? outcome.failed : words.maybeClosed);
      return setSent(false);
    }
    onClose();
  };
  return <Sure title={t.closeWhat(workspace.name, "workspace")} text={[failed, under.length > 0 && words.withWorktrees(under.length), stays > 0 && words.withoutWorktrees(stays), words.closesAll(ends.length), layout.unsent(ends.map(({ id }) => id))].filter(Boolean).join(" ")} yes={sent ? words.closing : under.length > 0 ? words.closeGroup : t.closeWorkspace} busy={sent} act={() => void close()} onClose={onClose} />;
}
