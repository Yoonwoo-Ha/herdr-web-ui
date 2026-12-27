import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { UsageWindow } from "../../../../packages/protocol/protocol.ts";
import { opencodeDatabasePath } from "../../agents/opencode/opencode.ts";
import { MAX_READ_BYTES, USER_AGENT, type SignIn, type Found, type Reading, type UsageProvider, UsageHttpError, type Json, record, text, number, percent, parseJson, readText, isoTime, requestJson } from "./usage-read.ts";

// ---- OpenCode Go: the sign-in OpenCode 2 keeps in its own store, else <XDG data>/opencode/auth.json, else OPENCODE_API_KEY ----

/** OpenCode's service may hold the write lock for a moment; a read waits this long, never more. */
const OPENCODE_DB_BUSY_TIMEOUT_MS = 250;

const OPENCODE_ORIGIN = "https://opencode.ai";
/** the console a sign-in is for when it names none, as OpenCode 2.4.1 defaults it; it reads `console.opencode.ai` as this too */
const OPENCODE_CONSOLE = `${OPENCODE_ORIGIN}/console`;

/**
 * A device or browser sign-in to the OpenCode console: `{"type":"oauth","access":…,"expires":…}`, its
 * `metadata` naming the account (`accountID`, `email`), the workspace (`orgID`) and the console
 * (`server`). OpenCode 2.4.1 asks the Go endpoint with the access token and the workspace in
 * `x-opencode-org-id`, and asks nothing without a workspace. The token goes to opencode.ai alone:
 * a sign-in to another console is listed without limits. An account is one person in one workspace;
 * a sign-in that names neither is known by its row, and by the row's label when it names no email.
 */
function opencodeOauth(entry: Json, row: { id: string | null; label: string | null }): SignIn | null {
  const token = text(entry["access"]);
  if (!token) return null;
  const metadata = record(entry["metadata"]);
  const accountIdPart = text(metadata["accountID"]);
  const org = text(metadata["orgID"]);
  const id = [accountIdPart, org].filter(Boolean).join("__") || row.id;
  const server = (text(metadata["server"]) ?? OPENCODE_CONSOLE).replace(/^https:\/\/console\.opencode\.ai(?=\/|$)/, OPENCODE_CONSOLE);
  const origin = URL.parse(server)?.origin;
  const publicConsole = origin === OPENCODE_ORIGIN;
  // Console account and workspace IDs are local to their issuer. Keep non-public server names out of reports.
  const accountId = id && !publicConsole ? `${createHash("sha256").update(origin ?? server).digest("hex")}:${id}` : id;
  // Require both a person accountID and orgID before treating an OpenCode sign-in as cross-PC shared;
  // org-only (`wrk_1`) or local SQLite row IDs (`cred_a`) stay local-only so distinct members never collide.
  const verifiedShared = Boolean(accountIdPart && org);
  return {
    token, expiresAt: number(entry["expires"]), opencodeOrg: publicConsole ? org : null,
    account: accountId ? { id: accountId, label: text(metadata["email"]) ?? row.label, ...(!verifiedShared ? { localOnly: true, ...(accountIdPart || text(metadata["email"]) ? { person: true } : {}) } : {}) } : null,
  };
}

/**
 * OpenCode 2 keeps provider credentials itself, in the `credential` table of the store
 * `apps/host/agents/opencode/opencode.ts` reads: a key is `{"type":"key","key":…}`, a console sign-in an OAuth value
 * (opencodeOauth). `auth.json` is the file OpenCode 1 wrote and 2 leaves standing, holding the key
 * the service has since replaced, so reading it alone reports a signed-in CLI as expired. The Go key
 * is read first, then the Zen key: the Go endpoint takes any console key, and answers 403 for one
 * without a Go subscription. A row is chosen as OpenCode chooses it: the active one, else the newest
 * (rows it imported from `auth.json` carry no flag). An active key takes precedence over OAuth, but
 * an imported key does not hide an active sign-in. OpenCode keeps the rows of earlier OAuth sign-ins,
 * so only an active OAuth row counts. The store is OpenCode 2's when it has `session_v2`, as
 * `apps/host/agents/opencode/opencode.ts` tells them apart: 1.x stores have an empty `credential` table too. Null when
 * the file is not OpenCode 2's store (absent, OpenCode 1's, unreadable). A known store suppresses
 * the old auth.json even when the store has no sign-in or its credentials cannot be read.
 * A value past MAX_READ_BYTES is not read, as for the files.
 */
