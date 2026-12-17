import type { SystemReport } from "../../../../packages/protocol/system.ts";
import { fetchSystem } from "./api.ts";
import { usePcPoll, type PcPollTiming } from "./pcPoll.ts";

/** asked again 5 s after each answer for a PC that is on screen; the server shares one reading between asks closer than 1.5 s */
const SYSTEM_TIMING: PcPollTiming = { pollMs: 5000, staleMs: 60_000 };

export interface SystemState {
  report: SystemReport | null;
  unavailable: boolean;
}

export function useSystemStats(machineId: string, enabled: boolean, retryKey: string): SystemState {
  const { answer, unavailable } = usePcPoll(fetchSystem, SYSTEM_TIMING, machineId, enabled, retryKey);
  return { report: answer, unavailable };
}
