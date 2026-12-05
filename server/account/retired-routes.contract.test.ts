import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { signSafetyRecord } from "../../shared/account-records.ts";
import { memberRow, pairingPc } from "./pairing.test-helpers.ts";

test("retired listed approval and strict-lock routes are not found and leave account status working", async () => {
  const pc = await pairingPc();
  try {
    for (const path of ["/api/account/approval", "/api/account/lock", "/api/account/unlock"]) {
      expect((await pc.local(path)).status).toBe(404);
      expect((await pc.local(path, { method: "POST", headers: { "x-herdr-machine": "1" }, body: { required: true } })).status).toBe(404);
    }
    expect((await pc.local("/api/account/status")).status).toBe(200);
  } finally { await pc.close(); }
});

test("old block and lift submissions get final named refusals without keeping a lift queue", async () => {
  const account = "acct_1";
  const member = await memberRow(account);
  const queue = "account-handed-lifts.json";
  const pc = await pairingPc({ rows: [member.row], prepare: dir => writeFileSync(join(dir, queue), "[]", { mode: 0o600 }) });
  try {
    const blockId = "b".repeat(64);
    const lift = await signSafetyRecord({ v: 1, kind: "lift", target: blockId, signer: member.key.spki, signer_no: 1,
      signed_at: new Date().toISOString(), account }, member.key.keys.privateKey);
    const answer = await pc.local("/api/account/records", { method: "POST", headers: { "x-herdr-machine": "1" },
      body: { records: [{ kind: "block", id: blockId }, lift] } });
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ receipts: [{ id: blockId, outcome: "refused", reason: "record_invalid" }],
      results: [{ id: lift.id, outcome: "refused", code: "record_invalid" }] });
    expect(existsSync(join(pc.stateDir, queue))).toBe(false);
  } finally { await pc.close(); }
});
