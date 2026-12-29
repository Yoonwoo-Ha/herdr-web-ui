import { expect, it } from "bun:test";
import type { Counts, Updates } from "../../../packages/wire/updates.ts";
import type { TelemetryStatus } from "../../../packages/protocol/telemetry.ts";
import { unmanagedUpdateStatus, type UpdateStatus } from "../../../packages/protocol/update.ts";

// the types say it: what the host answers is what the new screens read
const updates = (told: UpdateStatus): Updates => told, counts = (told: TelemetryStatus): Counts => told;

it("tells the new screens of an Ovis that does not update itself, and why", () => {
  expect(updates(unmanagedUpdateStatus())).toMatchObject({ managed: false, phase: "idle", available: false, blocked_reason: expect.any(String) });
  expect(counts).toBeFunction();
});
