import { expect, it } from "bun:test";
import { ApiError } from "@ovis/sdk/host";
import { windowOpenFailed } from "./windowPcTunnels.ts";

// DESIGN 2.3, the guard on 4012, in the desktop window: the server's typed refusal reaches the row as its own reason
// (and pcRefusals, which every retry of the window reads); what the window does not know stays a reason to retry
it("reads the server's offer_changed as a changed security offer, and a request deadline as an unresponsive PC", () => {
  expect(windowOpenFailed(new ApiError("/api/machines/relay/account/open", 502, "Connection blocked", "offer_changed"))).toBe("offer-changed");
  expect(windowOpenFailed(new ApiError("/api/machines/relay/account/open", 502, "That PC could not be reached.", "machine_unavailable"))).toBeUndefined();
  expect(windowOpenFailed(new DOMException("deadline", "TimeoutError"))).toBe("pc-unresponsive");
});
