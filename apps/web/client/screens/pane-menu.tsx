import { ArrowLeft, ArrowLeftRight, ArrowRight, ArrowRightToLine, Bot, CopyX, Eraser, LockOpen, Maximize2, Minimize2, Pencil, Pin, PinOff, SquareTerminal, X } from "lucide-react";
import { useEffect, useState } from "react";
import { panesIn } from "../../../../packages/wire/shape.ts";
import type { Pane, Tab, Workspace } from "../../../../packages/wire/v1.ts";
import { AskedMenu, type Subject, useAsked } from "../asked.tsx";
import { go } from "../go.ts";
import { ofLink } from "../link-menu.tsx";
import type { Choice } from "../more.tsx";
import type { PcView } from "../pc.ts";
import { Mark, useNarrow } from "../parts.tsx";
import { linkTo, linkToNew, paneOf, tabsOf } from "../pcs.ts";
import { Rename } from "../rename.tsx";
import { Sure } from "../sure.tsx";
import { isPinned, mayPin, rowOf } from "../tab-pins.ts";
import { screenAt } from "../way.ts";
import { t } from "../words.ts";
import { lastOf } from "../workspaces.ts";
import { isLocked, lockedBy } from "../locks.ts";
import { words } from "./menu-words.ts";
import { bringTo, toWorkspace } from "./moves.tsx";
import { type Layout, nameOfTab, splits } from "./tabs.tsx";

