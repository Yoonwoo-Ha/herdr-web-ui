import { expect, it } from "bun:test";
import { withTestServer } from "./server-test-helpers.ts";
import { startFakePushService } from "./services/notify/push.fake.ts";

// the engine is handed to the alerts of the earlier screens by the entry alone: nothing else would show that it is not
it("tells a device no secret from a server as it is started, whichever words it stands in", async () => {
  const fake = await startFakePushService(), key = ["ghp", "_", "0123456789abcdefghijABCD"].join("");
  try {
    await withTestServer({ token: "test-alert-secrets", tailscaleOwner: null, machines: false, pushLoopbackHttp: true }, async (server) => {
      const base = `http://127.0.0.1:${server.port}`;
      const post = (path: string, body: object, by: Record<string, string> = { authorization: "Bearer test-alert-secrets" }): Promise<Response> => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1", ...by }, body: JSON.stringify(body) });
      expect((await post("/api/push/subscribe", { subscription: fake.subscription })).status).toBe(204);
      const { code } = await (await post("/api/devices/pair/start", {})).json() as { code: string };
      const paired = await post("/api/devices/pair", { code, label: `Phone ${key}` }, {});
      // the first device counts as paired once it comes back with its cookie
      const cookie = paired.headers.getSetCookie().map((set) => set.split(";")[0]).join("; ");
      expect((await fetch(`${base}/api/devices`, { headers: { cookie } })).status).toBe(200);
      const { payload } = await fake.waitFor(({ payload }) => payload.tag.startsWith("herdr-device-paired-"), "the new device", 4000);
      expect(payload.body).toBe("New device paired: Phone •••");
    });
  } finally { await fake.stop(); }
});
