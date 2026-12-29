import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import type { Limit } from "../../wire/v1.ts";
import type { Account, Limits } from "../agent.ts";
import { fromKeychain, homedir, homesOf, placeOf, readJson } from "../homes.ts";

const Owner = z.object({ oauthAccount: z.object({ accountUuid: z.string(), emailAddress: z.string() }) });
const Keys = z.object({ claudeAiOauth: z.object({ accessToken: z.string(), expiresAt: z.nullish(z.number()), subscriptionType: z.nullish(z.string()), rateLimitTier: z.nullish(z.string()) }) });
const Line = z.nullish(z.object({ used_percentage: z.number(), resets_at: z.nullish(z.number()) }));
/** What Claude Code gives the status line that Ovis puts in for it, which keeps it with whose it is. */
const Shown = z.object({ rate_limits: z.object({ five_hour: Line, seven_day: Line }), _herdr: z.object({ account: z.object({ id: z.string() }) }) });
/** The program draws its line only while it works: what is older says nothing of now. */
const OLD_MS = 6 * 3_600_000;

const Part = z.nullish(z.object({ utilization: z.nullish(z.number()), resets_at: z.nullish(z.string()) }));
const Named = z.nullish(z.object({ display_name: z.nullish(z.string()) }));
const Row = z.object({ kind: z.nullish(z.string()), group: z.nullish(z.string()), percent: z.number(), resets_at: z.nullish(z.string()), scope: z.nullish(z.object({ model: Named, surface: Named })) });
const Usage = z.object({
  five_hour: Part, seven_day: Part, seven_day_opus: Part, seven_day_sonnet: Part, limits: z.nullish(z.array(z.unknown())),
  extra_usage: z.nullish(z.object({ is_enabled: z.nullish(z.boolean()), currency: z.nullish(z.string()), used_credits: z.nullish(z.number()), monthly_limit: z.nullish(z.number()) })),
});

/** The old Ovis reads no file above this, and knows the account by its place then. */
const MOST = 1 << 20;

const usual = (): string => join(homedir(), ".claude");
const ended = (at: number | null | undefined): boolean => typeof at === "number" && at <= Date.now();

/** Claude Code names its item after the folder, but for the usual one. */
const itemOf = (home: string): string => `Claude Code-credentials${home === usual() ? "" : `-${createHash("sha256").update(home).digest("hex").slice(0, 8)}`}`;

const time = (text: string | null | undefined): number | null => Date.parse(text ?? "") || null;

export const limits: Limits = {
  inHub: true,
  revoked: /OAuth (?:access )?token has been revoked/,
  async accounts() {
    const homes = await homesOf(".claude", process.env["CLAUDE_CONFIG_DIR"]);
    const found = await Promise.all(homes.map(async (home) => {
      const path = join(home === usual() ? homedir() : home, ".claude.json"), signedIn = async () => (await readJson(path, Owner))?.oauthAccount;
      const owner = await signedIn();
      // a folder without a key is of nobody; the keychain is not asked for that
      if (!owner || process.platform !== "darwin" && !await readJson(join(home, ".credentials.json"), Keys)) return null;
      const ids = [`claude:${owner.accountUuid}`, ...Bun.file(path).size > MOST ? [placeOf("claude", home === usual() ? "default" : home)] : []];
      return {
        ids, renew: ids.at(-1)!, name: owner.emailAddress, workspace: null,
        async key(): ReturnType<Account["key"]> {
          const [item, file] = await Promise.all([fromKeychain(itemOf(home), Keys), readJson(join(home, ".credentials.json"), Keys)]);
          // somebody else may have signed in since
          if ((await signedIn())?.accountUuid !== owner.accountUuid) return { none: "signed_out" };
          // where Claude cannot write the keychain it renews the file alone
          const keys = [item, file].flatMap((own) => own && own !== "locked" ? [own.claudeAiOauth] : []);
          const live = keys.filter(({ expiresAt }) => !ended(expiresAt)).sort((a, b) => (b.expiresAt ?? Infinity) - (a.expiresAt ?? Infinity) || 0)[0];
          // "max" is said of both of its sizes, and only the tier tells them apart
          return live ? { key: live.accessToken, plan: live.subscriptionType === "max" && live.rateLimitTier === "default_claude_max_20x" ? "ultra" : live.subscriptionType ?? null } : { none: item === "locked" ? item : "signed_out" };
        },
        async shown() {
          const path = join(homedir(), ".herdr", "statusline-last.json"), read = await stat(path).then(({ mtimeMs }) => mtimeMs, () => 0), told = Date.now() - read < OLD_MS ? await readJson(path, Shown) : null;
          if (told?._herdr.account.id !== owner.accountUuid) return null;
          const windows = ([["session", told.rate_limits.five_hour], ["week", told.rate_limits.seven_day]] as const).flatMap(([span, part]) => {
            const resets = part?.resets_at ? part.resets_at * 1000 : null;
            return part && (resets === null || resets > Date.now()) ? [{ span, of: null, used: part.used_percentage / 100, resets }] : [];
          });
          return windows.length > 0 ? { windows, read } : null;
        },
      };
    }));
    return found.flatMap((account) => account ?? []);
  },

  async read(ask) {
    const usage = Usage.parse(await ask("https://api.anthropic.com/api/oauth/usage", { "anthropic-beta": "oauth-2025-04-20" }));
    const windows: Limit["windows"] = [];
    const add = (span: "session" | "week", of: string | null, percent: number | null | undefined, resets: string | null | undefined): void => {
      if (typeof percent === "number" && !windows.some((known) => known.span === span && known.of === of)) windows.push({ span, of, used: percent / 100, resets: time(resets) });
    };
    for (const [span, of, part] of [["session", null, usage.five_hour], ["week", null, usage.seven_day], ["week", "Opus", usage.seven_day_opus], ["week", "Sonnet", usage.seven_day_sonnet]] as const) add(span, of, part?.utilization, part?.resets_at);
    // the rows that Claude Code's own /usage shows: one model's week is only here
    for (const { kind, group, percent, resets_at, scope } of (usage.limits ?? []).flatMap((row) => Row.safeParse(row).data ?? [])) {
      const of = scope?.model?.display_name ?? scope?.surface?.display_name ?? null, span = [kind, group].map((name) => /^(?:session|week)/.exec(name ?? "")?.[0]).find(Boolean);
      // one that is about something, and does not say what, is not the one for all
      if (span && (of !== null || kind === "session" || kind === "weekly_all")) add(span as "session" | "week", of, percent, resets_at);
    }
    const extra = usage.extra_usage, currency = extra?.currency?.toUpperCase() ?? "USD";
    const whole = (cents: number | null | undefined): number | null => typeof cents === "number" ? cents / 10 ** (new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2) : null;
    return { plan: null, windows, extra: extra?.is_enabled ? { currency, used: whole(extra.used_credits), most: whole(extra.monthly_limit), left: null } : null };
  },
};
