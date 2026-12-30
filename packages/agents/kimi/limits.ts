import { join } from "node:path";
import * as z from "zod/mini";
import type { Account, Limits } from "../agent.ts";
import { claims, digestOf, eachKey, homesOf, named, placeOf, readJson } from "../homes.ts";
import { momentOf, Num, numberOf, shareOf } from "../numbers.ts";

const Keys = z.object({ access_token: z.string().check(z.minLength(1)), expires_at: Num }), Claims = z.object({ user_id: z.nullish(z.string()) });
/** Kimi has two makers' addresses, and a file for the sign-in to each. One to any other has a name of its own too: that key goes nowhere from here. */
const PLACES: readonly { file: string; api: string }[] = [
  { file: "kimi-code.json", api: "https://api.kimi.com/coding/v1" },
  { file: `kimi-code-env-${digestOf(JSON.stringify({ oauthHost: "https://auth.kimi.ai", baseUrl: "https://api.kimi.ai/coding/v1" })).slice(0, 16)}.json`, api: "https://api.kimi.ai/coding/v1" },
];

const Part = z.nullish(z.object({ used_ratio: Num, reset_time: Num })), Money = z.nullish(z.object({ priceInCents: Num, currency: z.nullish(z.string()) }));
const Usage = z.object({
  usages: z.object({ limit_5h: Part, limit_7d: Part, limit_month_total: Part, limit_month_code: Part }),
  boosterWallet: z.nullish(z.object({ balance: z.nullish(z.object({ type: z.nullish(z.string()), amount: Num, amountLeft: Num })), monthlyChargeLimitEnabled: z.nullish(z.boolean()), monthlyChargeLimit: Money, monthlyUsed: Money })),
});
const Me = z.object({ user_id: z.nullish(z.string()), nickname: z.nullish(z.string()), email: z.nullish(z.string()), username: z.nullish(z.string()) });

const ownerOf = ({ access_token }: z.infer<typeof Keys>): string | null => named(Claims.safeParse(claims(access_token)).data?.user_id);
/** By its first name, whom each account was signed in to. */
const apis = new Map<string, string>();

export const limits: Limits = {
  async accounts() {
    const homes = await homesOf(".kimi-code", process.env["KIMI_CODE_HOME"]);
    const found = await Promise.all(homes.flatMap((home) => PLACES.map(async ({ file, api }): Promise<[string, Account][]> => {
      const path = join(home, "credentials", file), read = () => readJson(path, Keys), keys = await read(), id = keys && ownerOf(keys), first = id ? `kimi:${id}` : placeOf("kimi", path);
      if (keys) apis.set(first, api);
      return keys ? [[keys.access_token, {
        ids: [first], name: id ?? home, workspace: null, ...id ? {} : { here: true, whose: digestOf(keys.access_token) },
        async key() {
          // only Kimi makes a new one of it
          const now = await read();
          return now && ownerOf(now) === id && (momentOf(now.expires_at) ?? Infinity) > Date.now() ? { key: now.access_token } : { none: "signed_out" };
        },
      }]] : [];
    })));
    return eachKey(found.flat());
  },

  async read(ask, { ids }) {
    const api = apis.get(ids[0]!) ?? PLACES[0]!.api, { usages, boosterWallet: wallet } = Usage.parse(await ask(`${api}/usages`));
    const windows = ([["session", null, usages.limit_5h], ["week", null, usages.limit_7d], ["month", null, usages.limit_month_total], ["month", "Code", usages.limit_month_code]] as const).flatMap(([span, of, part]) => {
      const used = numberOf(part?.used_ratio);
      return used === null ? [] : [{ span, of, used: shareOf(used * 100), resets: momentOf(part?.reset_time) }];
    });
    // whose it is stands nowhere else, and the numbers are worth telling without it
    const me = await ask(`${api}/me`).then((told) => Me.parse(told), () => null), id = named(me?.user_id), name = named(me?.email) ?? named(me?.nickname) ?? named(me?.username);
    const { monthlyChargeLimit: most, monthlyUsed: used } = wallet ?? {}, cents = (money: z.infer<typeof Money>): number | null => { const all = numberOf(money?.priceInCents); return all === null ? null : all / 100; };
    const has = wallet?.balance?.type === "BOOSTER" && (numberOf(wallet.balance.amount) ?? 0) > 0;
    return {
      plan: null, windows, ...name && { name }, ...id && { ids: [`kimi:${id}`] },
      // a ceiling that is turned off, or of nothing, is none
      extra: has ? { currency: named(most?.currency) ?? named(used?.currency) ?? "USD", used: cents(used), most: wallet?.monthlyChargeLimitEnabled ? cents(most) || null : null, left: null } : null,
    };
  },
};
