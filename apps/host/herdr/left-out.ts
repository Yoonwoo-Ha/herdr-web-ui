import type { SessionSnapshot } from "../../../packages/protocol/runtime-api.ts";

let isLeftOut: ((name: string, panes: readonly string[]) => boolean) | null = null;
/** Has the workspaces of which `which` says so stand nowhere in today's Ovis: that of Collie, whom only the new screens show. */
export function leaveOut(which: typeof isLeftOut): void { isLeftOut = which; }

/** `snapshot` without them, and without all that is in them. */
export function withoutLeftOut(snapshot: SessionSnapshot): SessionSnapshot {
  const { workspaces, panes, focused_workspace_id: focused } = snapshot, which = isLeftOut;
  if (!which) return snapshot;
  const out = new Set(workspaces.filter(({ workspace_id: id, label }) => which(label, panes.flatMap((pane) => pane.workspace_id === id ? [pane.pane_id] : []))).map(({ workspace_id }) => workspace_id));
  if (out.size === 0) return snapshot;
  const left = <One extends { workspace_id: string }>(all: readonly One[]): One[] => all.filter(({ workspace_id }) => !out.has(workspace_id));
  return {
    ...snapshot, workspaces: left(workspaces), panes: left(panes), tabs: left(snapshot.tabs), layouts: left(snapshot.layouts), agents: left(snapshot.agents),
    ...focused && out.has(focused) ? { focused_workspace_id: null, focused_tab_id: null, focused_pane_id: null } : {},
  };
}
