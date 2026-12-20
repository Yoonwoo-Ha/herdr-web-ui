import { useState } from "react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import { useT } from "../lib/i18n.ts";

import "./SecurityNotice.css";
import "./UpdateControls.css";
import { Button } from "./ui/Button.tsx";
import { UiTooltip, UiTooltipContent, UiTooltipProvider, UiTooltipTrigger } from "./ui/Tooltip.tsx";

const dismissedRows = new Set<string>();

/**
 * Quiet SSH bridge security notices for the selected PC: an SSH PC reached without the protected
 * channel (`bridge_fallback`), or an older bridge left running beside the new one (`leftover_bridge`).
 * One line in the page's flow, above the panes: it covers no terminal or composer.
 */
export function SecurityNotice({ pc, row }: { readonly machineId?: string; readonly pc: string | undefined; readonly row?: Pick<Machine, "id" | "bridge_fallback" | "leftover_bridge"> | undefined }) {
  const t = useT();
  const [, dismissedNow] = useState(0);
  const fallbackKey = row?.bridge_fallback === true ? `${row.id} fallback` : undefined;
  const leftoverKey = row?.leftover_bridge !== undefined ? `${row.id} leftover` : undefined;
  const quiet = fallbackKey !== undefined && !dismissedRows.has(fallbackKey)
    ? { key: fallbackKey, kind: "bridge_fallback", words: t("Update Ovis on {name} for a safer connection.", { name: pc ?? t("this PC") }) }
    : leftoverKey !== undefined && !dismissedRows.has(leftoverKey)
      ? {
          key: leftoverKey,
          kind: "leftover_bridge",
          words: row!.leftover_bridge!.command === null
            ? t("An older Ovis helper is still running on {name}. It stops when that PC restarts. An Ovis on another computer may be out of date; update it.", { name: pc ?? t("this PC") })
            : t("An older Ovis helper is still running on {name}. It stops when that PC restarts, or run {command} there. An Ovis on another computer may be out of date; update it.", { name: pc ?? t("this PC"), command: row!.leftover_bridge!.command }),
        }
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
