import { useCallback, useEffect, useState } from "react";

export interface RenameRequest { machineId: string; paneId: string }

export function useRenameRequest(selectedMachineId: string, selectedPaneId: string | null) {
  const [renameRequest, setRenameRequest] = useState<RenameRequest | null>(null);
  // a new selection drops a request for another pane; one asked for the pane being selected (a sidebar row's menu
  // selects its pane and asks in the same step) is kept for that pane's tab row
  useEffect(() => setRenameRequest((held) => held !== null && held.machineId === selectedMachineId && held.paneId === selectedPaneId ? held : null), [selectedMachineId, selectedPaneId]);
  const requestRename = useCallback((machineId: string, paneId: string) => setRenameRequest({ machineId, paneId }), []);
  const clearRenameRequest = useCallback(() => setRenameRequest(null), []);
  return { renameRequest, requestRename, clearRenameRequest };
}
