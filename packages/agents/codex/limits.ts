import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import type { Limit } from "../../wire/v1.ts";
import type { Account, Limits } from "../agent.ts";
import { claims, digestOf, eachKey, fromKeychain, homedir, homesOf, named, placeOf, readJson } from "../homes.ts";
import { momentOf, Num, numberOf, shareOf, spanOf } from "../numbers.ts";

const OLD_MS = 6 * 3_600_000, HEAD_CAP = 262_144;
const Keys = z.object({ tokens: z.object({ access_token: z.string(), id_token: z.nullish(z.string()), account_id: z.nullish(z.string()) }) });
const Claims = z.object({
  exp: z.nullish(z.number()), email: z.nullish(z.string()),
  "https://api.openai.com/auth": z.nullish(z.object({ chatgpt_account_id: z.nullish(z.string()), chatgpt_user_id: z.nullish(z.string()), user_id: z.nullish(z.string()), chatgpt_account_user_id: z.nullish(z.string()) })),
  "https://api.openai.com/profile": z.nullish(z.object({ email: z.nullish(z.string()) })),
});
const Meta = z.object({
  type: z.literal("session_meta"),
  payload: z.object({ model_provider: z.nullish(z.string()), creator_account_id: z.nullish(z.string()), creator_user_id: z.nullish(z.string()) }),
});
const Slot = z.nullish(z.object({ used_percent: Num, window_minutes: Num, resets_at: Num }));
const Rollout = z.object({
  timestamp: z.nullish(z.string()), type: z.literal("event_msg"),
  payload: z.object({ type: z.literal("token_count"), rate_limits: z.nullish(z.object({ limit_id: z.nullish(z.string()), limit_name: z.nullish(z.string()), primary: Slot, secondary: Slot })) }),
});
const parseLine = (line: string): unknown => { try { return JSON.parse(line); } catch { return null; } };

/** What Codex itself wrote in its newest recent rollout for this home. */
async function rolloutLimits(home: string, workspace: string | null, user: string | null): ReturnType<NonNullable<Account["shown"]>> {
  const base = join(home === "keychain" ? join(homedir(), ".codex") : home, "sessions");
  const top = async (dir: string): Promise<string[]> => (await readdir(dir).catch(() => [])).sort((a, b) => b.localeCompare(a)).slice(0, 2).map((name) => join(dir, name));
  const days = (await Promise.all((await Promise.all((await top(base)).map(top))).flat().map(top))).flat();
  const files = (await Promise.all(days.map(async (day) => (await readdir(day).catch(() => [])).filter((name) => name.startsWith("rollout-") && name.endsWith(".jsonl")).map((name) => join(day, name))))).flat();
  const recent = (await Promise.all(files.map(async (path) => { const info = await stat(path).catch(() => null); return info && Date.now() - info.mtimeMs < OLD_MS ? { path, at: info.mtimeMs, size: info.size } : []; }))).flat().sort((a, b) => b.at - a.at).slice(0, 8);
  for (const { path, at, size } of recent) {
    const head = await Bun.file(path).slice(0, Math.min(size, HEAD_CAP)).text().catch(() => ""), nl = head.indexOf("\n");
    if (nl < 0 && size > HEAD_CAP) continue;
    const meta = Meta.safeParse(parseLine(nl < 0 ? head : head.slice(0, nl))).data?.payload;
    const hasAccount = Boolean(meta?.creator_account_id), hasUser = Boolean(meta?.creator_user_id);
    if (meta?.model_provider !== "openai" || (!hasAccount && !hasUser)) continue;
    if ((hasAccount && meta.creator_account_id !== workspace) || (hasUser && meta.creator_user_id !== user)) continue;
    const tail = await Bun.file(path).slice(Math.max(0, size - 131_072), size).text().catch(() => ""), windows: Limit["windows"] = [];
    let read = 0;
    for (const line of tail.split("\n").reverse()) {
      if (!line.includes('"rate_limits"')) continue;
      const event = Rollout.safeParse(parseLine(line)).data, limits = event?.payload.rate_limits;
      if (!limits || (!limits.primary && !limits.secondary)) continue;
      const when = momentOf(event.timestamp) ?? at;
      if (Date.now() - when >= OLD_MS) continue;
      const of = limits.limit_id && limits.limit_id !== "codex" ? named(limits.limit_name) ?? limits.limit_id : null;
      for (const [part, fallback] of [[limits.primary, 300], [limits.secondary, 10_080]] as const) {
        const used = numberOf(part?.used_percent), mins = numberOf(part?.window_minutes);
        if (used === null || (mins !== null && mins <= 0)) continue;
        const span = spanOf((mins ?? fallback) * 60), resets = momentOf(part?.resets_at);
        if (!windows.some((one) => one.span === span && one.of === of)) { windows.push({ span, of, used: shareOf(used), resets, read: when }); read = Math.max(read, when); }
      }
      if (of === null && windows.length > 0) return { windows, read };
    }
    if (windows.length > 0) return { windows, read };
  }
  return null;
}

const Part = z.nullish(z.object({ used_percent: Num, limit_window_seconds: Num, reset_at: Num }));
const Rate = z.nullish(z.object({ primary_window: Part, secondary_window: Part }));
const Usage = z.object({
  plan_type: z.nullish(z.string()), rate_limit: Rate,
  additional_rate_limits: z.nullish(z.array(z.object({ limit_name: z.nullish(z.string()), metered_feature: z.nullish(z.string()), rate_limit: Rate }))),
  credits: z.nullish(z.object({ has_credits: z.nullish(z.boolean()), unlimited: z.nullish(z.boolean()), balance: Num })),
  rate_limit_reset_credits: z.nullish(z.object({ available_count: Num })),
});
/** So long Codex itself waits to be told when its resets end. */
const RESETS_MS = 5_000;
const Resets = z.object({ credits: z.array(z.object({ status: z.nullish(z.string()), expires_at: Num })) });

