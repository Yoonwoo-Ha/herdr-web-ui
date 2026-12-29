import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { join } from "node:path";
import * as z from "zod/mini";
import type { Account, Limits } from "../agent.ts";
import { digestOf, placeOf, readJson } from "../homes.ts";
import { momentOf, Num, numberOf, shareOf } from "../numbers.ts";
import { folderOf, storeOf } from "./records.ts";

const MAKER = "https://opencode.ai";
const Key = z.object({ type: z.literal("key"), key: z.string() });
const SignIn = z.object({
  type: z.literal("oauth"), access: z.string(), expires: Num,
  metadata: z.nullish(z.object({ accountID: z.nullish(z.string()), email: z.nullish(z.string()), orgID: z.nullish(z.string()), server: z.nullish(z.string()) })),
});
const Old = z.record(z.string(), z.unknown());
const OldKey = z.object({ type: z.literal("api"), key: z.string() });
const Part = z.nullish(z.object({ percent: Num, resetsAt: Num }));
const Usage = z.object({ plan: z.nullish(z.string()), usage: z.nullish(z.object({ rolling: Part, weekly: Part, monthly: Part })) });

interface Row { id: string; label: string | null; active: number | null; value: string | null }
type Found = { place: string; key: string } | { place: string; signIn: z.infer<typeof SignIn>; row: Row };

/** The sign-ins OpenCode uses: a key of its Go plan, else of Zen, and the console's. An active key goes before the console. */
async function found(): Promise<Found[]> {
  const path = storeOf(), folder = folderOf();
  let known = false, all: Found[] = [];
  try {
    using store = new Database(path, { readonly: true, create: false });
    store.run("PRAGMA busy_timeout = 250");
    known = store.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('session_v2', 'credential')").get()!.n === 2;
    const rows = known ? ["opencode-go", "opencode"].flatMap((name) => store.query<Row, [string]>("SELECT id, label, active, CASE WHEN length(value) < 65536 THEN value END AS value FROM credential WHERE integration_id = ? ORDER BY active DESC, time_created DESC, id DESC LIMIT 1").get(name) ?? []) : [];
    const values = rows.map((row) => { try { return { row, value: JSON.parse(row.value ?? "") as unknown }; } catch { return { row, value: null }; } });
    const key = values.flatMap(({ row, value }) => { const { data } = Key.safeParse(value); return data ? [{ row, key: data.key }] : []; })[0];
    const signIn = values.flatMap(({ row, value }) => { const { data } = SignIn.safeParse(value); return data && row.active === 1 ? [{ row, signIn: data }] : []; })[0];
    // a key that was taken over from the old file does not hide a sign-in
    all = [...signIn && (!key || key.row.active === null) ? [{ place: `${folder}#oauth`, ...signIn }] : [], ...key ? [{ place: folder, key: key.key }] : []];
  } catch { /* another version's store, or none */ }
  if (all.some((one) => "key" in one)) return all;
  // the file of the version before: the store took it over once, and may have been signed out since
  const old = known ? null : await readJson(join(folder, "auth.json"), Old), key = ["opencode-go", "opencode"].flatMap((name) => OldKey.safeParse(old?.[name]).data?.key ?? [])[0];
  if (key) return [{ place: folder, key }];
  const [signIn] = all, given = process.env["OPENCODE_API_KEY"];
  return given && !(signIn && "signIn" in signIn && ownerOf(signIn).workspace && !isOver(signIn.signIn)) ? [...all, { place: "env", key: given }] : all;
}

const isOver = ({ expires }: z.infer<typeof SignIn>): boolean => (numberOf(expires) ?? Infinity) <= Date.now();

/** Whose it is. Only a sign-in to the maker's own console has a workspace that may be asked about. */
function ownerOf(one: Found): Pick<Account, "ids" | "name" | "workspace" | "here" | "whose"> {
  // a key names nobody
  if ("key" in one) return { ids: [placeOf("opencode", one.place)], name: "OpenCode Go", workspace: null, here: true, whose: digestOf(one.key) };
  const { metadata } = one.signIn, server = (metadata?.server ?? `${MAKER}/console`).replace(/^https:\/\/console\.opencode\.ai(?=\/|$)/, MAKER), origin = URL.parse(server)?.origin, own = origin === MAKER;
  const who = [metadata?.accountID, metadata?.orgID].filter(Boolean).join("__") || one.row.id, id = own ? who : `${createHash("sha256").update(origin ?? server).digest("hex")}:${who}`;
  const isSure = !!metadata?.accountID && !!metadata.orgID;
  return { ids: isSure ? [`opencode:${id}`] : [placeOf("opencode", one.place), `opencode:${id}`], name: metadata?.email ?? one.row.label ?? "OpenCode", workspace: own ? metadata?.orgID ?? null : null, ...isSure && own ? {} : { here: true, whose: isSure ? id : [id, one.row.id, metadata?.email].join() } };
}

export const limits: Limits = {
  accounts: async () => (await found()).map((one): Account => {
    const owner = ownerOf(one);
    return { ...owner, async key() {
      const now = (await found()).find(({ place }) => place === one.place);
      const whose = now && ownerOf(now);
      if (!now || whose?.ids.join() !== owner.ids.join() || whose.whose !== owner.whose) return { none: "signed_out" };
      if ("key" in now) return { key: now.key };
      return isOver(now.signIn) ? { none: "signed_out" } : { key: now.signIn.access };
    } };
  }),

  async read(ask, { ids, workspace }) {
    // a sign-in is an account also without the plan; a key without it is none
    const none = ids[0] === placeOf("opencode", folderOf()) || ids[0] === placeOf("opencode", "env") ? null : { plan: null, windows: [], extra: null };
    if (none && !workspace) return none;
    const told = await ask(`${MAKER}/zen/go/v1/usage`, workspace ? { "x-opencode-org-id": workspace } : {}).catch((error: { status?: number }) => { if (error.status === 403) return null; throw error; });
    if (told === null) return none;
    const { plan, usage } = Usage.parse(told);
    return { plan: plan ?? "Go", extra: null, windows: ([["session", usage?.rolling], ["week", usage?.weekly], ["month", usage?.monthly]] as const).flatMap(([span, part]) => {
      const used = numberOf(part?.percent);
      return used === null ? [] : [{ span, of: null, used: shareOf(used), resets: momentOf(part?.resetsAt) }];
    }) };
  },
};