/** The menu of a tab, and that of a pane with what its face has `offered`. */
export function PaneMenu({ pc, workspace, shown, layout, offered }: { pc: PcView; workspace: Workspace; shown: Pane; layout: Layout; offered: readonly Choice[] }) {
  const [asked, close] = useAsked("tab", "pane"), [renamed, rename] = useState<Tab | Pane | null>(null), [ending, end] = useState<{ tabs: readonly string[]; stays: Tab } | null>(null);
  const [, kind, id = ""] = /^([a-z]+):(.*)$/s.exec(asked?.key ?? "") ?? [], tabs = tabsOf(pc, workspace), narrow = useNarrow();
  const at = tabs.findIndex((one) => kind === "tab" ? one.id === id : panesIn(one.shape).includes(id)), tab = tabs[at], pane = kind === "pane" ? paneOf(pc, id) : undefined;

  const hasLocked = ({ id }: Tab): boolean => lockedBy(pc.address, { do: "close_tab", tab: id }) !== undefined;
  const subject = (): Subject | null => {
    // who may only watch goes from one pane of a tab to another, where a phone shows one at a time
    if (!tab || (!layout.may && kind !== "tab")) return null;
    // a link has a menu of its own. The title over a pane is one only for the pane itself
    const link = kind === "pane" ? asked?.on.closest<HTMLAnchorElement>("a[href]:not(header *)") : null;
    if (link) return ofLink(link);
    if (kind === "tab") {
      const several = (label: string, icon: Choice["icon"], those: Tab[]): Choice[] => those.length === 0 ? [] : [{ icon, label, uses: "tab_close_others", ends: true, act: () => end({ tabs: those.map(({ id }) => id), stays: tab }) }];
      const row = rowOf(pc, workspace), pinned = isPinned(pc, tab), loose = (those: Tab[]): Tab[] => those.filter((one) => one !== tab && !isPinned(pc, one) && !hasLocked(one));
      // where somebody else says which tab a terminal is in, there is no order to change here; and the pinned ones stand before the others
      const moved = row.filter((one) => !one.fixed && isPinned(pc, one) === pinned), from = moved.indexOf(tab);
      const place = (icon: Choice["icon"], label: string, to: number): Choice[] => from < 0 || !moved[to] ? [] : [{ icon, label, uses: "tab_move", act: () => layout.place(id, moved[to > from ? to + 1 : to]?.id ?? null) }];
      // a phone shows one pane of it at a time, and none of them has a head there
      const ids = panesIn(tab.shape), panes = narrow ? ids.flatMap((id) => paneOf(pc, id) ?? []) : [], front = paneOf(pc, ids.includes(shown.id) ? shown.id : lastOf(pc.address, ids)!), its = narrow ? front : undefined, title = nameOfTab(pc, tab, at, front?.agent ? front : undefined);
      const ofTab: Choice[] = [
        ...place(ArrowLeft, words.moveLeft, from - 1), ...place(ArrowRight, words.moveRight, from + 1),
        ...toWorkspace(pc, layout, workspace, tab, title),
        { icon: Bot, label: t.newAgentTab, uses: "tab_new_agent", href: linkToNew(pc, workspace.id) },
        // where there is room for it, the name is written in the tab
        { icon: Pencil, label: t.renameTab, uses: "tab_rename", act: () => { if (narrow) rename(tab); else layout.name(`tab:${tab.id}`); } },
        // a PC that does not say which terminals are in it gets no new pin, and loses one it has
        ...layout.pin && (pinned || mayPin(pc, tab)) ? [{ id: "pin", icon: pinned ? PinOff : Pin, label: pinned ? words.unpinTab : words.pinTab, uses: "tab_pin" as const, act: () => layout.pin!(tab, !pinned) }] : [],
        ...narrow || tab.fixed || !front ? [] : splits(front.id, layout),
        // also of an agent that has ended since, whose terminal stands there: a phone has no other menu for that
        ...ids.flatMap((id) => { const one = paneOf(pc, id); return one && isLocked(pc, one) ? [{ id: `unlock ${id}`, icon: LockOpen, label: words.unlockAgent, uses: "agent_lock" as const, ...ids.length > 1 && { hint: one.title }, act: () => layout.lock(one, false) }] : []; }),
        { icon: X, label: t.closeTab, uses: "tab_close", ends: true, act: () => layout.close(tab) },
        ...several(words.closeOthers, CopyX, loose(row)), ...several(words.closeRight, ArrowRightToLine, loose(row.slice(row.indexOf(tab)))),
      ];
      return { title, choices: [
        ...panes.length > 1 ? panes.map((one, at): Choice => ({ id: one.id, icon: one.agent ? () => <Mark agent={one.agent} /> : SquareTerminal, label: one.title, uses: "tab_pane", on: one.id === shown.id, hint: `${at + 1}/${panes.length}`, href: linkTo(pc, one.id), replace: true })) : [],
        ...layout.may ? [
          ...its ? [{ icon: Pencil, label: t.renamePane, uses: "pane_rename" as const, part: "", act: () => rename(its) }] : [],
          ...its && panes.length > 1 ? [{ icon: X, label: t.closePane, uses: "pane_close" as const, ends: true as const, act: () => layout.close(tab, its.id) }] : [],
          ...ofTab.map((choice, i) => i > 0 ? choice : { ...choice, part: "" }),
        ] : [],
      ] };
    }
    const whole = tab.alone !== null;
    return pane ? { title: pane.title, choices: [
      ...pane.id === shown.id ? offered : [],
      // where it stands in a head it is written there
      { icon: Pencil, label: t.renamePane, uses: "pane_rename", act: () => { if (asked!.on.closest("header")) layout.name(`pane:${pane.id}`); else rename(pane); } },
      ...pane.named ? [{ icon: Eraser, label: words.clearName, uses: "pane_clear_name" as const, act: () => void layout.change({ do: "name", pane: pane.id, name: "" }) }] : [],
      ...tab.fixed ? [] : [
        ...pane.id !== shown.id && panesIn(tab.shape).includes(shown.id) ? [{ icon: ArrowLeftRight, label: words.swap, uses: "pane_swap" as const, act: () => void layout.change({ do: "swap", pane: shown.id, with: pane.id }) }] : [],
        ...splits(pane.id, layout), ...bringTo(pc, layout, workspace, tab, pane),
      ],
      ...tab.fixed || panesIn(tab.shape).length < 2 ? [] : [{ id: "zoom", icon: whole ? Minimize2 : Maximize2, label: whole ? t.unzoomPane : t.zoomPane, uses: "pane_zoom" as const, act: () => void zoom(pane.id, !whole) }],
      ...isLocked(pc, pane) ? [{ icon: LockOpen, label: words.unlockAgent, uses: "agent_lock" as const, act: () => layout.lock(pane, false) }] : [{ icon: X, label: t.closePane, uses: "pane_close" as const, ends: true as const, act: () => layout.close(tab, pane.id) }],
    ] } : null;
  };

  /** One that gets all of the tab is shown then, to somebody who still is where they asked for it. */
  const zoom = async (id: string, on: boolean): Promise<void> => {
    const from = screenAt(location.href);
    if (await layout.change({ do: "alone", pane: id, on }) && on && id !== shown.id && screenAt(location.href) === from) go(linkTo(pc, id), true);
  };
  // what is closed is what was asked about, as far as it is still there and nobody has pinned it since
  const going = ending ? tabs.filter((tab) => ending.tabs.includes(tab.id) && !isPinned(pc, tab) && !hasLocked(tab)) : [], agents = going.filter(({ shape }) => panesIn(shape).some((id) => paneOf(pc, id)?.agent)).length;
  // where nothing is left of it, the question does not come back with a tab that is pinned no more
  const over = ending !== null && going.length === 0;
  useEffect(() => { if (over) end(null); }, [over]);
  const closeAll = async (stays: Tab): Promise<void> => {
    end(null);
    if (going.some(({ shape }) => panesIn(shape).includes(shown.id))) go(linkTo(pc, lastOf(pc.address, panesIn(stays.shape))!), true);
    // where one is not closed the others stay too, and it is said why. One that another device pins meanwhile stays
    for (const tab of going) if (!isPinned(pc, tab) && !hasLocked(tab) && !await layout.change({ do: "close_tab", tab: tab.id })) return;
  };
  const its = asked?.open ? subject() : null;
  return <>
    {asked?.open && <AskedMenu asked={asked} subject={its} onClose={close} />}
    {renamed && <Rename {...renamed.kind === "tab" ? { title: t.renameTab, label: words.tabName, name: renamed.name ?? nameOfTab(pc, renamed, tabs.findIndex(({ id }) => id === renamed.id)) } : { title: t.renamePane, label: words.paneName, name: renamed.title, empty: true }} save={words.save}
      onName={(name) => void layout.change(renamed.kind === "tab" ? { do: "name_tab", tab: renamed.id, name } : { do: "name", pane: renamed.id, name })} onClose={() => rename(null)} />}
    {ending && going.length > 0 && tabs.some(({ id }) => id === ending.stays.id) && <Sure title={words.closeTabs(going.length)} text={[words.closesTabs(agents), layout.unsent(going.flatMap(({ shape }) => panesIn(shape)))].filter(Boolean).join(" ")} yes={words.closeThem(going.length)} act={() => void closeAll(ending.stays)} onClose={() => end(null)} />}
  </>;
}
