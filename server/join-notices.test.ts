import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JoinNotices } from "./join-notices.ts";

test("a restart keeps local pairing notices but ignores a legacy account-list notice", () => {
  const dir = mkdtempSync(join(tmpdir(), "join-notices-"));
  try {
    const path = join(dir, "join-notices.json");
    const event = { type: "device-paired", event_id: "local", device_id: "phone", label: "Phone", enrolled_at: new Date().toISOString() };
    writeFileSync(path, JSON.stringify({ joins: [{ event, origin: [] }, { event: { ...event, event_id: "listed" }, origin: [], rows: [{ id: "phone", label: "Phone" }] }] }));
    const notices = new JoinNotices(path, () => true);
    expect(notices.waiting().map(join => join.event.event_id)).toEqual(["local"]);
    expect(notices.see("listed")).toBe(false);
    expect(notices.see("local")).toBe(true);
    expect(new JoinNotices(path, () => true).waiting()).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
