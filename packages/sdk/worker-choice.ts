import type { Json, JsonObject } from "../fap-link/link.ts";
import { BACKGROUND_PERMISSIONS, type BackgroundTaskStart } from "../protocol/native-task.ts";
import type { UsageProviderId, UsageReport, UsageWindow } from "../protocol/usage.ts";

export type WorkerChoice = {
  readonly agent: string;
  readonly surface: string;
  readonly model?: string | undefined;
};

const object = (value: Json | undefined): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A duplicate row cannot prove which set of capabilities a launch would get. */
function available(rows: Json | undefined, id: string): JsonObject | undefined {
  if (!Array.isArray(rows)) return undefined;
  const matches = rows.filter((row: Json) => object(row) && row["id"] === id);
  const row: Json | undefined = matches[0];
  if (matches.length !== 1 || !object(row) || row["available"] !== true) return undefined;
  const account = row["account"];
  return object(account) && account["signed_in"] === false ? undefined : row;
}

const PROVIDERS = new Map<string, UsageProviderId>([
  ["claude", "claude"], ["claude-acp", "claude"], ["codex", "codex"],
  ["agy", "antigravity"], ["agy-acp", "antigravity"],
]);

// Same freshness interval as the host's usage reader. An old snapshot cannot rule a worker out.
const FRESH_MS = 5 * 60_000;

function exhausted(agent: string, harness: JsonObject, surface: JsonObject, usage: UsageReport | undefined, now: number, activeKey: string | undefined): boolean {
  const provider = PROVIDERS.get(agent);
  if (!activeKey || !provider || !usage || !Array.isArray(usage.providers) || harness["origin"] === "external") return false;
  // A hidden account may still be the one the harness uses for its next turn.
  if (usage.removed?.some(row => row.id === provider)) return false;
  // A provider name, plan or login kind alone cannot identify the account a method will use.
  for (const account of [surface["account"], harness["account"]]) {
    if (!object(account)) continue;
    if (account["kind"] !== undefined && account["kind"] !== (provider === "codex" ? "chatgpt" : "oauth")) return false;
  }
  const rows = usage.providers.filter(row => row.id === provider);
  const row = rows[0];
  if (!row || rows.length !== 1 || row.problem !== null || row.read_on !== undefined || row.recorded
    || typeof row.key !== "string" || row.key !== activeKey || row.key.startsWith(provider + ":cliproxy:")
    || !row.checked_at || !Array.isArray(row.windows)) return false;
  // Enabled extra usage may still fund a turn. An unknown balance is inconclusive, too.
  const credits = row.credits;
  if (credits?.kind === "balance" && (credits.unlimited || credits.balance === null || credits.balance !== 0)) return false;
  if (credits?.kind === "spend" && (credits.used === null || credits.limit === null
    || !Number.isFinite(credits.used) || !Number.isFinite(credits.limit) || credits.used < credits.limit)) return false;
  const checked = Date.parse(row.checked_at);
  const observed = usage.server_time === undefined ? now : Date.parse(usage.server_time);
  const fresh = (at: number) => at <= observed && observed - at < FRESH_MS && at <= now && now - at < FRESH_MS;
  if (!fresh(checked)) return false;
  return row.windows.some((window: UsageWindow) => {
    if (window.scope !== null || window.read_on !== undefined || window.used_percent !== 100) return false;
    const at = window.checked_at === undefined ? checked : Date.parse(window.checked_at);
    return fresh(at) && (window.starts_at === null || Date.parse(window.starts_at) <= at)
      && (window.resets_at === null || Date.parse(window.resets_at) > Math.max(now, observed));
  });
}

/**
 * Choose once, before dispatch. The caller supplies acceptable alternatives in preference order.
 * Missing or ambiguous usage is inconclusive. A later error can never authorize another launch.
 */
export function chooseWorker(
  choices: readonly WorkerChoice[],
  permission: BackgroundTaskStart["permission"],
  catalog: JsonObject,
  usage: UsageReport | undefined,
  now: number,
  activeQuotaKey?: (choice: WorkerChoice) => string | undefined,
): WorkerChoice | undefined {
  if (catalog["device"] !== "local" || (catalog["kind"] !== undefined && catalog["kind"] !== "ok")
    || !BACKGROUND_PERMISSIONS.includes(permission)) return undefined;
  return choices.find(choice => {
    if (!choice.agent || !choice.surface || choice.surface === "terminal" || choice.surface === "terminal-interactive") return false;
    const harness = available(catalog["harnesses"], choice.agent);
    if (!harness || harness["route"] !== "local") return false;
    const surface = available(harness["surfaces"], choice.surface);
    const capabilities = surface?.["capabilities"];
    return !!surface && object(capabilities) && capabilities["placement"] === "local"
      && capabilities["interactive_terminal"] !== true && Array.isArray(capabilities["presets"])
      && capabilities["presets"].includes(permission) && !exhausted(choice.agent, harness, surface, usage, now, activeQuotaKey?.(choice));
  });
}
