import { useRef, useState } from "react";
import { ArrowLeftRight, ChevronDown, Monitor } from "lucide-react";
import type { Machine } from "../../shared/machines.ts";
import type { LogoutWarning } from "../../shared/protocol.ts";
import { useT } from "../lib/i18n.ts";
import { lastViewedPane } from "../lib/lastViewedPane.ts";
import { inNativeApp } from "../lib/nativeApp.ts";
import { shellMode } from "../lib/shellMode.ts";
import { SHEET_QUERY } from "../lib/sheets.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { addPcExit, openAddPc, STATE_WORD } from "./MachineSidebar.tsx";
import { logoutWarningText, MachineLogoutMark } from "./MachineLogoutMark.tsx";
import { RowMenu, type RowMenuItem } from "./RowMenu.tsx";

import "./HeaderPcSwitch.css";

interface Props {
  name: string;
  className: string;
  machines: readonly Pick<Machine, "id" | "name" | "state">[];
  selectedMachineId: string;
  logoutWarning?: LogoutWarning;
  onPick(machineId: string, paneId: string | null): void;
}

/**
 * The PC a header names, as a button listing the sidebar's PCs: a pick opens that PC at the pane last viewed on it,
 * and Other PCs leads where a phone's Connect a PC does (the phone app's PC list, the hosted app's My PCs). With
 * nothing else to pick it stays the plain name.
 */
export function HeaderPcSwitch({ name, className, machines, selectedMachineId, logoutWarning, onPick }: Props) {
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const sheet = useMediaQuery(SHEET_QUERY);
  const [exit] = useState(() => addPcExit({ nativeApp: inNativeApp(), relayShell: shellMode() === "relay", pathname: window.location.pathname }));
  const warning = logoutWarningText(logoutWarning, t);
  if (machines.length < 2 && exit === null) return <span className={className}>{name}<MachineLogoutMark text={warning} /></span>;
  const items: RowMenuItem[] = machines.map((machine) => ({
    id: `pc:${machine.id}`,
    label: machine.name,
    icon: Monitor,
    ...(machine.id === selectedMachineId ? { checked: true } : {}),
    ...(machine.state === "connected" ? {} : { hint: t(STATE_WORD[machine.state]) }),
    run: () => { if (machine.id !== selectedMachineId) onPick(machine.id, lastViewedPane("pc", machine.id, machine.id) ?? null); },
  }));
  if (exit !== null) items.push({ id: "other-pcs", label: t("Other PCs"), icon: ArrowLeftRight, divider: items.length > 0, run: () => void openAddPc(exit) });
  return (
    <>
      <button ref={button} type="button" className={`${className} pc-switch`} aria-haspopup={sheet ? "dialog" : "menu"} aria-expanded={open} onClick={() => setOpen((was) => !was)}>
        <span className="pc-switch-name">{name}</span>
        <MachineLogoutMark text={warning} />
        <ChevronDown className="pc-switch-caret" aria-hidden="true" />
      </button>
      {open && button.current !== null && (
        <RowMenu anchor={button.current} title={t("Change PC")} items={items} align="start" onClose={() => setOpen(false)} />
      )}
    </>
  );
}
