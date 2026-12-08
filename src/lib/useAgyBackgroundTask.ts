import { useEffect, useState } from "react";
import { fetchPaneOmoActivity } from "./api.ts";

/**
 * The title of a background task an Agy pane runs while it works, for its queued rows (PendingMessages): Agy holds what
 * is queued until its turn and the background work it waits on end, and only Send now delivers it at once. Read again
 * as the pane's count of running tasks changes; null while nothing is queued, or the list names no running task.
 */
export function useAgyBackgroundTask(paneId: string | null, machineId: string, agent: string | null | undefined, working: boolean, running: number, queued: boolean): string | null {
  const wanted = paneId !== null && agent === "agy" && working && running > 0 && queued;
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    setTitle(null);
    if (!wanted || paneId === null) return;
    let live = true;
    fetchPaneOmoActivity(paneId, machineId).then(({ tasks }) => {
      if (live) setTitle(tasks.find((task) => task.status === "running")?.title ?? null);
    }, () => { if (live) setTitle(null); });
    return () => { live = false; };
  }, [wanted, paneId, machineId, running]);
  return wanted ? title : null;
}
