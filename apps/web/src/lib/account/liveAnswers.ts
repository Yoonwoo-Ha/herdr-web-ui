import { useEffect, useReducer } from "react";
import type { AccountPcState } from "@ovis/sdk/host";
import { OFFLINE_AFTER_MS } from "./myPcs.ts";
import type { AccountPcAnswer } from "./useAccountPcs.ts";

/**
 * The account check's answers that are still live evidence: each for as long as this page's own answered finding of a PC
 * would be (pcSweep lets it lapse after OFFLINE_AFTER_MS), counted from when that answer arrived (`at`). Every answer has
 * its own time, the same word as the one before or not, and one older than that never comes back, also after the
 * account's list was away for a while.
 */
export function useLiveAnswers(answers: ReadonlyMap<string, AccountPcAnswer>): ReadonlyMap<string, AccountPcState> {
  const [, lapse] = useReducer((count: number) => count + 1, 0);
  const now = Date.now();
  const live = [...answers].filter(([, answer]) => now < answer.at + OFFLINE_AFTER_MS);
  const next = Math.min(...live.map(([, answer]) => answer.at + OFFLINE_AFTER_MS));
  useEffect(() => {
    if (next === Infinity) return;
    const timer = setTimeout(lapse, next - Date.now());
    return () => clearTimeout(timer);
  }, [next]);
  return new Map(live.map(([id, answer]) => [id, answer.state]));
}
