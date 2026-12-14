/**
 * Browser scripts whose pass on the lane's second run still counts as a pass, each until its end
 * date (inclusive, UTC) and with an issue about it. Any other script that fails and
 * then passes when run again fails the lane (scripts/ci-browser-parallel.ts). An entry ends at most
 * QUARANTINE_MAX_DAYS ahead; once a script has stopped flaking, its entry goes.
 */
export interface QuarantineEntry {
  readonly until: string;
  readonly issue: number;
}

export const QUARANTINE_MAX_DAYS = 30;

export const QUARANTINE: Readonly<Record<string, QuarantineEntry>> = {
  // waits on #4131's design change, owned by another lane
  "scripts/pane-mute-part1-demo-regression.ts": { until: "2026-12-19", issue: 4131 },
  "scripts/pane-mute-part2-demo-regression.ts": { until: "2026-12-19", issue: 4131 },
  // #4357's reopened page that never showed .conn-live was stuck on "Loading Ovis": the service worker answered its
  // module preload, which was aborted (#4777); the relay panel's contexts now block the worker. The entry stays for the
  // script's other first-attempt failure on main since 2026-11-22: the relay's "Online." wait after Add this PC
  // (relay-panel-regression.ts, 7 runs). Its relay tab bar check (connect-dialog-scroll-regression.ts, 3 runs) raced
  // the account service's real provider list, now a fixture
  "scripts/ui-access-regression.ts": { until: "2026-12-20", issue: 4026 },
};
