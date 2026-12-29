import { Database } from "bun:sqlite";
import { join } from "node:path";
import * as z from "zod/mini";
import type { Account, Limits } from "../agent.ts";
import { claims, configs, fromKeychain, homedir, readJson } from "../homes.ts";
import { momentOf, Num, numberOf, shareOf } from "../numbers.ts";

const Claims = z.object({ sub: z.string().check(z.regex(/\S/)), exp: z.nullish(z.number()) });
const Told = z.object({ authInfo: z.object({ email: z.string() }) });
const Usage = z.object({ billingCycleEnd: Num, planUsage: z.nullish(z.object({ limit: Num, remaining: Num, totalPercentUsed: Num, autoPercentUsed: Num, apiPercentUsed: Num })) });

interface SignIn { token: string; email: string | null; plan: string | null }

/** The app's sign-in, in the database it keeps its settings in. */
function fromApp(): SignIn | null {
  const path = join(process.platform === "darwin" ? join(homedir(), "Library", "Application Support") : configs(), "Cursor", "User", "globalStorage", "state.vscdb");
  try {
    using store = new Database(path, { readonly: true, create: false });
    const value = (name: string): string | null => { const kept = store.query<{ value: unknown }, [string]>("SELECT value FROM ItemTable WHERE key = ? AND length(value) < 65536").get(`cursorAuth/${name}`)?.value; return typeof kept === "string" ? kept : null; };
    const token = value("accessToken");
    return token ? { token, email: value("cachedEmail"), plan: value("stripeMembershipType") } : null;
  } catch { return null; }
}

/** The sign-in of cursor-agent, which keeps it in the keychain. */
async function fromProgram(): Promise<SignIn | "locked" | null> {
  const token = await fromKeychain("cursor-access-token", z.string());
  return token === null || token === "locked" ? token : { token, email: (await readJson(join(homedir(), ".cursor", "cli-config.json"), Told))?.authInfo.email ?? null, plan: null };
}

export const limits: Limits = {
  async accounts() {
    const found = await Promise.all([fromApp, fromProgram].map(async (read): Promise<Account[]> => {
      const kept = await read(), owner = kept && kept !== "locked" ? Claims.safeParse(claims(kept.token)).data : null;
      if (!owner || !kept || kept === "locked") return [];
      return [{ ids: [`cursor:${owner.sub}`], name: kept.email ?? owner.sub, workspace: null, async key() {
        const now = await read();
        if (now === "locked") return { none: now };
        const whose = now && Claims.safeParse(claims(now.token)).data;
        return whose && whose.sub === owner.sub && (whose.exp ?? Infinity) * 1000 > Date.now() ? { key: now.token, plan: now.plan } : { none: "signed_out" };
      } }];
    }));
    const all = found.flat();
    // both may be the same person's, and only one of them say the address
    return all.map((account) => ({ ...account, name: all.find(({ ids, name }) => ids[0] === account.ids[0] && name.includes("@"))?.name ?? account.name }));
  },

  async read(ask) {
    const { planUsage: plan, billingCycleEnd } = Usage.parse(await ask("https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage", { "connect-protocol-version": "1" }, {}));
    const most = numberOf(plan?.limit), left = numberOf(plan?.remaining), all = numberOf(plan?.totalPercentUsed) ?? (most && left !== null ? (most - left) / most * 100 : null);
    // all of the plan, then its two parts: Cursor's own models and the others
    const parts = [[null, all], ["Cursor models", numberOf(plan?.autoPercentUsed)], ["Other models", numberOf(plan?.apiPercentUsed)]] as const;
    return { plan: null, extra: null, windows: parts.flatMap(([of, used]) => used === null ? [] : [{ span: "month" as const, of, used: shareOf(used), resets: momentOf(billingCycleEnd) }]) };
  },
};
