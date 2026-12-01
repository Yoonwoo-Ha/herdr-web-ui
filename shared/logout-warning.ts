import type { LogoutWarning } from "./protocol.ts";

/** Only an explicit false means systemd ends the programs. Older cores omit the fields. */
export function logoutWarning(fields: object): LogoutWarning | undefined {
  if (!("keeps_running_after_logout" in fields) || fields.keeps_running_after_logout !== false) return undefined;
  const user = "logout_linger_user" in fields ? fields.logout_linger_user : null;
  return { linger_user: typeof user === "string" && user.length > 0 ? user : null };
}
