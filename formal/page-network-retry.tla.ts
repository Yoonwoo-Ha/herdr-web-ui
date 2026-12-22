/**
 * Formal TLA-ts model of a failed PC page that opens its PC again when the network is back (`NetworkRetry`,
 * `apps/web/src/lib/relay/shellNetworkRetry.ts`).
 *
 * Imports and drives the production class directly, around one page of the hosted shell: an attempt that begins and ends,
 * a network that comes and goes, a page that is hidden and shown, and a person who presses Try again or leaves. Any attempt
 * may fail as one with no network does, however late it says so, one that had the network all along too (a relay that is down).
 *
 * Verifies:
 * - `noFailureOutlivesItsNetwork`: once every event was heard, a page in sight whose network came back since the attempt it
 *   shows the failure of began is not left on that failure.
 * - `oneTryForEachReturn`: the page never tries more often by itself than the network came back.
 * - `noTryUnseen`: it never tries while the page is hidden, or once the person left it.
 * - `noTryCutsAnother`: it never begins an attempt over one still under way.
 *
 * Bounds: 1 page, 2 returns of the network (3 with `--full`), 2 presses of Try again.
 *
 * Left out: a network that is back with no `online` event (a dead spot the browser does not notice), which Try again is
 * for; failures no network makes (a PC that is off, a refusal), which the page's own rule keeps out (`failedByNetwork`,
 * shellAccountOpen.test.tsx); and what an attempt does on its way, which `began` marks the start of.
 *
 * Traceability: `apps/web/src/lib/relay/shellNetworkRetry.ts`, `apps/web/src/lib/relay/shell.tsx`
 */
import { NetworkRetry } from "../apps/web/src/lib/relay/shellNetworkRetry.ts";
import { FULL } from "./bounds.ts";

const RETURNS = FULL ? 3 : 2;
const PRESSES = 2;

let network = true;
let shown = true;
let page: "trying" | "failed" | "open" | "left" = "trying";
/** the network came back since the page's last attempt began */
let backSince = false;
let returns = 0;
let presses = 0;
let tries = 0;
let unseen = false;
let over = false;

const retry = new NetworkRetry({
  failed: () => page === "failed",
  shown: () => shown,
  retry: () => {
    tries += 1;
    if (!shown || page === "left") unseen = true;
    if (page === "trying") over = true;
    attempt();
  },
});

function attempt(): void {
  page = "trying";
  backSince = false;
  retry.began();
}

export const networkGoes = (): void => {
  if (!network || returns >= RETURNS) return;
  network = false;
  backSince = false;
  retry.offline();
};

export const networkComesBack = (): void => {
  if (network) return;
  network = true;
  returns += 1;
  backSince = true;
  retry.online();
};

export const attemptFails = (): void => {
  if (page !== "trying") return;
  page = "failed";
  retry.step();
};

export const attemptOpens = (): void => {
  if (page === "trying" && network) page = "open";
};

export const hides = (): void => { shown = false; };
export const isShown = (): void => {
  if (shown) return;
  shown = true;
  retry.step();
};

export const pressesTryAgain = (): void => {
  if (page !== "failed" || !shown || presses >= PRESSES) return;
  presses += 1;
  attempt();
};

export const leaves = (): void => { page = "left"; };

export const noFailureOutlivesItsNetwork = (): boolean => !(page === "failed" && shown && network && backSince);
export const oneTryForEachReturn = (): boolean => tries <= returns;
export const noTryUnseen = (): boolean => !unseen;
export const noTryCutsAnother = (): boolean => !over;
