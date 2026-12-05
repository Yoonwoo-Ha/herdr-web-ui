/** Account-specific refusal codes are negotiated; older clients still understand auth_failed. */
import type { SessionError } from "../../shared/relay-mux.ts";
import type { AccessAnswer } from "./account-devices.ts";

export interface SignInRefusal {
  readonly code: SessionError;
  readonly message: string;
}

export function accountSignInRefusal(answer: Exclude<AccessAnswer, { ok: true }>, knowsAccountCodes: boolean): SignInRefusal {
  if (!knowsAccountCodes) return { code: "auth_failed", message: "auth_failed" };
  return answer.refused === "admission" ? { code: "admission", message: "This PC no longer admits this device" }
    : { code: "not_listed", message: "This device is not on this PC's account list" };
}
