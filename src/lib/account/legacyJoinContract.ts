import type { RemotePairingRequest } from "../../../shared/protocol.ts";
import type { AccountService, Admission } from "./service.ts";
import { vouchedPcName, type MemberPcEvidence } from "./vouched-pc.ts";

/** The account service saw no device of this account ask to join at this PC with that key. */
export class UnverifiedJoinError extends Error {
  readonly code = "unverified_device";
  constructor() {
    super("Could not verify this device");
    this.name = "UnverifiedJoinError";
  }
}

/** The device asking changed what it says (or where it asks from) after the approval card was drawn. */
export class AdmissionChangedError extends Error {
  constructor() {
    super("The device asked again with other details");
    this.name = "AdmissionChangedError";
  }
}

const sameAdmission = (a: Admission, b: Admission): boolean => a.key === b.key && a.server_id === b.server_id
  && a.at === b.at && a.label === b.label && a.os === b.os && a.country === b.country && a.city === b.city;

const tieKey = (admission: Admission): string => [admission.label, admission.os, admission.country, admission.city].join("\u0000");

/** An admission counts for this long after the device rang (docs/account.md, "Joining through the account"). */
export const ADMISSION_MS = 10 * 60_000;

/** Only the old server's PC-to-PC contract exercises this; the app offers no member approval. */
export async function approveJoin(options: {
  request: RemotePairingRequest; digits?: string | undefined; through: string; service: AccountService;
  pc?: MemberPcEvidence; shownPc?: string | null;
  decide: (decision: "approve" | "decline", digits?: string) => Promise<void>;
  admit: (admission: Admission) => Promise<unknown>; now?: () => number;
  shown?: Admission | null;
}): Promise<void> {
  const { request } = options;
  const vouched = vouchedAdmission(await options.service.recentAdmissions(), options.through, request.key, (options.now ?? Date.now)());
  if (vouched === undefined) {
    await options.decide("decline");
    throw new UnverifiedJoinError();
  }
  if (options.shown !== undefined && (options.shown === null || !sameAdmission(options.shown, vouched))) throw new AdmissionChangedError();
  if (request.vouched !== true || request.intent !== "pc" || !options.pc || !options.shownPc || options.digits !== undefined || await vouchedPcName(options.service, { ...request, through: options.through }, options.pc) !== options.shownPc) {
    await options.decide("decline");
    throw new UnverifiedJoinError();
  }
  await options.decide("approve");
}

/**
 * The newest admission of `key` at PC `through` from the last ADMISSION_MS, whatever order the
 * account service lists them in: the one the approval card shows and the one an approval rests on.
 */
export function vouchedAdmission(admissions: readonly Admission[], through: string, key: string, now: number): Admission | undefined {
  let newest: Admission | undefined;
  for (const admission of admissions) {
    const at = Date.parse(admission.at);
    if (admission.server_id !== through || admission.key !== key || !(now - at <= ADMISSION_MS)) continue;
    const newestAt = newest === undefined ? -Infinity : Date.parse(newest.at);
    if (newest === undefined || at > newestAt || (at === newestAt && tieKey(admission) > tieKey(newest))) newest = admission;
  }
  return newest;
}
