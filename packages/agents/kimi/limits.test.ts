import { afterAll, afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import type { Ask } from "../agent.ts";
import { limits } from "./limits.ts";

const kept = { ...process.env };
let home = "";
beforeEach(() => {
  home = mkdtempSync(join(os.tmpdir(), "kimi-limits-"));
  delete process.env["KIMI_CODE_HOME"];
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
});
afterEach(() => rmSync(home, { recursive: true }));
afterAll(() => { for (const name of ["HOME", "USERPROFILE", "KIMI_CODE_HOME"]) if (kept[name] === undefined) delete process.env[name]; else process.env[name] = kept[name]; });

const write = (name: string, value: unknown): Promise<number> => Bun.write(join(home, name), JSON.stringify(value));
const token = (claims: unknown): string => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
const SOON = Math.round(Date.now() / 1000) + 3600, RESETS = Date.parse("2027-01-01T00:00:00Z");
/** The file for the other maker's address, by the digest that Kimi gives it. */
const GLOBAL = `kimi-code-env-${new Bun.CryptoHasher("sha256").update('{"oauthHost":"https://auth.kimi.ai","baseUrl":"https://api.kimi.ai/coding/v1"}').digest("hex").slice(0, 16)}.json`;

it("asks each maker's address for the account that is signed in there, and tells its parts and what is spent beyond them", async () => {
  await write(".kimi-code/credentials/kimi-code.json", { access_token: token({ user_id: "one" }), refresh_token: "never", expires_at: SOON });
  await write(`.kimi-code-work/credentials/${GLOBAL}`, { access_token: "opaque", expires_at: SOON });
  // whoever gave it an address of their own is asked nothing by us
  await write(".kimi-code/credentials/kimi-code-env-0123456789abcdef.json", { access_token: "elsewhere", expires_at: SOON });
  const asked: string[] = [], ask: Ask = async (url) => {
    asked.push(url);
    return await Promise.resolve(url.endsWith("/me") ? { user_id: "one", nickname: "Sam", email: "" } : {
      usages: { limit_5h: { used_ratio: 0.25, reset_time: "2027-01-01T00:00:00Z" }, limit_7d: { used_ratio: "0.5" }, limit_month_total: { used_ratio: 1.2, reset_time: "2027-01-01T00:00:00Z" }, limit_month_code: null },
      boosterWallet: { balance: { type: "BOOSTER", amount: "5000000000", amountLeft: "1000000000" }, monthlyChargeLimitEnabled: true, monthlyChargeLimit: { priceInCents: "2000", currency: "USD" }, monthlyUsed: { priceInCents: "1250", currency: "USD" } },
    });
  };
  const accounts = await limits.accounts();
  expect(accounts.map(({ ids, here }) => [ids[0], here])).toEqual([["kimi:one", undefined], [expect.stringMatching(/^kimi@/), true]]);
  expect(await accounts[0]!.key()).toEqual({ key: token({ user_id: "one" }) });
  expect(await limits.read(ask, accounts[0]!)).toEqual({
    plan: null, name: "Sam", ids: ["kimi:one"], windows: [{ span: "session", of: null, used: 0.25, resets: RESETS }, { span: "week", of: null, used: 0.5, resets: null }, { span: "month", of: null, used: 1, resets: RESETS }],
    extra: { currency: "USD", used: 12.5, most: 20, left: null },
  });
  await limits.read(ask, accounts[1]!);
  expect(asked).toEqual(["https://api.kimi.com/coding/v1/usages", "https://api.kimi.com/coding/v1/me", "https://api.kimi.ai/coding/v1/usages", "https://api.kimi.ai/coding/v1/me"]);
});

it("gives no key that has ended or is somebody else's by now, and takes an answer without numbers for none", async () => {
  const path = ".kimi-code/credentials/kimi-code.json", key = token({ user_id: "one" });
  await write(path, { access_token: key, expires_at: SOON });
  const [account] = await limits.accounts();
  await write(path, { access_token: key, expires_at: SOON - 7200 });
  expect(await account!.key()).toEqual({ none: "signed_out" });
  await write(path, { access_token: token({ user_id: "two" }), expires_at: SOON });
  expect(await account!.key()).toEqual({ none: "signed_out" });
  // without a name the numbers are told all the same; a page of errors is no answer
  const nameless: Ask = async (url) => { if (url.endsWith("/me")) throw Object.assign(new Error("404"), { status: 404 }); return await Promise.resolve({ usages: {} }); };
  expect(await limits.read(nameless, account!)).toEqual({ plan: null, windows: [], extra: null });
  await expect(limits.read(async () => await Promise.resolve({ error: "busy" }), account!)).rejects.toThrow();
  await write(path, { access_token: "", expires_at: SOON });
  expect(await limits.accounts()).toEqual([]);
});
