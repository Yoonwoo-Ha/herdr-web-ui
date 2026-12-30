import type { Updates } from "./updates.ts";

/** The last release without these screens. What is built from main says it is this one too, so a PC that runs it is asked. */
export const WITHOUT = [0, 5, 19] as const;

/** Whether a PC can be seen in these screens once it runs the release `version`. An update to one that is older than that would start its Ovis anew for nothing. */
export function hasScreens(version: string | null | undefined): boolean {
  const parts = /^(\d+)\.(\d+)\.(\d+)(?:-|$)/.exec(version ?? "")?.slice(1).map(Number);
  if (!parts) return false;
  const at = WITHOUT.findIndex((part, index) => parts[index] !== part);
  return at !== -1 && parts[at]! > WITHOUT[at]!;
}

/** The release that a PC offers, takes from here and is seen with; null where there is none. */
export function renewsTo(told: Updates | null): string | null {
  return told?.managed && told.available && !told.blocked_reason && told.revision_bound_install && hasScreens(told.latest_version) ? told.latest_revision : null;
}
