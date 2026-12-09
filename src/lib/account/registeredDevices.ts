import { accountLabel, accountOsOf, type AccountOs } from "../../../shared/account-asker.ts";
import type { Translate } from "../i18n.ts";
import { isAccountKeyEncoding } from "../../../shared/account-records.ts";
import type { PairedDevice } from "../../../shared/access.ts";
import { pcLinksDeviceKey } from "../../../shared/pc-links.ts";

export interface RegisteredDevice {
  readonly key: string;
  readonly no: number;
  readonly label: string;
  readonly os: AccountOs | null;
  readonly lastUse: string | null;
  readonly current: boolean;
}

export function registeredDeviceName(row: RegisteredDevice, t: Translate): string {
  return row.label || t("Device {number}", { number: row.no });
}

/**
 * The day a device of the account was last used, as every place that words it says it: the newest day any source has
 * for its key (the account's own list, a row this PC keeps of it, what each PC of the account says of it, `days` by
 * pcLinksDeviceKey), so no viewer says "Last use unknown" for a device another one dates.
 */
export function accountDeviceDay(row: RegisteredDevice, hostRows: readonly Pick<PairedDevice, "account_device_key" | "account_key" | "last_seen_at">[], days: ReadonlyMap<string, string>): string | null {
  const host = hostRows.flatMap(d => (d.account_device_key ?? d.account_key) === row.key && d.last_seen_at !== null ? [d.last_seen_at.slice(0, 10)] : []);
  const found = [row.lastUse, days.get(pcLinksDeviceKey(row.key)) ?? null, ...host].filter((day): day is string => day !== null && /^\d{4}-\d{2}-\d{2}$/.test(day));
  return found.sort().at(-1) ?? null;
}

export function registeredDeviceLastUse(row: RegisteredDevice, t: Translate): string {
  if (row.current) return t("In use now|pc state");
  return row.lastUse ? t("Last used {date}", { date: row.lastUse }) : t("Last use unknown");
}

/** null means the service predates device management, not that the account has no devices. */
export function registeredDevices(value: unknown): { rows: RegisteredDevice[] } | null {
  if (!value || typeof value !== "object" || !("devices" in value) || !Array.isArray(value.devices)) throw new TypeError("Invalid device list");
  if (!("device_removal" in value) || value.device_removal !== true) return null;
  const rows: RegisteredDevice[] = [];
  for (const row of value.devices as unknown[]) {
    if (!row || typeof row !== "object" || !("removed" in row) || typeof row.removed !== "boolean") continue;
    if (row.removed) continue;
    if (!("key" in row) || typeof row.key !== "string" || !isAccountKeyEncoding(row.key) ||
        !("no" in row) || typeof row.no !== "number" || !Number.isSafeInteger(row.no) || row.no < 1 ||
        !("current" in row) || typeof row.current !== "boolean") continue;
    rows.push({ no: row.no, key: row.key, current: row.current, label: "label" in row && typeof row.label === "string" ? accountLabel(row.label) : "",
      os: accountOsOf("os" in row ? row.os : null), lastUse: "last_used_day" in row && typeof row.last_used_day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.last_used_day) ? row.last_used_day : null });
  }
  return { rows };
}
