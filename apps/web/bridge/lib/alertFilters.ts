/**
 * Kept in a key of its own, as the hidden PCs are (apps/web/src/lib/hiddenMachines.ts), never in ovis:settings: a
 * tab still on an older version rewrites that record whole and would erase a field it does not know.
 * A PC is named by its relay ID where it has one, else its name, never its roster id (packages/protocol/machines.ts
 * pcAlertKey): every PC calls itself `local`, and the phone app subscribes to each PC on its own, so
 * the key has to be one the PC's own server knows as well as every roster that lists it.
 */

import { parseAlertPcs, type AlertPrefs } from "../../../../packages/protocol/notify-policy.ts";
import { createKept } from "./kept.ts";

export const ALERT_FILTERS_KEY = "ovis:alert-filters";

export interface AlertFilters {
  permission?: boolean | undefined;
  error?: boolean | undefined;
  workers?: boolean | undefined;
  pcsOff: string[];
}

export function parseAlertFilters(raw: string | null): AlertFilters {
  let value: unknown;
  try { value = raw === null ? {} : JSON.parse(raw); } catch { return { pcsOff: [] }; }
  const record = typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return {
    ...(typeof record["permission"] === "boolean" ? { permission: record["permission"] } : {}),
    ...(typeof record["error"] === "boolean" ? { error: record["error"] } : {}),
    ...(typeof record["workers"] === "boolean" ? { workers: record["workers"] } : {}),
    pcsOff: parseAlertPcs(record["pcsOff"]),
  };
}

const keptAlertFilters = createKept(ALERT_FILTERS_KEY, parseAlertFilters);

export function readAlertFilters(): AlertFilters {
  return keptAlertFilters.read();
}

export function withAlertFilters(prefs: AlertPrefs, filters: AlertFilters): AlertPrefs {
  return {
    ...prefs,
    ...(filters.permission === undefined ? {} : { permission: filters.permission }),
    // always said: to a PC on a version before errors alerted by default, none means off
    error: filters.error ?? true,
    ...(filters.workers === undefined ? {} : { workers: filters.workers }),
    ...(filters.pcsOff.length > 0 ? { pcs_off: filters.pcsOff } : {}),
  };
}
