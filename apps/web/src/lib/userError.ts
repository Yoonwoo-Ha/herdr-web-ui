import { DISK_FULL, NO_PERMISSION } from "../../../../packages/protocol/failure-causes.ts";
import { ApiError } from "@ovis/sdk/host";
import { t, type Translate } from "./i18n.ts";

export interface UserError {
  message: string;
  detail: string | null;
}

export type FailureKind = "signed-out" | "gone" | "changed" | "slow" | "busy" | "unreachable" | "refused" | "unknown";

export interface UserFailure {
  kind: FailureKind;
  cause: string | null;
  advice: string | null;
  detail: string | null;
}

/** What fetch rejects with when the request never got an answer: Chrome, Firefox and Safari words. */
const NETWORK_FAILURE = /failed to fetch|networkerror|network request failed|load failed/i;

const NAMED_CAUSES: ReadonlyArray<[RegExp, () => string]> = [
  [DISK_FULL, () => t("PC disk is full")],
  [NO_PERMISSION, () => t("No permission on the PC")],
];

const SENTENCE_BY_CODE: Readonly<Record<string, (t: Translate) => string>> = {
  collie_exists: (t) => t("This project already has a Collie. Press the project to see it."),
  // a folder of the PC: a create request's `cwd`, or where a new folder was asked for
  permission_denied: (t) => t("This folder cannot be opened."),
  preferences_unwritable: (t) => t("The server cannot save settings: check that its state folder is writable."),
};

const HERDR_AWAY = /cannot reach herdr/i;

function kindOf(cause: unknown): FailureKind {
  if (cause instanceof ApiError) {
    if (cause.status === 401 || cause.status === 403) return "signed-out";
    if (cause.status === 404) return "gone";
    if (cause.status === 409) return "changed";
    if (cause.status === 408 || cause.status === 504) return "slow";
    // the server asked for the read to be repeated soon (a transcript or store changing as it was read)
    if (cause.status === 503 && cause.code === "conversation_read_pending") return "busy";
    if (cause.status >= 500) return "refused";
    return "unknown";
  }
  if (cause instanceof Error && (cause.name === "AbortError" || cause.name === "TimeoutError")) return "slow";
  if (cause instanceof TypeError && NETWORK_FAILURE.test(cause.message)) return "unreachable";
  return "unknown";
}

function ownWords(cause: unknown): string {
  return cause instanceof ApiError ? cause.detail : cause instanceof Error ? cause.message : String(cause);
}

const SENTENCE: Record<FailureKind, () => string> = {
  "signed-out": () => t("This browser is not signed in to this PC any more. Pair it again in Settings → PCs & devices."),
  gone: () => t("That item no longer exists on the PC. Refresh and try again."),
  changed: () => t("It changed on the PC while you were acting. Check it and try again."),
  slow: () => t("The PC took too long to answer. Try again."),
  busy: () => t("The PC couldn't read it just now. Try again in a moment."),
  unreachable: () => t("Can't reach the PC. Check your connection, then try again."),
  refused: () => t("The PC could not do that. Try again; if it keeps failing, restart Ovis on the PC."),
  unknown: () => t("Something went wrong. Try again."),
};

const CAUSE: Record<FailureKind, (() => string) | null> = {
  "signed-out": () => t("Not signed in to this PC"),
  gone: () => t("It no longer exists on the PC"),
  changed: () => t("It changed on the PC"),
  slow: () => t("The PC took too long"),
  busy: null,
  unreachable: () => t("Can't reach the PC"),
  refused: null,
  unknown: null,
};

const ADVICE: Record<FailureKind, (() => string) | null> = {
  "signed-out": () => t("Pair it again in Settings → PCs & devices."),
  gone: () => t("Refresh and try again."),
  changed: () => t("Check it and try again."),
  slow: null,
  busy: () => t("Try again in a moment."),
  unreachable: () => t("Check your connection, then try again."),
  refused: () => t("Try again; if it keeps failing, restart Ovis on the PC."),
  unknown: null,
};

/** The app's own sentence for the server's code; null for a code that has none. */
function codedSentence(cause: unknown, translateIn: Translate): string | null {
  return cause instanceof ApiError && cause.code !== null && Object.hasOwn(SENTENCE_BY_CODE, cause.code) ? SENTENCE_BY_CODE[cause.code]!(translateIn) : null;
}

/** What a one-line notice names as the reason: the app's sentence for the server's code, in the notice's own language, else the failure's own words. */
export function saidReason(cause: unknown, translateIn: Translate): string {
  return codedSentence(cause, translateIn) ?? ownWords(cause);
}

export function userErrorMessage(cause: unknown): UserError {
  const message = codedSentence(cause, t) ?? SENTENCE[kindOf(cause)]();
  const original = ownWords(cause);
  return { message, detail: original.trim() === "" || original === message ? null : original };
}

export function saysHerdrAway(words: string): boolean {
  return HERDR_AWAY.test(words);
}

export function machineErrorText(words: string, translateIn: Translate): string {
  const t = translateIn;
  const known: ReadonlyArray<[string, string]> = [
    ["That PC removed this PC's access. Add it again with a new pairing link.", t("That PC removed this PC's access. Add it again with a new pairing link.")],
    ["That PC no longer accepts this one. Remove it here and add it again with a new code from that PC.", t("That PC no longer accepts this one. Remove it here and add it again with a new code from that PC.")],
    ["The other PC's answer was larger than this app accepts", t("The other PC's answer was larger than this app accepts")],
    ["The other PC's answer could not be read", t("The other PC's answer could not be read")],
  ];
  return known.reduce((text, [english, local]) => text.replaceAll(english, local), words);
}

export function userFailure(cause: unknown): UserFailure {
  const kind = kindOf(cause);
  const original = ownWords(cause).trim();
  const named = NAMED_CAUSES.find(([pattern]) => pattern.test(original))?.[1];
  return { kind, cause: named?.() ?? CAUSE[kind]?.() ?? null, advice: ADVICE[kind]?.() ?? null, detail: original === "" ? null : original };
}

export function offersRetry(failure: UserFailure): boolean {
  return failure.cause === null || failure.kind === "slow";
}

const FAILURE_REASON_MAX = 160;
const LINE_BREAK_RE = /\r\n|[\r\n\u0085\u2028\u2029]/;

function singleLineReason(detail: string): string | null {
  const first = detail.split(LINE_BREAK_RE).map((line) => line.trim()).find((line) => line.length > 0) ?? "";
  if (first === "") return null;
  if (first.length <= FAILURE_REASON_MAX) return first;
  let cut = first.slice(0, FAILURE_REASON_MAX);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/** A failed upload: as `userFailure`, but an answer with no body words and no known status cause names its HTTP status. */
export function uploadFailure(cause: unknown): UserFailure {
  if (cause instanceof ApiError && cause.fromStatusText) {
    const kind = kindOf(cause);
    const statusCause = CAUSE[kind]?.() ?? null;
    return {
      kind,
      cause: statusCause,
      advice: ADVICE[kind]?.() ?? null,
      detail: statusCause === null ? `HTTP ${cause.status}` : null,
    };
  }
  const failure = userFailure(cause);
  return failure.cause === null && failure.detail === null && cause instanceof ApiError
    ? { ...failure, detail: `HTTP ${cause.status}` }
    : failure;
}

/** What a one-line failure says after its subject: the plain cause, or else a compact single-line summary of the error's words. */
export function failureReason(failure: UserFailure): string | null {
  return failure.cause ?? (failure.detail === null ? null : singleLineReason(failure.detail));
}
