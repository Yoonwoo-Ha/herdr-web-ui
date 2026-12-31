import { afterAll, beforeAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { createServer } from "../../index.ts";
import { DEVICE_COOKIE, forgetAuthAttempts, TOKEN_COOKIE } from "./auth.ts";
import { DeviceStore } from "./devices.ts";

const TOKEN = "cookie-property-token", root = mkdtempSync(join(tmpdir(), "own-cookies-")), own = {} as Record<"watch" | "drive", string>;
let server: ReturnType<typeof createServer>;
beforeAll(() => {
  const store = new DeviceStore(root);
  for (const role of ["watch", "drive"] as const) store.match(own[role] = store.pair(store.startPairing().code, role, role)!.token);
  server = createServer({ port: 0, hostname: "127.0.0.1", stateDir: root, token: TOKEN, tailscaleOwner: null, machines: false, registerBridge: false, terminalAttach: false, sidecar: false });
});
afterAll(async () => { forgetAuthAttempts(); await server.stop(); rmSync(root, { recursive: true, force: true }); });

/**
 * One cookie that a browser sends: of a device that is paired, with the token of this PC, or one that another page of this host set under
 * the same name. That page may be on another port or on a sibling subdomain: it cannot read or write over ours, and its own has any words.
 */
interface Cookie { name: string; of: "watch" | "drive" | "token" | "nobody"; value: string }
const signs = Array.from("abc019-_.~%=+/ '\"{}[]:,<>?&@!"), planted = fc.oneof(fc.constantFrom("", "planted", "%zz", "a=b", '"', "x".repeat(2_000)), fc.string({ unit: fc.constantFrom(...signs), maxLength: 40 }));
const cookie: fc.Arbitrary<Cookie> = fc.oneof(
  { weight: 2, arbitrary: fc.constantFrom("watch" as const, "drive" as const).map((of) => ({ name: DEVICE_COOKIE, of, value: "" })) },
  { weight: 1, arbitrary: fc.constant<Cookie>({ name: TOKEN_COOKIE, of: "token", value: TOKEN }) },
  { weight: 5, arbitrary: fc.record({ name: fc.constantFrom(DEVICE_COOKIE, DEVICE_COOKIE, TOKEN_COOKIE, "theme"), of: fc.constant("nobody" as const), value: planted }) },
);
const header = (cookies: readonly Cookie[]): string => cookies.map(({ name, of, value }) => `${name}=${of === "watch" || of === "drive" ? own[of] : value}`).join("; ");

it("knows who asks by their own cookie, whatever else comes under its name and wherever that stands, and nobody by what is not theirs (#8987)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(cookie, { maxLength: 8 }), async (cookies) => {
    // so many wrong ones from one address have to wait, and all of these come from this one
    forgetAuthAttempts();
    const { auth } = await (await fetch(`http://127.0.0.1:${server.port}/api/health?scope=bridge`, { headers: { "x-forwarded-for": "203.0.113.5", cookie: header(cookies) } })).json() as { auth: { authenticated: boolean; via?: string; role?: string } };
    const device = cookies.find(({ of }) => of === "watch" || of === "drive")?.of, isOwner = cookies.some(({ of }) => of === "token");
    // the token of this PC opens all of it. Of two devices it is the one whose cookie is the older one, which a browser sends first
    expect([auth.authenticated, auth.via, auth.role]).toEqual(isOwner ? [true, "token", "drive"] : device ? [true, "device", device] : [false, undefined, undefined]);
  }), { examples: [
    [[{ name: DEVICE_COOKIE, of: "watch", value: "" }, { name: DEVICE_COOKIE, of: "nobody", value: "planted" }]], [[{ name: DEVICE_COOKIE, of: "nobody", value: "planted" }, { name: DEVICE_COOKIE, of: "drive", value: "" }]],
    [[{ name: TOKEN_COOKIE, of: "token", value: TOKEN }, { name: TOKEN_COOKIE, of: "nobody", value: "planted" }]], [[{ name: DEVICE_COOKIE, of: "watch", value: "" }, { name: TOKEN_COOKIE, of: "nobody", value: "planted" }]],
    [[{ name: DEVICE_COOKIE, of: "nobody", value: "planted" }, { name: TOKEN_COOKIE, of: "nobody", value: "planted" }]],
  ] });
});
