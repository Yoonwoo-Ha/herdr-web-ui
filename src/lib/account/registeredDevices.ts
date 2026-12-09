import { accountLabel, accountOsOf, type AccountOs } from "../../../shared/account-asker.ts";
import type { Translate } from "../i18n.ts";
import { isAccountKeyEncoding } from "../../../shared/account-records.ts";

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
