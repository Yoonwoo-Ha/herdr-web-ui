/**
 * The account service's refusal and how long one holds this PC back. This file loads nothing, so that a model
 * (formal/account-move.tla.ts) can run the code that reads them.
 */

/** The account service refused a PC route: its status and error code, when it named one. */
export class AccountServiceRefusal extends Error {
  /**
   * `retryAfter`: the seconds the service asks to wait (its `retry-after`), or null when it names none. `accountGone`: the
   * account named no longer exists (deleted, or folded into another), which a `not_listed` says apart from a removal.
   */
  constructor(readonly status: number, readonly code: string | null, readonly path: string, readonly retryAfter: number | null = null, readonly accountGone = false) {
    super(`The account service answered ${status} to ${path}`);
    this.name = "AccountServiceRefusal";
  }
}

export const MAILBOX_PULL_MS = 5 * 60_000;
/**
 * The longest wait a 429 or 503 of the account service holds this PC's reads back, whatever its `Retry-After` names: one
 * answer never shuts QR adds, sign-ins or the periodic pull (and the removals it brings) for long.
 */
export const SERVICE_RETRY_MAX_MS = 60_000;
