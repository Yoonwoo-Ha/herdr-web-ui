import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digestOf, placeOf } from "../homes.ts";
import { limits } from "./limits.ts";

const kept = { XDG_DATA_HOME: process.env["XDG_DATA_HOME"], APPDATA: process.env["APPDATA"] };
let data = "";
beforeEach(() => { data = mkdtempSync(join(tmpdir(), "devin-limits-")); Object.assign(process.env, { XDG_DATA_HOME: data, APPDATA: data }); });
afterEach(() => {
  for (const [name, value] of Object.entries(kept)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  rmSync(data, { recursive: true });
});
const signIn = (text: string): Promise<number> => Bun.write(join(data, "devin", "credentials.toml"), text);
const RESETS = Date.parse("2027-01-01T00:00:00Z");
/** What the maker is asked, and what its answer comes to. */
async function told(planStatus: unknown, user: object = { email: "me@example.com", userId: "u1" }): Promise<{ asked: unknown[]; read: Awaited<ReturnType<typeof limits.read>> }> {
  const asked: unknown[] = [], [account] = await limits.accounts();
  return { read: await limits.read((...question) => { asked.push(question); return Promise.resolve({ userStatus: { ...user, planStatus } }); }, account!), asked };
}

it("asks the server of the sign-in with its key, and tells how much of the day and the week is used", async () => {
  expect(await limits.accounts()).toEqual([]);
  await signIn('windsurf_api_key = "made-up"\n');
  const place = placeOf("devin", join(data, "devin")), [before] = await limits.accounts();
  expect(before).toMatchObject({ ids: [place], name: "Devin", here: true, whose: digestOf("made-up") });
  expect(await before!.key()).toEqual({ key: "made-up", as: null });
  const { asked, read } = await told({ planInfo: { planName: "Pro" }, dailyQuotaRemainingPercent: 75, dailyQuotaResetAtUnix: String(RESETS / 1000), weeklyQuotaResetAtUnix: String(RESETS / 1000), overageBalanceMicros: "-2500000" });
  expect(asked).toMatchObject([["https://server.codeium.com/exa.seat_management_pb.SeatManagementService/GetUserStatus", { "connect-protocol-version": "1" }, { metadata: { apiKey: "made-up" } }]]);
  // of a week with nothing left it says only when there is more
  expect(read).toEqual({ plan: "Pro", windows: [{ span: "day", of: null, used: .25, resets: RESETS }, { span: "week", of: null, used: 1, resets: RESETS }], extra: { currency: "USD", used: null, most: null, left: -2.5 }, name: "me@example.com", ids: ["devin:u1"] });
  expect((await limits.accounts())[0]).toMatchObject({ ids: [place, "devin:u1"], name: "me@example.com" });
  await signIn('windsurf_api_key = "another"\n');
  expect(await before!.key()).toEqual({ none: "signed_out" });
});

it("tells a plan that hides its day by the week alone, and nothing it cannot read", async () => {
  await signIn('windsurf_api_key = "made-up"\napi_server_url = "https://devin.example.org/team/"\n');
  const { asked, read } = await told({ planInfo: { hideDailyQuota: true }, dailyQuotaRemainingPercent: 40, dailyQuotaResetAtUnix: RESETS / 1000 });
  expect(asked).toMatchObject([["https://devin.example.org/team/exa.seat_management_pb.SeatManagementService/GetUserStatus", {}, {}]]);
  expect(read).toMatchObject({ plan: null, windows: [{ span: "week", used: .6, resets: null }], extra: null, ids: [expect.stringMatching(/^devin:[0-9a-f]{64}:u1$/)] });
  expect((await told({ dailyQuotaRemainingPercent: "much" }, {})).read).toEqual({ plan: null, windows: [], extra: null });
  await signIn('windsurf_api_key = "made-up"\napi_server_url = "http://devin.example.org"\n');
  expect(await limits.accounts()).toEqual([]);
});