/** Whom the keychain had last: one that is locked for a while has not lost them. */
let lastInKeychain: [key: string, account: Account][] = [];

type Tokens = z.infer<typeof Keys>["tokens"];

/** Whose the tokens of `home` are. */
function owner(home: string, { access_token, id_token, account_id }: Tokens): Pick<Account, "ids" | "name" | "workspace" | "whose"> & { ends: number; user: string | null } {
  const own = Claims.safeParse(claims(access_token)).data, auth = own?.["https://api.openai.com/auth"];
  const workspace = named(account_id) ?? named(auth?.chatgpt_account_id), email = named(own?.["https://api.openai.com/profile"]?.email) ?? named(Claims.safeParse(claims(id_token ?? "")).data?.email);
  // what is left is one person's in one workspace; where the token does not say whose it is, it is known by its place
  const user = named(auth?.chatgpt_user_id) ?? named(auth?.user_id), id = named(auth?.chatgpt_account_user_id) ?? (user && workspace && `${user}__${workspace}`);
  return {
    // before it was known by its place it was known by whatever it said
    ids: [id ? `codex:${id}` : placeOf("codex", home), ...[workspace, ...id ? [] : [user, email]].flatMap((one) => one ? [`codex:${one}`] : [])],
    ...id ? {} : { whose: digestOf(access_token) }, name: email ?? home, workspace, ends: (own?.exp ?? Infinity) * 1000, user,
  };
}

export const limits: Limits = {
  inHub: true,
  async accounts(): Promise<Account[]> {
    const homes = [...await homesOf(".codex", process.env["CODEX_HOME"]), join(homedir(), ".config", "codex")];
    const account = (home: string, tokens: Tokens, read: () => Promise<Tokens | "locked" | undefined>): Account => {
      const { ends: _, user, ...own } = owner(home, tokens);
      return { ...own, renew: own.ids[0]!, shown: () => rolloutLimits(home, own.workspace, user), async key() {
        // Codex may have renewed it since, or be signed in as somebody else
        const now = await read();
        if (now === "locked") return { none: now };
        const whose = now && owner(home, now);
        return whose && whose.ids[0] === own.ids[0] && whose.name === own.name && whose.workspace === own.workspace && whose.ends > Date.now() ? { key: now.access_token } : { none: "signed_out" };
      } };
    };
    const found = (await Promise.all(homes.map(async (home): Promise<(readonly [string, Account])[]> => {
      const read = async (): Promise<Tokens | undefined> => (await readJson(join(home, "auth.json"), Keys))?.tokens, tokens = await read();
      return tokens ? [[tokens.access_token, account(home, tokens, read)]] : [];
    }))), all = found.flat();
    if (found[0]!.length > 0) return eachKey(all);
    // Codex can be told to keep those of its usual folder in the keychain
    const read = async () => { const item = await fromKeychain("Codex Auth", Keys); return item === "locked" ? item : item?.tokens; }, tokens = await read();
    if (tokens !== "locked") lastInKeychain = tokens ? [[tokens.access_token, account("keychain", tokens, read)]] : [];
    // the old Ovis does not look there where any folder has a file
    return eachKey([...lastInKeychain.map(([key, { renew, ...own }]) => [key, renew && all.length === 0 ? { ...own, renew } : own] as const), ...all]);
  },

  async read(ask, { workspace }) {
    const as: Record<string, string> = workspace ? { "chatgpt-account-id": workspace } : {}, usage = Usage.parse(await ask("https://chatgpt.com/backend-api/wham/usage", as));
    // a model that is counted by itself has windows of its own, by the name that Codex's /status has for it
    const rates = [{ of: null, rate: usage.rate_limit }, ...(usage.additional_rate_limits ?? []).flatMap(({ limit_name, metered_feature, rate_limit }) => (limit_name ?? metered_feature) ? [{ of: (limit_name ?? metered_feature)!, rate: rate_limit }] : [])];
    const windows = rates.flatMap(({ of, rate }) => [rate?.primary_window, rate?.secondary_window].flatMap((part) => {
      const used = numberOf(part?.used_percent), secs = numberOf(part?.limit_window_seconds);
      return used === null || (secs !== null && secs <= 0) ? [] : [{ span: spanOf(secs ?? 0), of, used: shareOf(used), resets: momentOf(part?.reset_at) }];
    }));
    const { credits } = usage, count = numberOf(usage.rate_limit_reset_credits?.available_count), left = numberOf(credits?.balance) ?? 0;
    // when they end is told elsewhere: without that their number is worth telling, and all else is not to wait for it
    const ends = count ? await Promise.race([
      ask("https://chatgpt.com/backend-api/wham/rate-limit-reset-credits", as).then((told) => Resets.parse(told).credits.flatMap(({ status, expires_at }) => status === "available" ? momentOf(expires_at) ?? [] : [])).catch(() => []), Bun.sleep(RESETS_MS).then(() => []),
    ]) : [];
    return {
      plan: usage.plan_type ?? null, windows, ...count !== null ? { spare: { count, ends: ends.sort((a, b) => a - b)[0] ?? null } } : {},
      extra: credits?.unlimited ? { currency: null, used: null, most: null, left: null, unlimited: true } : credits?.has_credits ? { currency: null, used: null, most: null, left: left > 0 ? left : null } : null,
    };
  },
};
