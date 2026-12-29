import { join } from "node:path";
import * as z from "zod/mini";
import type { Limit } from "../../wire/v1.ts";
import type { Account, Limits } from "../agent.ts";
import { configs, digestOf, named, placeOf, readJson, run } from "../homes.ts";
import { momentOf, Num, numberOf, shareOf } from "../numbers.ts";

const Editors = z.record(z.string(), z.object({ oauth_token: z.string(), user: z.nullish(z.string()) }));
const Hosts = z.object({ "github.com": z.object({ user: z.nullish(z.string()), users: z.nullish(z.record(z.string(), z.unknown())) }) });
const Quota = z.nullish(z.object({ entitlement: Num, percent_remaining: Num, unlimited: z.nullish(z.boolean()) }));
const Counts = z.nullish(z.object({ chat: Num, completions: Num }));
const Usage = z.object({
  login: z.nullish(z.string()),
  copilot_plan: z.nullish(z.string()), access_type_sku: z.nullish(z.string()), quota_reset_date: Num, limited_user_reset_date: Num,
  quota_snapshots: z.nullish(z.object({ premium_interactions: Quota, chat: Quota, completions: Quota })), limited_user_quotas: Counts, monthly_quotas: Counts,
});

/** Whose a key is, as GitHub said: an editor need not write it down, and people rename themselves. Kept as long as this runs. */
const logins = new Map<string, string>();
/** The key an account was asked about with last. */
const used = new Map<string, string>();
const idOf = (user: string): string => `copilot:${user.toLowerCase()}`;
/** What else it may be hidden by. */
const alsoOf = (key: string | undefined): string[] => { const login = logins.get(key ?? ""); return login ? [idOf(login)] : []; };

/** Who is signed in to Copilot in an editor. GitHub gives everybody Copilot Free, so its own program alone is no sign of using it. */
let inEditors: ReadonlySet<string> = new Set();

/** The accounts of GitHub's program. It keeps their names in a file; to list them itself, it would ask GitHub about each. */
async function ofGh(): Promise<string[]> {
  const folder = process.env["GH_CONFIG_DIR"] || (process.platform === "win32" ? join(process.env["APPDATA"] ?? "", "GitHub CLI") : join(configs(), "gh"));
  try {
    const { user, users } = Hosts.parse(Bun.YAML.parse(await Bun.file(join(folder, "hosts.yml")).text()))["github.com"];
    return [...new Set([...user ? [user] : [], ...Object.keys(users ?? {})])];
  } catch { return []; }
}

export const limits: Limits = {
  async accounts() {
    const files = ["apps.json", "hosts.json"].map((name) => join(configs(), "github-copilot", name)), known = new Set<string>();
    const kept = (await Promise.all(files.map(async (file) => Object.entries(await readJson(file, Editors) ?? {}).map(([host, signIn]) => ({ file, host, ...signIn }))))).flat().sort((a, b) => Number(!named(a.user)) - Number(!named(b.user)));
    let unnamed = 0;
    const editors = kept.filter(({ host, oauth_token: key }) => /^github\.com(?::|$)/.test(host) && !known.has(key) && known.add(key)).map(({ file, host, user: written, oauth_token: key }): Account => {
      const user = named(written), nth = user ? 0 : ++unnamed, id = user ? idOf(user) : placeOf("copilot", `github#${nth}`), login = user ?? logins.get(key);
      return {
        ids: [id, ...alsoOf(key)], name: login ?? "GitHub", workspace: login ? null : `${nth}`, ...login ? {} : { here: true }, ...user ? {} : { whose: digestOf(key) },
        async key() {
          const now = (await readJson(file, Editors))?.[host];
          // another one may be of somebody who is hidden: the next look finds out
          if (!now || named(now.user) !== user || now.oauth_token !== key) return { none: "signed_out" };
          used.set(id, key);
          return { key, as: "token" };
        },
      };
    });
    inEditors = new Set(editors.flatMap(({ ids }) => ids));
    return [...editors, ...(await ofGh()).map((user): Account => ({
      ids: [idOf(user), ...alsoOf(used.get(idOf(user)))], name: user, workspace: null,
      async key() {
        const key = await run(["gh", "auth", "token", "--hostname", "github.com", "--user", user]);
        if (key) used.set(idOf(user), key);
        return key ? { key, as: "token" } : { none: "signed_out" };
      },
    }))];
  },

  async read(ask, { ids }) {
    const known = (login?: string | null): boolean => [...ids, ...login ? [idOf(login)] : []].some((id) => inEditors.has(id));
    const told = await ask("https://api.github.com/copilot_internal/user", {
      "user-agent": "GitHubCopilotChat/0.26.7", "editor-version": "vscode/1.96.2", "editor-plugin-version": "copilot-chat/0.26.7", "x-github-api-version": "2025-04-01",
    }).catch((error: { status?: number }) => {
      // no Copilot there; and one that GitHub's program was signed in to once is no account of it either
      const { status } = error;
      if (status === 404 || (status === 401 || status === 403) && !known()) return null;
      throw error;
    });
    if (told === null) return null;
    const usage = Usage.parse(told), plan = usage.access_type_sku?.includes("free") ? "free" : usage.copilot_plan ?? null, login = named(usage.login), key = used.get(ids[0] ?? "");
    if (login && key) logins.set(key, login);
    if (plan === "free" && !known(login)) return null;
    const windows: Limit["windows"] = [], resets = momentOf(usage.quota_reset_date);
    for (const [of, quota] of [["Premium", usage.quota_snapshots?.premium_interactions], ["Chat", usage.quota_snapshots?.chat], ["Completions", usage.quota_snapshots?.completions]] as const) {
      const left = numberOf(quota?.percent_remaining);
      if (!quota?.unlimited && (numberOf(quota?.entitlement) ?? 0) > 0 && left !== null) windows.push({ span: "month", of, used: shareOf(100 - left), resets });
    }
    // Copilot Free says how many are left of how many
    for (const [of, name] of [["Chat", "chat"], ["Completions", "completions"]] as const) {
      const most = numberOf(usage.monthly_quotas?.[name]), left = numberOf(usage.limited_user_quotas?.[name]);
      if (most && left !== null && !windows.some((window) => window.of === of)) windows.push({ span: "month", of, used: shareOf((most - left) / most * 100), resets: momentOf(usage.limited_user_reset_date) ?? resets });
    }
    return { plan, windows, extra: null, ...login ? { name: login, ids: [idOf(login)] } : {} };
  },
};
