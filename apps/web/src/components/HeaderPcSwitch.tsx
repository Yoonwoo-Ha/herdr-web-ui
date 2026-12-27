import { useLinkPcs, useMachineRow, usePagePcDemand, usePagePcs } from "./PagePcs.tsx";
import { nameTails, tailedName } from "../../../../next/bridge/lib/pcNames.ts";
import { pcWordText } from "./relayPcState.tsx";
import { useRef, useState } from "react";
import { ArrowLeftRight, ChevronDown, Monitor, Plus, RefreshCw } from "lucide-react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { LogoutWarning } from "../../../../packages/protocol/protocol.ts";
import { useT } from "../lib/i18n.ts";
import { lastViewedPane } from "../lib/lastViewedPane.ts";
import { inNativeApp } from "../../../../next/bridge/lib/nativeApp.ts";
import { serverScopePath, shellMode } from "../../../../next/bridge/lib/shellMode.ts";
import { SHEET_QUERY } from "../lib/sheets.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { addPcExit, openAddPc } from "./MachineSidebar.tsx";
import { logoutWarningText, MachineLogoutMark } from "./MachineLogoutMark.tsx";
import { RowMenu, type RowMenuItem } from "./RowMenu.tsx";
import { cn } from "./ui/cn.ts";

interface Props {
  name: string;
  className: string;
  machines: readonly Pick<Machine, "id" | "name" | "state" | "server_id" | "relay" | "view_only">[];
  selectedMachineId: string;
  /** every PC of the roster, hidden ones too: the sidebar leaves the PCs it lists as trees out of its link rows by this list */
  listed?: readonly Pick<Machine, "server_id" | "relay" | "view_only">[];
  logoutWarning?: LogoutWarning | undefined;
  onPick(machineId: string, paneId: string | null): void;
}

/**
 * The PC a header names, as a button listing the sidebar's PCs: a pick opens that PC at the pane last viewed on it.
 * On a PC page of the hosted app, whose sidebar lists every PC, Add PC leads where a phone's Connect a PC does (the
 * hosted app's Add PC); on a PC the phone app opened by its address, Other PCs goes back to the app's PC list. With
 * nothing else to pick it stays the plain name. The sidebar's other PCs that are links, not trees (the account's PCs this
 * page does not open, one that failed, one that is off), are picked too, each to its own page, with the word and the tail
 * their sidebar rows show.
 */
export function HeaderPcSwitch({ name, className, machines, listed = machines, selectedMachineId, logoutWarning, onPick }: Props) {
  const t = useT();
  const machineRow = useMachineRow();
  const page = usePagePcs();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const sheet = useMediaQuery(SHEET_QUERY);
  const [exit] = useState(() => addPcExit({ nativeApp: inNativeApp(), relayShell: shellMode() === "relay", pathname: window.location.pathname }));
  const warning = logoutWarningText(logoutWarning, t);
  const { pcs: links, rowOf } = useLinkPcs(listed);
  const plain = machines.length + links.length < 2 && exit === null;
  usePagePcDemand(open && !plain);
  if (plain) return <span className={className}>{name}<MachineLogoutMark text={warning} /></span>;
  const tails = nameTails([
    ...machines.map((machine) => ({ key: machine.id, name: machine.name, serverId: machine.relay?.server_id ?? machine.server_id })),
    ...links.map((pc) => ({ key: `link:${pc.server_id}`, name: pc.name ?? "", serverId: pc.server_id })),
  ]);
  const items: RowMenuItem[] = machines.map((machine) => {
    const row = machineRow(machine);
    return {
      id: `pc:${machine.id}`, label: tailedName(machine.name, tails.get(machine.id)), icon: Monitor,
      ...(machine.id === selectedMachineId ? { checked: true } : {}),
      ...(row.word === "on" ? {} : { hint: pcWordText(row.word, t) }),
      ...(row.addBack ? { aside: { label: t("Add back"), icon: Plus, run: row.addBack } } : row.retryOpen ? { aside: { label: t("Check again"), icon: RefreshCw, run: row.retryOpen } } : {}),
      run: () => { if (machine.id !== selectedMachineId) onPick(machine.id, lastViewedPane("pc", machine.id, machine.id) ?? null); },
    };
  });
  for (const pc of links) {
    const row = rowOf(pc.server_id);
    // a PC removed here: its one way back, as on every surface (PagePcs.addBack)
    const back = row.word === "removed" ? page.addBack(pc.server_id) : undefined;
    items.push({
      id: `link:${pc.server_id}`, label: tailedName(pc.name ?? t("Unnamed PC"), tails.get(`link:${pc.server_id}`)), icon: Monitor,
      ...(row.word === "on" ? {} : { hint: pcWordText(row.word, t) }),
      ...(back ? { aside: { label: t("Add back"), icon: Plus, run: back } }
        : row.actions.recheck && !page.watching ? { aside: { label: t("Check again"), icon: RefreshCw, run: () => page.recheck(pc.server_id) } } : {}),
      run: () => window.location.assign(serverScopePath(pc.server_id)),
    });
  }
  if (exit !== null) items.push({ ...(exit === "shell" ? { id: "add-pc", label: t("Add PC"), icon: Plus } : { id: "other-pcs", label: t("Other PCs"), icon: ArrowLeftRight }), divider: items.length > 0, run: () => void openAddPc(exit) });
  return (
    <>
      <button
        ref={button}
        type="button"
        className={cn(
          className,
          "pc-switch inline-flex items-center gap-[var(--space-1)] min-w-0 max-w-full py-0 px-[var(--space-1-5)] -mx-[var(--space-1-5)] border-0 rounded-sm bg-transparent text-inherit cursor-pointer transition-[background-color] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none hover-fine:hover:bg-[var(--tab-hover-bg)] focus-visible:rounded-sm focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]",
        )}
        aria-haspopup={sheet ? "dialog" : "menu"}
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <span className="pc-switch-name min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{name}</span>
        <MachineLogoutMark text={warning} />
        <ChevronDown className="pc-switch-caret flex-none w-[var(--icon-size-sm)] h-[var(--icon-size-sm)] text-text-dim" aria-hidden="true" />
      </button>
      {open && button.current !== null && (
        <RowMenu anchor={button.current} title={t("Change PC")} items={items} align="start" onClose={() => setOpen(false)} />
      )}
    </>
  );
}
