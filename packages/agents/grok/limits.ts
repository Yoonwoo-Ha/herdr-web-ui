import { join } from "node:path";
import * as z from "zod/mini";
import type { Account, Limits } from "../agent.ts";
import { digestOf, eachKey, homedir, named, placeOf, readJson } from "../homes.ts";
import { momentOf, Num, numberOf, shareOf, spanOf } from "../numbers.ts";

const SignIn = z.object({ key: z.string(), user_id: z.nullish(z.string()), principal_id: z.nullish(z.string()), email: z.nullish(z.string()), expires_at: Num, expires: Num });
const Usage = z.object({ config: z.nullish(z.object({ creditUsagePercent: Num, currentPeriod: z.nullish(z.object({ type: z.nullish(z.string()), start: Num, end: Num })) })) });
const SPANS: Readonly<Record<string, "day" | "week" | "month">> = { USAGE_PERIOD_TYPE_DAILY: "day", USAGE_PERIOD_TYPE_WEEKLY: "week", USAGE_PERIOD_TYPE_MONTHLY: "month" };

const signIns = async (): Promise<[slot: string, signIn: z.infer<typeof SignIn>][]> => Object.entries(await readJson(join(homedir(), ".grok", "auth.json"), z.record(z.string(), z.unknown())) ?? {})
  .flatMap(([slot, value]) => { const { data } = SignIn.safeParse(value); return data ? [[slot, data] as [string, typeof data]] : []; });
const idOf = ({ user_id, principal_id }: z.infer<typeof SignIn>): string | null => named(user_id) ?? named(principal_id);

export const limits: Limits = {
  accounts: async () => eachKey((await signIns()).map(([slot, signIn]): [string, Account] => {
    const id = idOf(signIn);
    return [signIn.key, {
      // one that does not say whose it is, is known by its place
      ids: id ? [`grok:${id}`] : [placeOf("grok", slot), `grok:${slot}`], name: signIn.email ?? id ?? slot, workspace: signIn.email ? id : null, ...id ? {} : { here: true, whose: digestOf(signIn.key) },
      async key() {
        const now = (await signIns()).find(([other]) => other === slot)?.[1];
        return now && idOf(now) === id && (id || now.key === signIn.key) && (momentOf(now.expires_at ?? now.expires) ?? Infinity) > Date.now() ? { key: now.key } : { none: "signed_out" };
      },
    }];
  })),

  async read(ask) {
    const { config } = Usage.parse(await ask("https://cli-chat-proxy.grok.com/v1/billing?format=credits", { "x-xai-token-auth": "xai-grok-cli" }));
    const period = config?.currentPeriod, used = numberOf(config?.creditUsagePercent), named = SPANS[period?.type ?? ""], start = momentOf(period?.start), end = momentOf(period?.end);
    // it leaves out a percentage of nothing, but then says which time it is about
    return { plan: null, extra: null, windows: used === null && !named ? [] : [{ span: named ?? (start !== null && end !== null ? spanOf((end - start) / 1000) : "month"), of: null, used: shareOf(used ?? 0), resets: end }] };
  },
};
