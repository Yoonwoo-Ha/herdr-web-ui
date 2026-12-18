import { expect, it } from "bun:test";
import { RelayAdmissionTimeoutError } from "../../../../packages/mux/relay-channel.ts";
import { MuxProtocolError } from "../../../../packages/mux/relay-mux.ts";
import { accountPcFailure } from "./machines.ts";
import { RelayPcRefused } from "./relay-pc.ts";

const afterConfirmation = { confirmationSent: true, aborted: false };

it("tells a member's Deny from nobody answering in time, after confirmation", () => {
  expect(accountPcFailure(new MuxProtocolError("auth_failed", "refused"), afterConfirmation).failure).toBe("declined");
  // the PC closed the comparison at its deadline (session.ts close("timeout")): nobody decided, so nothing is remembered
  expect(accountPcFailure(new MuxProtocolError("timeout", "timed out"), afterConfirmation).failure).toBe("unanswered");
  expect(accountPcFailure(new Error("Relay connection lost", { cause: new MuxProtocolError("timeout", "timed out") }), afterConfirmation).failure).toBe("unanswered");
});

it("keeps the failures before confirmation as they were", () => {
  expect(accountPcFailure(new MuxProtocolError("timeout", "timed out"), { confirmationSent: false, aborted: false }).failure).toBe("offline");
  expect(accountPcFailure(new MuxProtocolError("auth_failed", "refused"), { confirmationSent: true, aborted: true }).failure).toBe("cancelled");
});

it("never remembers a dropped connection or a local deadline after sending confirmation as a denial", () => {
  expect(accountPcFailure(new MuxProtocolError("internal_error", "Secure relay channel closed"), afterConfirmation).failure).toBe("offline");
  expect(accountPcFailure(new RelayAdmissionTimeoutError("auth"), afterConfirmation).failure).toBe("unanswered");
  const denied = new RelayPcRefused("refused", { cause: new MuxProtocolError("auth_failed", "refused") });
  expect(accountPcFailure(denied, afterConfirmation).failure).toBe("declined");
});

it("reports a refusal without claiming a previous local pairing is required", () => {
  const refused = accountPcFailure(new RelayPcRefused("That PC did not accept this PC.", { cause: new MuxProtocolError("auth_failed", "refused") }), { confirmationSent: false, aborted: false });
  expect(refused.failure).toBe("refused");
  expect(refused.message).toBe("That PC did not take the request. Check account access and the Ovis version on that PC.");
});
