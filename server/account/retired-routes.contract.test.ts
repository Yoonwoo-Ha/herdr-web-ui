import { expect, test } from "bun:test";
import { pairingPc } from "./pairing.test-helpers.ts";

test("an older app reading or setting listed-device approval gets not found", async () => {
  const pc = await pairingPc();
  try {
    const path = "/api/account/approval";
    expect((await pc.local(path)).status).toBe(404);
    expect((await pc.local(path, { method: "POST", headers: { "x-herdr-machine": "1" }, body: { required: true } })).status).toBe(404);
    expect((await pc.local("/api/account/status")).status).toBe(200);
  } finally { await pc.close(); }
});
