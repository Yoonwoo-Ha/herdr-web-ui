import { pcSession } from "../lib/relay/pcSession.ts";
import { usePagePcRow } from "./PagePcs.tsx";
import { pcWordText } from "./relayPcState.tsx";
import { useRef, useState } from "react";
import { ArrowLeftRight, ChevronDown, Monitor, Plus, RefreshCw } from "lucide-react";
import type { Machine } from "../../shared/machines.ts";
import type { LogoutWarning } from "../../shared/protocol.ts";
import { useT } from "../lib/i18n.ts";
import { lastViewedPane } from "../lib/lastViewedPane.ts";
import { inNativeApp } from "../lib/nativeApp.ts";
import { shellMode } from "../lib/shellMode.ts";
import { SHEET_QUERY } from "../lib/sheets.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { addPcExit, openAddPc } from "./MachineSidebar.tsx";
import { logoutWarningText, MachineLogoutMark } from "./MachineLogoutMark.tsx";
import { RowMenu, type RowMenuItem } from "./RowMenu.tsx";

import "./HeaderPcSwitch.css";

interface Props {
  name: string;
  className: string;
  machines: readonly Pick<Machine, "id" | "name" | "state" | "server_id" | "relay">[];
  selectedMachineId: string;
  logoutWarning?: LogoutWarning;
  onPick(machineId: string, paneId: string | null): void;
}

/**
 * The PC a header names, as a button listing the sidebar's PCs: a pick opens that PC at the pane last viewed on it.
 * On a PC page of the hosted app, whose sidebar lists every PC, Add PC leads where a phone's Connect a PC does (the
 * hosted app's Add PC); on a PC the phone app opened by its address, Other PCs goes back to the app's PC list. With
 * nothing else to pick it stays the plain name.
 */
export function HeaderPcSwitch({ name, className, machines, selectedMachineId, logoutWarning, onPick }: Props) {
  const t = useT();
  const pageRow = usePagePcRow();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const sheet = useMediaQuery(SHEET_QUERY);
  const [exit] = useState(() => addPcExit({ nativeApp: inNativeApp(), relayShell: shellMode() === "relay", pathname: window.location.pathname }));
  const warning = logoutWarningText(logoutWarning, t);
  if (machines.length < 2 && exit === null) return <span className={className}>{name}<MachineLogoutMark text={warning} /></span>;
  const items: RowMenuItem[] = machines.map((machine) => {
    const row = pageRow(machine.relay?.server_id ?? machine.server_id, { session: pcSession(machine) });
    return {
      id: `pc:${machine.id}`, label: machine.name, icon: Monitor,
      ...(machine.id === selectedMachineId ? { checked: true } : {}),
      ...(row.word === "on" ? {} : { hint: pcWordText(row.word, t) }),
      ...(row.retryOpen ? { aside: { label: t("Check again"), icon: RefreshCw, run: row.retryOpen } } : {}),
      run: () => { if (machine.id !== selectedMachineId) onPick(machine.id, lastViewedPane("pc", machine.id, machine.id) ?? null); },
    };
  });
  if (exit !== null) items.push({ ...(exit === "shell" ? { id: "add-pc", label: t("Add PC"), icon: Plus } : { id: "other-pcs", label: t("Other PCs"), icon: ArrowLeftRight }), divider: items.length > 0, run: () => void openAddPc(exit) });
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
