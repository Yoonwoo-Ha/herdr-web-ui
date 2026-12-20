import { useState } from "react";
import { TriangleAlert } from "lucide-react";

import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import { securityNoticeSeen } from "../lib/api.ts";
import { useTransportSecurity } from "../lib/headerConnection.ts";
import { useT } from "../lib/i18n.ts";
import { currentOtherPcs, otherPcServer, useOtherPcSecurity } from "../lib/relay/otherPcs.ts";
import { getTransport } from "../lib/transport.ts";

import "./SecurityNotice.css";
import "./UpdateControls.css";
import { Button } from "./ui/Button.tsx";
import { UiTooltip, UiTooltipContent, UiTooltipProvider, UiTooltipTrigger } from "./ui/Tooltip.tsx";

/**
 * The notices a person pressed OK on, gone for that carrier wherever it is drawn: a session's by its carrier's security
 * object, a roster row's by the row and the carrier its server names (Machine.security_carrier).
 */
const dismissedNotices = new WeakSet<object>();
const dismissedRows = new Set<string>();

/**
 * The relay carrier of the PC shown runs a weaker suite than this device had with that PC (DESIGN 2.3, "What the user
 * sees"): this page's own PC, another PC of the hosted sidebar (its own session), or a relay PC this server opens for the
 * desktop window (its roster row, Machine.security_notice). `pc_older`, the PC runs older Ovis, on every connection until
 * it is updated; `pc_suite_off`, its owner turned the stronger suite off, once: only the person's OK on this banner uses
 * it up, for the very carrier whose notice the banner showed (Transport.acknowledgeNotice; a row's, its server). Until
 * then it stays owed and comes again with the next connection, whatever covered the page meanwhile. OK on `pc_older`
 * hides it for this carrier alone. The page's own session speaks for this page's PC only, never for another PC selected.
 * One line in the page's flow, above the panes: it covers no terminal or composer.
 */
export function SecurityNotice({ machineId, pc, row }: { readonly machineId: string; readonly pc: string | undefined; readonly row?: Pick<Machine, "id" | "security_notice" | "security_carrier" | "bridge_fallback" | "leftover_bridge"> | undefined }) {
  const t = useT();
  const other = otherPcServer(machineId) !== null;
  const own = useTransportSecurity();
  const others = useOtherPcSecurity(other ? machineId : null);
  const [, dismissedNow] = useState(0);
  const rowKey = row?.security_notice === undefined ? undefined : `${row.id} ${row.security_carrier ?? ""}`;
  const session = other ? others : machineId === LOCAL_MACHINE ? own : undefined;
  const notice = rowKey !== undefined ? dismissedRows.has(rowKey) ? undefined : row!.security_notice
    : session !== undefined && dismissedNotices.has(session) ? undefined : session?.notice;
  // an SSH PC reached without the protected channel (Machine.bridge_fallback): one quiet line until its bridge is updated
  const fallbackKey = row?.bridge_fallback === true ? `${row.id} fallback` : undefined;
  // an older bridge left running beside the new one (Machine.leftover_bridge): one quiet line, with the command that stops it
  const leftoverKey = row?.leftover_bridge !== undefined ? `${row.id} leftover` : undefined;
  if (notice === undefined) {
    const quiet = fallbackKey !== undefined && !dismissedRows.has(fallbackKey) ? { key: fallbackKey, kind: "bridge_fallback", words: t("Update Ovis on {name} for a safer connection.", { name: pc ?? t("this PC") }) }
      : leftoverKey !== undefined && !dismissedRows.has(leftoverKey) ? { key: leftoverKey, kind: "leftover_bridge", words: row!.leftover_bridge!.command === null
        ? t("An older Ovis helper is still running on {name}. It stops when that PC restarts. An Ovis on another computer may be out of date; update it.", { name: pc ?? t("this PC") })
        : t("An older Ovis helper is still running on {name}. It stops when that PC restarts, or run {command} there. An Ovis on another computer may be out of date; update it.", { name: pc ?? t("this PC"), command: row!.leftover_bridge!.command }) }
      : undefined;
    if (quiet === undefined) return null;
    return (
      <div className="update-notice" role="status" data-testid="security-notice" data-security-notice={quiet.kind}>
        <UiTooltipProvider>
          <UiTooltip>
            <UiTooltipTrigger render={<span className="security-notice-text min-w-0 overflow-hidden text-ellipsis whitespace-nowrap" title={quiet.words} />}>{quiet.words}</UiTooltipTrigger>
            <UiTooltipContent>{quiet.words}</UiTooltipContent>
          </UiTooltip>
        </UiTooltipProvider>
        <div className="notice-actions">
          <Button className="pointer-coarse:[&.btn]:min-h-[var(--touch-target)]" onClick={() => { dismissedRows.add(quiet.key); dismissedNow((count) => count + 1); }}>{t("OK")}</Button>
        </div>
      </div>
    );
  }
  const ok = (): void => {
    dismissedNow((count) => count + 1);
    if (rowKey !== undefined) {
      dismissedRows.add(rowKey);
      const carrier = row!.security_carrier;
      if (notice !== "pc_suite_off" || carrier === undefined) return;
      void securityNoticeSeen(row!.id, carrier).catch((error: unknown) => { console.warn("Ovis: the PC did not take the downgrade notice as seen; it names it again", error); });
      return;
    }
    dismissedNotices.add(session!);
    if (notice !== "pc_suite_off") return;
    const owner = other ? currentOtherPcs()?.transportOf(machineId) : getTransport();
    owner?.acknowledgeNotice?.(session);
  };
  const name = pc ?? t("this PC");
  // the whole sentence for screen readers and the tooltip; a short line on screen, so its key word fits a phone
  const text = notice === "pc_older"
    ? t("Security downgraded. Update Ovis on {name}.", { name })
    : t("Security downgraded: {name} turned its stronger encryption off.", { name });
  const line = notice === "pc_older" ? text : t("{name} turned off stronger encryption.", { name });
  return (
    <div className="update-notice is-security is-warning flex-nowrap" role="alert" data-testid="security-notice" data-security-notice={notice}>
      <TriangleAlert className="flex-none w-[var(--icon-size-md)] h-[var(--icon-size-md)] text-notice" aria-hidden="true" />
      <UiTooltipProvider>
        <UiTooltip>
          <UiTooltipTrigger render={<span className="security-notice-text min-w-0 overflow-hidden text-ellipsis whitespace-nowrap" title={text} aria-hidden={line === text ? undefined : "true"} />}>{line}</UiTooltipTrigger>
          <UiTooltipContent>{text}</UiTooltipContent>
        </UiTooltip>
      </UiTooltipProvider>
      {line !== text && <span className="visually-hidden">{text}</span>}
      <div className="notice-actions">
        <Button className="pointer-coarse:[&.btn]:min-h-[var(--touch-target)]" onClick={ok}>{t("OK")}</Button>
      </div>
    </div>
  );
}
