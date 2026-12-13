import { machinePath } from "../protocol/machines.ts";
import type { ProviderUsage, UsageProviderId, UsageReport } from "../protocol/usage.ts";
import { OvisError, assertKnownKeys } from "./errors.ts";
import { type OvisTransport, assertValidMachineId, requestJson, sendJson } from "./transport.ts";

export interface UsageQuotasOptions {
  readonly refresh?: boolean | undefined;
  readonly providers?: readonly UsageProviderId[] | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** Summary of active and removed Ovis subscription accounts (distinct from per-turn FAP `UsageLine` tokens). */
export interface UsageAccountSummary {
  readonly id: UsageProviderId;
  readonly key: string;
  readonly account: string | null;
  readonly plan: string | null;
  readonly problem: ProviderUsage["problem"];
  readonly checked_at: string | null;
  readonly read_on?: string;
}

export interface UsageAccountsReport {
  readonly server_time?: string;
  readonly accounts: readonly UsageAccountSummary[];
  readonly removed: readonly UsageAccountSummary[];
}

export interface UsageApi {
  /** Reads Ovis subscription quota windows (`GET /api/usage`). Distinct from FAP per-turn `UsageLine`. */
  quotas(options?: UsageQuotasOptions): Promise<UsageReport>;
  /** Lists active and removed subscription accounts known to Ovis (`GET /api/usage`). */
  accounts(options?: UsageQuotasOptions): Promise<UsageAccountsReport>;
  /** Hides a listed subscription account from Ovis without revoking CLI sign-in (`DELETE /api/usage/accounts`). */
  removeAccount(account: string, options?: { readonly signal?: AbortSignal | undefined }): Promise<void>;
  /** Restores a previously removed subscription account (`POST /api/usage/accounts`). */
  restoreAccount(account: string, options?: { readonly signal?: AbortSignal | undefined }): Promise<void>;
}

const QUOTAS_KEYS = ["refresh", "providers", "signal"] as const;

function toAccountSummary(provider: ProviderUsage): UsageAccountSummary {
  return {
    id: provider.id,
    key: provider.key,
    account: provider.account,
    plan: provider.plan,
    problem: provider.problem,
    checked_at: provider.checked_at,
    ...(provider.read_on !== undefined ? { read_on: provider.read_on } : {}),
  };
}

function requireAccountKey(account: string, context: string): string {
  if (typeof account !== "string" || account.trim().length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_account",
      message: `${context} requires a non-empty account key.`,
    });
  }
  return account;
}

/** Creates the HTTP-backed `UsageApi` for Ovis subscription quotas and accounts. */
export function createUsageApi(transport: OvisTransport, machineId = "local"): UsageApi {
  const pc = assertValidMachineId(machineId);
  const pathOf = (path: string) => machinePath(pc, path);

  const quotas = (options?: UsageQuotasOptions): Promise<UsageReport> => {
    if (options !== undefined) {
      assertKnownKeys(options as unknown as Record<string, unknown>, QUOTAS_KEYS, "usage.quotas");
    }
    const query = new URLSearchParams();
    if (options?.refresh === true) query.set("refresh", "1");
    if (options?.providers !== undefined && options.providers.length > 0) {
      query.set("providers", options.providers.join(","));
    }
    const qs = query.toString();
    const url = qs.length > 0 ? `${pathOf("usage")}?${qs}` : pathOf("usage");
    const init: RequestInit = { method: "GET", ...(options?.signal !== undefined ? { signal: options.signal } : {}) };
    return requestJson<UsageReport>(transport, url, init);
  };

  return {
    quotas,
    async accounts(options?: UsageQuotasOptions): Promise<UsageAccountsReport> {
      const report = await quotas(options);
      return {
        ...(report.server_time !== undefined ? { server_time: report.server_time } : {}),
        accounts: report.providers.map(toAccountSummary),
        removed: (report.removed ?? []).map(toAccountSummary),
      };
    },
    async removeAccount(account: string, options?: { readonly signal?: AbortSignal | undefined }): Promise<void> {
      requireAccountKey(account, "usage.removeAccount");
      await sendJson<void>(transport, "DELETE", pathOf("usage/accounts"), { account }, options?.signal);
    },
    async restoreAccount(account: string, options?: { readonly signal?: AbortSignal | undefined }): Promise<void> {
      requireAccountKey(account, "usage.restoreAccount");
      await sendJson<void>(transport, "POST", pathOf("usage/accounts"), { account }, options?.signal);
    },
  };
}
