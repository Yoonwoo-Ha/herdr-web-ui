import { stat } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import type { Limit } from "../../wire/v1.ts";
import type { Limits } from "../agent.ts";
import { homedir, placeOf, readJson, run } from "../homes.ts";
import { momentOf, Num, numberOf, shareOf } from "../numbers.ts";

// Google lets others run this program as it is, but not use its sign-in (https://antigravity.google/docs/faq): what it
// keeps is never read, and nobody but the program itself is asked.

const Bucket = z.object({ bucketId: z.nullish(z.string()), id: z.nullish(z.string()), window: z.nullish(z.string()), displayName: z.nullish(z.string()), display_name: z.nullish(z.string()), remainingFraction: Num, remaining_fraction: Num, resetTime: Num, reset_time: Num });
const Group = z.object({ displayName: z.nullish(z.string()), display_name: z.nullish(z.string()), buckets: z.nullish(z.array(Bucket)) });
const Usage = z.object({ status: z.string(), command: z.nullish(z.object({ data: z.nullish(z.object({ groups: z.nullish(z.array(Group)) })) })) });

type Span = Limit["windows"][number]["span"];
/** What a bucket is about, by its id; one that is not here says it by its own name. */
const BUCKETS: Readonly<Record<string, readonly [Span, string | null]>> = { "gemini-5h": ["session", null], "gemini-weekly": ["week", null], "3p-5h": ["session", "Other models"], "3p-weekly": ["week", "Other models"] };
const SPANS: Readonly<Record<string, Span>> = { "5h": "session", daily: "day", day: "day", weekly: "week", week: "week", monthly: "month", month: "month" };
const spanIn = (name: string | null | undefined): Span | undefined => SPANS[/(?:^|[-_ ])(5h|daily|day|weekly|week|monthly|month)$/i.exec(name ?? "")?.[1]?.toLowerCase() ?? ""];

const folder = (): string => process.env["ANTIGRAVITY_APP_DATA_DIR"] || join(homedir(), ".gemini", "antigravity-cli");
/** With a key of the Gemini API it has no allowance to tell of. */
const hasOwnKey = async (): Promise<boolean> => (await readJson(join(folder(), "settings.json"), z.object({ modelProvider: z.string() })))?.modelProvider === "gemini";

/** How often in a row it did not answer. One that never did is not signed in, and one that did shall keep its numbers for a while. */
let misses = Infinity;

export const limits: Limits = {
  accounts: async () => await stat(folder()).then(() => true, () => false) && !await hasOwnKey()
    ? [{ ids: [placeOf("antigravity", "cli"), "antigravity:cli"], name: "Antigravity", workspace: null, here: true, key: () => Promise.resolve({ none: "signed_out" }) }] : [],

  async read(_ask, _account, check) {
    const version = await run(["agy", "--version"], 2_000).then((text) => /\d+\.\d+\.\d+/.exec(text ?? "")?.[0] ?? "0.0.0"), since = (first: string): boolean => Bun.semver.order(version, first) >= 0;
    if (await hasOwnKey()) return null;
    check?.();
    const text = await run(since("1.5.22") ? ["agy", "usage", "--json"] : ["agy", "--print", "/usage", "--output-format", "json", "--print-timeout", "20s"], 23_000);
    // somebody may have turned to a key meanwhile
    if (await hasOwnKey()) return null;
    check?.();
    let told: unknown;
    try { told = JSON.parse(text ?? ""); } catch {
      misses += 1;
      if (misses > 3) return null;
      throw new Error("The program did not answer");
    }
    const { data } = Usage.safeParse(told), windows = data?.status !== "SUCCESS" ? [] : (data.command?.data?.groups ?? []).flatMap((group) => (group.buckets ?? []).flatMap((bucket): Limit["windows"] => {
      const id = bucket.bucketId ?? bucket.id ?? "", span = BUCKETS[id]?.[0] ?? spanIn(bucket.window) ?? spanIn(id), left = numberOf(bucket.remainingFraction ?? bucket.remaining_fraction);
      const of = BUCKETS[id] ? BUCKETS[id][1] : bucket.displayName ?? bucket.display_name ?? group.displayName ?? group.display_name ?? id;
      return span && left !== null ? [{ span, of, used: shareOf(100 - left * 100), resets: momentOf(bucket.resetTime ?? bucket.reset_time) }] : [];
    }));
    misses = windows.length > 0 ? 0 : Infinity;
    if (windows.length === 0) return null;
    const name = since("1.6.1") ? /^Signed in as (\S{1,250}@\S+) \(Google OAuth\)\.$/.exec(await run(["agy", "login", "--status"], 2_000) ?? "")?.[1] : undefined;
    return { plan: null, windows, extra: null, ...name ? { name } : {} };
  },
};