function opencodeStore(path: string | null): { key: string | null; oauth: SignIn | null } | null {
  if (path === null) return null;
  let db: Database | undefined;
  let known = false;
  try {
    db = new Database(path, { readonly: true, create: false });
    db.exec(`PRAGMA busy_timeout = ${OPENCODE_DB_BUSY_TIMEOUT_MS}`);
    const tables = db.query("select count(*) as n from sqlite_master where type = 'table' and name in ('session_v2', 'credential')").get() as { n: number };
    if (tables.n < 2) return null;
    known = true;
    const selected = db.query("select id, label, active, case when length(value) <= ? then value end as value from credential where integration_id = ? order by active desc, time_created desc, id desc limit 1");
    let key: { token: string; unflagged: boolean } | null = null;
    let oauth: SignIn | null = null;
    for (const provider of ["opencode-go", "opencode"]) {
      const row = selected.get(MAX_READ_BYTES, provider) as { id?: unknown; label?: unknown; active?: unknown; value?: unknown } | null;
      const entry = record(parseJson(text(row?.value ?? null)));
      const token = entry["type"] === "key" ? text(entry["key"]) : null;
      if (token) key ??= { token, unflagged: row?.active === null };
      if (entry["type"] === "oauth" && row?.active === 1) oauth ??= opencodeOauth(entry, { id: text(row.id), label: text(row.label) });
    }
    return { key: key?.token ?? null, oauth: !key || key.unflagged ? oauth : null };
  } catch {
    // no file or not a database: not a store this reader knows; OpenCode 2's store that will not
    // answer now (busy past the timeout, damaged) still holds no key its old auth.json can stand in for
    return known ? { key: null, oauth: null } : null;
  } finally {
    db?.close();
  }
}

/**
 * OpenCode keeps every sign-in in that one file, keyed by provider id; an API key is
 * `{ type: "api", key }` and names no account.
 */
function opencodeSignIn(source: string | null): SignIn | null {
  const root = record(parseJson(source));
  for (const provider of ["opencode-go", "opencode"]) {
    const entry = record(root[provider]);
    const token = entry["type"] === "api" ? text(entry["key"]) : null;
    if (token) return { token, expiresAt: null };
  }
  return null;
}

export const opencode: UsageProvider = {
  id: "opencode",
  async signIns(ctx) {
    // xdg-basedir, as OpenCode resolves it: XDG_DATA_HOME, else ~/.local/share, on macOS too
    const dir = join(ctx.env["XDG_DATA_HOME"] || join(ctx.home, ".local", "share"), "opencode");
    const store = opencodeStore(opencodeDatabasePath(ctx.env, ctx.home));
    const oauth = store?.oauth;
    const found: Found[] = [];
    if (oauth) found.push({ ...oauth, source: `${dir}#oauth` });
    if (store?.key) {
      found.push({ token: store.key, expiresAt: null, source: dir });
      return found;
    }
    // OpenCode 2 imports auth.json once. The old file must not undo a sign-out in its current store.
    const file = store ? null : opencodeSignIn(readText(join(dir, "auth.json")));
    if (file) return [{ ...file, source: dir }];
    // An expired sign-in is still listed, but cannot supply limits in place of the environment key.
    const token = text(ctx.env["OPENCODE_API_KEY"]);
    if (token && (!oauth?.opencodeOrg || (oauth.expiresAt !== null && oauth.expiresAt <= ctx.now()))) {
      found.push({ token, expiresAt: null, source: "env" });
    }
    return found;
  },
  async read(ctx, signIn) {
    // a key names no account, so one without Go is not listed; an OAuth sign-in is an account,
    // signed in whether or not it has Go, or a workspace to ask about
    const signedIn: Reading | null = signIn.opencodeOrg === undefined ? null : { plan: null, windows: [] };
    if (signIn.opencodeOrg === null) return signedIn;
    let body: Json;
    try {
      body = await requestJson(ctx, `${OPENCODE_ORIGIN}/zen/go/v1/usage`, {
        ...(signIn.opencodeOrg ? { redirect: "manual" } as const : {}),
        headers: {
          authorization: `Bearer ${signIn.token}`, accept: "application/json", "user-agent": USER_AGENT,
          ...(signIn.opencodeOrg ? { "x-opencode-org-id": signIn.opencodeOrg } : {}),
        },
      });
    } catch (error) {
      if (error instanceof UsageHttpError && error.status === 403) return signedIn;
      throw error;
    }
    const usage = record(body["usage"]);
    const windows: UsageWindow[] = [];
    const rolling = record(usage["rolling"]);
    const rollingPercent = number(rolling["percent"]);
    if (rollingPercent !== null) {
      windows.push({ kind: "session", scope: null, used_percent: percent(rollingPercent), resets_at: isoTime(rolling["resetsAt"]), starts_at: null });
    }
    const weekly = record(usage["weekly"]);
    const weeklyPercent = number(weekly["percent"]);
    if (weeklyPercent !== null) {
      windows.push({ kind: "week", scope: null, used_percent: percent(weeklyPercent), resets_at: isoTime(weekly["resetsAt"]), starts_at: null });
    }
    const monthly = record(usage["monthly"]);
    const monthlyPercent = number(monthly["percent"]);
    if (monthlyPercent !== null) {
      windows.push({ kind: "month", scope: null, used_percent: percent(monthlyPercent), resets_at: isoTime(monthly["resetsAt"]), starts_at: null });
    }
    return { plan: text(body["plan"]) ?? "Go", windows };
  },
};
