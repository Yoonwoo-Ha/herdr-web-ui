import { createHash } from "node:crypto";
import { join } from "node:path";
import * as z from "zod/mini";
import type { Limit } from "../../wire/v1.ts";
import type { Limits } from "../agent.ts";
import { digestOf, named, placeOf } from "../homes.ts";
import { momentOf, Num, numberOf, shareOf } from "../numbers.ts";
import { folderIn } from "./records.ts";

const SignIn = z.object({ windsurf_api_key: z.string().check(z.regex(/\S/)), api_server_url: z.optional(z.string()) });
const Usage = z.object({ userStatus: z.object({
  email: z.nullish(z.string()), name: z.nullish(z.string()), userId: z.nullish(z.string()),
  planStatus: z.nullish(z.object({
    planInfo: z.nullish(z.object({ planName: z.nullish(z.string()), hideDailyQuota: z.nullish(z.boolean()), hideWeeklyQuota: z.nullish(z.boolean()) })),
    dailyQuotaRemainingPercent: Num, dailyQuotaResetAtUnix: Num, weeklyQuotaRemainingPercent: Num, weeklyQuotaResetAtUnix: Num, overageBalanceMicros: Num,
  })),
}) });

const MAKER = "https://server.codeium.com", place = (): string => folderIn((name) => process.env[name]);
/** What `devin auth login` left: a key and the server it is for, and no word on whose it is. */
async function signedIn(): Promise<{ key: string; server: string } | null> {
  try {
    const { windsurf_api_key: key, api_server_url: given = MAKER } = SignIn.parse(Bun.TOML.parse(await Bun.file(join(place(), "credentials.toml")).text())), url = /^https:\/\/[^/\\?#\s]/i.test(given) ? URL.parse(given) : null;
    return url && { key, server: url.origin + url.pathname.replace(/\/+$/, "") };
  } catch { return null; }
}

/** Who a key is of, as the server said. Kept as long as this runs. */
const owners = new Map<string, { id: string | null; name: string | null }>();

export const limits: Limits = {
  async accounts() {
    const now = await signedIn();
    if (!now) return [];
    const digest = digestOf(now.key), owner = owners.get(digest);
    return [{
      ids: [placeOf("devin", place()), ...owner?.id ? [owner.id] : []], name: owner?.name ?? "Devin", workspace: null, here: true, whose: digest,
      async key() { const again = await signedIn(); return again?.key === now.key ? { key: again.key, as: null } : { none: "signed_out" }; },
    }];
  },

  async read(ask) {
    const now = await signedIn();
    if (!now) return null;
    // its server looks for the key in what is asked
    const program = { ideName: "devin", ideVersion: "1.108.2", extensionName: "devin", extensionVersion: "1.108.2", locale: "en" };
    const { userStatus: { email, name, userId, planStatus: plan } } = Usage.parse(await ask(`${now.server}/exa.seat_management_pb.SeatManagementService/GetUserStatus`, { "connect-protocol-version": "1" }, { metadata: { apiKey: now.key, ...program } }));
    const { planInfo: about } = plan ?? {}, id = named(userId) ?? named(email), who = { id: id && `devin:${now.server === MAKER ? "" : `${createHash("sha256").update(now.server).digest("hex")}:`}${id}`, name: named(email) ?? named(name) };
    owners.set(digestOf(now.key), who);
    /** It says how much is left, and nothing where that is nothing: then only when there is more. */
    const windowOf = (span: "day" | "week", left: unknown, reset: unknown): Limit["windows"] => {
      const share = numberOf(left), resets = momentOf(reset);
      return share === null && (left != null || resets === null) ? [] : [{ span, of: null, used: shareOf(100 - (share ?? 0)), resets }];
    };
    const day = windowOf("day", plan?.dailyQuotaRemainingPercent, plan?.dailyQuotaResetAtUnix), week = windowOf("week", plan?.weeklyQuotaRemainingPercent, plan?.weeklyQuotaResetAtUnix), left = numberOf(plan?.overageBalanceMicros);
    return {
      plan: named(about?.planName),
      // a plan that hides its day still counts by it, and says so of no other time
      windows: [...about?.hideDailyQuota ? [] : day, ...about?.hideWeeklyQuota ? [] : week.length > 0 || !about?.hideDailyQuota ? week : day.map((one) => ({ ...one, span: "week" as const, resets: null }))],
      extra: left === null ? null : { currency: "USD", used: null, most: null, left: left / 1_000_000 }, ...who.name && { name: who.name }, ...who.id && { ids: [who.id] },
    };
  },
};
