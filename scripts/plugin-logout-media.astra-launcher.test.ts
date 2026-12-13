import { expect, it } from "bun:test";
import { memberRow, pairingPc } from "../apps/host/account/pairing.test-helpers.ts";
import { askRecovery } from "../apps/host/account/recovery.ts";
import { watchPageMedia } from "../apps/host/services/files/file-page.ts";
import { runLogout } from "../apps/cli/plugin-logout.ts";

it.skipIf(process.platform === "win32")("logout invalidates device media authorizations as well as paired rows", async () => {
  const member = await memberRow("acct_fixture");
  const codeDevice = { ...(await memberRow("unused")).row, account: undefined };
  const pc = await pairingPc({ rows: [member.row, codeDevice], startRelay: false, server: { accountOpensAll: true } });
  const before = watchPageMedia();
  try {
    expect(pc.devices.account()).toBe("acct_fixture");
    expect(pc.stored().some(row => row.id === codeDevice.id)).toBe(true);
    const serverId = pc.app.context.services.relay.ensureIdentity().server_id;
    const result = await runLogout({ platform: "linux", label: "fixture", terminal: true, out() {}, ask: async () => "yes",
      account: async () => ({ account: pc.devices.account(), members: 1, serverId }), send: request => askRecovery(pc.stateDir, request), leave: async () => true });
    expect(result).toBe(0);
    expect(pc.stored()).toHaveLength(0);
    const after = watchPageMedia();
    after.done();
    expect(after.since, "logout did not invalidate any device media authorizations").toBeGreaterThan(before.since);
  } finally { before.done(); await pc.close(); }
});
