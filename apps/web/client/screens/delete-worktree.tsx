import { useState } from "react";
import type { Workspace } from "../../../../packages/wire/v1.ts";
import { change } from "../layout.ts";
import { useNeedsList } from "../list-live.ts";
import type { PcView } from "../pc.ts";
import { panesOf } from "../pcs.ts";
import { Sure } from "../sure.tsx";
import { words } from "./menu-words.ts";

/** Asks, and deletes the checkout a workspace is on. One with changes in it is refused, and only then can be deleted all the same. */
export function DeleteWorktree({ pc, workspace, onClose }: { pc: PcView; workspace: Workspace; onClose: () => void }) {
  useNeedsList(true);
  // what somebody was asked about is what goes, whatever becomes of the workspace meanwhile
  const [{ id, name, checkout: folder = "" }] = useState(workspace), [sent, setSent] = useState(false), [dirty, setDirty] = useState(false), [failed, setFailed] = useState<string | null>(null), [waits, setWaits] = useState(false);
  const agents = panesOf(pc, workspace).filter(({ agent }) => agent).length;
  const remove = async (): Promise<void> => {
    if (sent) return;
    setSent(true);
    setFailed(null);
    const outcome = await change(pc.address, { do: "delete_worktree", workspace: id, folder, ...dirty && { force: true } });
    if ("pane" in outcome) return onClose();
    if ("code" in outcome && outcome.code === "dirty") {
      setDirty(true);
      // the second click of a double one is no answer to what the button says now
      setWaits(true);
      setTimeout(() => setWaits(false), 1_000);
    }
    setFailed("unsure" in outcome ? words.maybeDeleted : outcome.code === "dirty" ? words.hasChanges : outcome.failed);
    setSent(false);
  };
  return <Sure title={words.deleteWhat(name)} text={[words.deletes(folder), agents > 0 && words.endsAgents(agents)].filter(Boolean).join(" ")} said={failed} yes={sent ? words.deleting : dirty ? words.deleteAnyway : words.delete} busy={sent || waits} act={() => void remove()} onClose={onClose} />;
}
