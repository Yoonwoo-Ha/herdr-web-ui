/**
 * Why an update failed, in words for the app. UpdateStatus.error is read by every device this PC lets in, a watch-only
 * one and a visitor included, so what goes there is chosen, never passed on: an error is said only in the words it was
 * given for the app (`shown`), which name no path, no address and no other server. Any other error stays on the PC's
 * console, and the app says that its step failed and where to look.
 */
import type { UpdateStep } from "../../../packages/protocol/update.ts";

export class ShownFailure extends Error {
  /** `message` is the console's */
  constructor(message: string, readonly shown = message) { super(message); }
}

export const WHERE_TO_LOOK = "Ovis's console or log on the PC says why.";

/** crates/ovis-launcher says the same (FAILED_START) */
export const FAILED_START = `The new bridge failed its startup health check. ${WHERE_TO_LOOK}`;

const STOPPED: Record<UpdateStep, string> = {
  download: "The update could not be downloaded.",
  dependencies: "The update's dependencies could not be installed.",
  typecheck: "The update did not pass its type check.",
  build: "The update could not be built.",
  restart: "The update could not be started.",
};

/** What the app says of an error with no words of its own, by the step it ended; none: the check for a release. */
export const stoppedAt = (step: UpdateStep | null | undefined): string => `${step ? STOPPED[step] : "Ovis could not check for updates."} ${WHERE_TO_LOOK}`;
