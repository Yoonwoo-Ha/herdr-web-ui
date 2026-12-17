import { useCallback, useEffect, useState } from "react";
import type { TabCloseScope } from "./tabBulkClose.ts";

/** `scope`: a close asked for several tabs, counted from the pane's tab; absent for that tab alone and for a rename */
export interface RenameRequest { machineId: string; paneId: string; scope?: TabCloseScope }

export function useRenameRequest(selectedMachineId: string, selectedPaneId: string | null) {
  const [renameRequest, setRenameRequest] = useState<RenameRequest | null>(null);
  // a new selection drops a request for another pane; one asked for the pane being selected (a sidebar row's menu
  // selects its pane and asks in the same step) is kept for that pane's tab row
  useEffect(() => setRenameRequest((held) => held !== null && held.machineId === selectedMachineId && held.paneId === selectedPaneId ? held : null), [selectedMachineId, selectedPaneId]);
  const requestRename = useCallback((machineId: string, paneId: string, scope?: TabCloseScope) => setRenameRequest(scope === undefined ? { machineId, paneId } : { machineId, paneId, scope }), []);
  const clearRenameRequest = useCallback(() => setRenameRequest(null), []);
  return { renameRequest, requestRename, clearRenameRequest };
}
