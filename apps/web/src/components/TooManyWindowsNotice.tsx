import { useUnreached, useWindowPaused } from "../lib/headerConnection.ts";
import { useT } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { currentOtherPcs, otherPcServer } from "../lib/relay/otherPcs.ts";
import { getTransport } from "../../../../next/bridge/lib/transport.ts";
import { Button } from "./ui/Button.tsx";

import "./UpdateControls.css";

/** Newer windows of this device took this one's place at the PC (next/bridge/lib/relay/pcPlace.ts): it connects again only at a press. */
export function TooManyWindowsNotice({ pc }: { readonly pc: string | undefined }) {
  const t = useT();
  if (useUnreached() !== "places") return null;
  return (
    <div className="update-notice" role="alert" data-testid="too-many-windows-notice">
      <span>{t("Too many windows on this device have {name} open, so this one is paused.", { name: pc ?? t("this PC") })}</span>
      <div className="notice-actions">
        <Button variant="primary" onClick={() => getTransport().reconnectNow?.()}>{t("Use this window")}</Button>
      </div>
    </div>
  );
}

/** The same in a pane of another PC, whose own connection the notice says nothing of. */
export function PausedPaneBanner() {
  const t = useT();
  const machineId = useMachineId();
  const paused = useWindowPaused(machineId);
  const other = otherPcServer(machineId);
  if (!paused || other === null) return null;
  return (
    <div className="terminal-banner terminal-banner-interactive terminal-banner-warning" role="status">
      <span>{t("Open in too many windows")}</span>
      <Button size="bar" className="terminal-banner-action" onClick={() => currentOtherPcs()?.retry(other)}>{t("Use this window")}</Button>
    </div>
  );
}
