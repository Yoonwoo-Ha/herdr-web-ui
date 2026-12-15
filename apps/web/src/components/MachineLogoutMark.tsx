import { TriangleAlert } from "lucide-react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { LogoutWarning } from "../../../../packages/protocol/protocol.ts";
import type { Translate } from "../lib/i18n.ts";

export function machineLogoutWarning(machine: Machine | null | undefined): LogoutWarning | undefined {
  return machine?.kind === "hc" ? machine.logout_warning : machine?.snapshot?.logout_warning;
}

export function logoutWarningText(warning: LogoutWarning | undefined, t: Translate): string | null {
  if (!warning) return null;
  const user = warning.linger_user;
  const account = user === null ? "<user>" : /^[\w.-]+$/.test(user) ? user : `'${user.replaceAll("'", "'\\''")}'`;
  return t("Programs stop when the last login for this account ends. On this PC, run {command}", { command: `sudo loginctl enable-linger -- ${account}` });
}

export function MachineLogoutMark({ text }: { text: string | null }) {
  return text === null ? null : <span className="machine-logout-warning ms-1 inline-flex flex-none align-middle text-status-blocked [&>svg]:size-[var(--icon-size-xs)]" title={text}>
    <TriangleAlert aria-hidden="true" /><span className="visually-hidden">{text}</span>
  </span>;
}
