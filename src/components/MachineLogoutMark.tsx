import { TriangleAlert } from "lucide-react";

import type { Machine } from "../../shared/machines.ts";
import type { LogoutWarning } from "../../shared/protocol.ts";
import type { Translate } from "../lib/i18n.ts";

import "./MachineLogoutMark.css";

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
  return text === null ? null : <span className="machine-logout-warning" title={text}>
    <TriangleAlert aria-hidden="true" /><span className="visually-hidden">{text}</span>
  </span>;
}
