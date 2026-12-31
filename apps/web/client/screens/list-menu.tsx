import { Bell, BellOff, Bot, FolderInput, FolderOpen, FolderOutput, GitBranch, Lock, LockOpen, Pencil, Pin, PinOff, Trash2, X } from "lucide-react";
import { type ComponentProps, type RefObject, useEffect, useRef, useState } from "react";
import { panesIn } from "../../../../packages/wire/shape.ts";
import type { Change, Mute, Pane, PinChange, Tab, Workspace } from "../../../../packages/wire/v1.ts";
import { isOrdered, orderNow } from "../agent-order.ts";
import { peersOf, putRow } from "../arranged.ts";
import { AskedMenu, type Subject, useAsked } from "../asked.tsx";
import type { Drafts } from "../drafts.ts";
import { assign, goneIn } from "../group-edit.ts";
import { groupNameOf, groupsNow, keyIn, NOT_REGROUPED, unread } from "../groups.ts";
import { isLocked, keepsLocks, lockedBy } from "../locks.ts";
import { apart, type Choice } from "../more.tsx";
import type { PcView } from "../pc.ts";
import { isOn, linkToNew, ownOf, paneOf, pcOf, pinsIn, tabOf, tabsOf, todays, workspacesOf } from "../pcs.ts";
import { Rename } from "../rename.tsx";
import { countOf } from "../run.ts";
import { all } from "../settings.ts";
import { Whose } from "../used.ts";
import { isReached, isRelayed, ownAddress } from "../way.ts";
import { t } from "../words.ts";
import { nameOf, onOf, treeOf } from "../workspaces.ts";
import { closesAlone } from "./closes-alone.ts";
import { CloseWorkspace } from "./close.tsx";
import { DeleteWorktree } from "./delete-worktree.tsx";
import { words } from "./menu-words.ts";
import { toWorkspace } from "./moves.tsx";
import { ordersRows } from "./order-rows.ts";
import { usePicked } from "./picked.tsx";
import { besideOf, ontoOf } from "./from-list.ts";
import { usePcChoices } from "./pc-choices.tsx";
import { Failed, type Naming, useLayout } from "./tabs.tsx";
import type { treeNow } from "./tree-now.ts";

/** A name that is written in the row of a workspace, by `<address>|<id>`, or in that of a PC, by `<address>|`. */
export type Written = ComponentProps<typeof Naming> & { at: string };
/** The workspace row whose context menu is open now (`agent` is set for a merged single-agent worktree row). */
export type AskedRow = { key: string; agent?: string | undefined };

/** Whether a PC runs, how it is reached and what holds its terminals, as far as this page knows. One that the PC of the page reaches for its account may go through a relay or not: that is not told here. */
function standsAt(pc: PcView): string[] {
  const runtime = pcOf(pc)?.runtime, way = pc.id === null ? isRelayed(pc.address) ? words.byRelay : "" : pc.way === "address" ? words.byAddress : pc.way === "ssh" ? words.bySsh : !isReached(pc.address) || !isOn(pc) ? "" : isRelayed(pc.address) ? words.byRelay : words.direct;
  return [[pc.cut ? words.cut : isOn(pc) ? words.on : t.connection[pc.connection], way].filter(Boolean).join(" · "), ...runtime ? [words.runtime(runtime)] : []];
}

/** The menu of a row of the list: a workspace, an agent or a PC; and what puts the workspaces of the `list` in another order. `write` has the name of a workspace or PC written in its row, where there is room for that, and `onAsk` tells the list which workspace row's menu is open. */
export function ListMenu({ pcs, list, drafts, chosen, searching, tree, write, onAsk }: { pcs: readonly PcView[]; list: RefObject<HTMLElement | null>; drafts: Drafts; chosen: string | undefined; searching: boolean; tree: ReturnType<typeof treeNow>; write: ((name: Written | null) => void) | undefined; onAsk: (row: AskedRow | null) => void }) {
  const [asked, close] = useAsked("pc", "workspace", "agent"), [renamed, rename] = useState<Tab | Workspace | null>(null), [closes, setCloses] = useState<{ key: string; /** Its worktrees go with it. */ group: boolean } | null>(null), [deletes, setDeletes] = useState<string | null>(null);
  const [, kind, address, id = ""] = /^([a-z]+):([^|]*)\|(.*)$/s.exec(asked?.key ?? "") ?? [], key = `${address}|${id}`;
  // a worktree may have one row with an agent, and one menu: that of the agent that the row showed
  const on = pcs.find((one) => one.address === address), asks = useRef<{ asked: typeof asked; count: string | undefined }>(undefined);
  if (asks.current?.asked !== asked) asks.current = { asked, count: on && countOf(on) };
  // one that has begun anew since counts its workspaces and panes from the first again
  const pc = on && countOf(on) === asks.current?.count ? on : undefined, agent = kind === "agent" ? id : asked?.agent, pane = pc && agent !== undefined ? paneOf(pc, agent) : undefined, tab = pc && pane && tabOf(pc, pane);
  const over = asked !== null && !pc;
  // what was asked of it is not to come back with the next menu of a row that has the same number
  useEffect(() => { if (over) { rename(null); setCloses(null); setDeletes(null); } }, [over]);
  const workspace = pc && workspacesOf(pc).find((one) => kind === "agent" ? one.panes.includes(id) : one.id === id);
  const shown = chosen?.startsWith(`${address}|`) ? chosen.slice(address!.length + 1) : undefined, layout = useLayout(ownOf(pcs), pc, workspace, pc && shown !== undefined ? paneOf(pc, shown) : undefined, drafts);
  const [ofPc, tell, asksOfPc] = usePcChoices(pcs, layout, write), picked = usePicked(pcs, list, chosen, drafts);
  const pins = pinsIn(pcs).filter(({ on }) => on === pc), under = pc && workspace ? treeOf(workspacesOf(pc)).find((branch) => branch.workspace === workspace)?.under ?? [] : [];

  const [failed, setFailed] = useState<string | null>(null), given = useRef<{ peers: Parameters<typeof ordersRows>[1]; put: Parameters<typeof ordersRows>[2]; pcs: typeof pcs }>(undefined);
  const placeOf = (menu: string): [pc: PcView, id: string] | null => { const [, address, id] = /^workspace:([^|]*)\|(.*)$/s.exec(menu) ?? [], on = pcs.find((one) => one.address === address); return on ? [on, id!] : null; };
  /** Those a workspace goes among: none for a worktree that stands by what its agent does. */
  const among = (on: PcView, id: string): string[] => tree === "alone" && isOrdered() && orderNow().by !== "workspace" && treeOf(workspacesOf(on)).some(({ under }) => under.some((one) => one.id === id)) && !pinsIn(pcs).some((pin) => pin.on === on && pin.kind === "workspace" && pin.id === id) ? [] : peersOf(pcs, on, id);
  const putAt = (on: PcView, id: string, before: string | null): Promise<unknown> => {
    setFailed(null);
    return putRow(pcs, on, id, before).then((outcome) => { if (outcome && !("pane" in outcome)) setFailed("unsure" in outcome ? t.maybeDone : `${t.notDone} ${outcome.failed}`); });
  };
  given.current = {
    pcs,
    // what is found stands as it was found
    peers: (menu) => { const at = searching ? null : placeOf(menu); return at ? among(...at).map((id) => `workspace:${at[0].address}|${id}`) : []; },
    put: async (menu, before) => { const at = placeOf(menu); if (at) await putAt(...at, before === null ? null : placeOf(before)![1]); },
  };
  useEffect(() => ordersRows(list.current!, (menu) => given.current!.peers(menu), (menu, before) => given.current!.put(menu, before), (line, finger) => ontoOf(() => given.current!.pcs, line, finger)), [list]);

  // also from the form of new work, which is gone by then, and of what failed while there was no list
  useEffect(() => {
    const say = (): void => { if (unread.why !== null) setFailed(unread.why); unread.why = null; };
    say();
    addEventListener(NOT_REGROUPED, say);
    return () => removeEventListener(NOT_REGROUPED, say);
  }, []);

  const renames = (workspace: Workspace): void => {
    // the row of an agent has no place for it
    if (!write || kind !== "workspace" || agent !== undefined) return rename(workspace);
    write({ at: key, label: words.workspaceName, name: workspace.name, onName: (name) => { write(null); if (name) void layout.change({ do: "name_workspace", workspace: workspace.id, name }); } });
  };
  /** Where an agent is, in words that its name does not say already. */
  const whereIs = (pane: Pane, workspace: Workspace, tab: Tab | undefined): string => {
    const tabs = tabsOf(pc!, workspace), at = tabs.findIndex(({ id }) => id === tab?.id);
    return [...new Set([pcs.length > 1 ? pc!.name : "", nameOf(workspace), tab?.name ?? (tabs.length > 1 && at >= 0 ? t.tab(at + 1) : "")])].filter((part) => part !== "" && part !== pane.title).join(" · ");
  };
  const subject = (): Subject | null => {
    if (!pc) return null;
    if (kind === "pc") return { title: pc.name, stands: standsAt(pc), choices: ofPc(pc, searching) };
    // nor is it that of another one once its agent is gone (or a merged worktree row's agent returns to a shell)
    if (!workspace || (agent !== undefined && !(pane && workspace.panes.includes(agent) && (kind !== "workspace" || pane.agent)))) return null;
    /** The PC the page belongs to keeps the pins of all of them, as for today's page. */
    const pinned = (kind: "workspace" | "pane", id: string, pin: string, unpin: string): Choice[] => {
      const is = pins.find((one) => one.kind === kind && one.id === id);
      // of an agent that is locked today's Ovis does not take it away either, and what is no workspace gets none here
      if (!pcOf(ownOf(pcs))?.pins || is?.locked || (!is && kind === "workspace" && workspace.loose)) return [];
      return [{ id: `pin ${kind}`, icon: is ? PinOff : Pin, label: is ? unpin : pin, uses: kind === "pane" ? "agent_pin" : "workspace_pin", act: () => void tell("/v1/pin", "POST", { pin: { kind, id, pc: is ? is.pc : pc.id ?? undefined }, on: !is } satisfies PinChange) }];
    };
    /** `act`, or why not: a locked agent would end with it. */
    const unlocked = (changes: readonly Change[], act: () => void) => (): void => {
      const locked = lockedBy(pc.address, ...changes);
      setFailed(locked ? t.isLocked(locked.title) : null);
      if (!locked) act();
    }, closing = (those: readonly Workspace[]) => those.map(({ id }): Change => ({ do: "close_workspace", workspace: id }));
    const ofWorkspace = (): Choice[] => {
      const trees: Choice[] = workspace.worktrees === "starts" || workspace.worktrees === "inside" ? [
        { icon: GitBranch, label: words.newWorktree, uses: "workspace_new_worktree", href: `${linkToNew(pc, workspace.id)}/worktree` },
        { icon: FolderOpen, label: words.openWorktree, uses: "workspace_open_worktree", href: `${linkToNew(pc, workspace.id)}/worktrees` },
      ] : [];
      const manage: Choice[] = [
        ...pinned("workspace", workspace.id, words.pinWorkspace, words.unpinWorkspace),
        // nor is it named here where somebody else says which tab a terminal is in
        ...workspace.loose || tabsOf(pc, workspace).every(({ fixed }) => fixed) ? [] : [{ icon: Pencil, label: words.renameWorkspace, uses: "workspace_rename" as const, act: () => renames(workspace) }],
      ];
      const closes: Choice[] = workspace.loose ? [] : under.length > 0 ? [
        ...closesAlone(workspace, workspacesOf(pc), pcOf(pc)?.runtime) ? [{ id: "close alone", icon: X, label: t.closeWorkspace, uses: "workspace_close" as const, ends: true as const, act: unlocked(closing([workspace]), () => setCloses({ key, group: false })) }] : [],
        { id: "close", icon: X, label: words.closeGroup, uses: "workspace_close_group" as const, ends: true as const, act: unlocked(closing([workspace, ...under]), () => setCloses({ key, group: true })) },
      ] : [{ id: "close", icon: X, label: t.closeWorkspace, uses: "workspace_close" as const, ends: true as const, act: unlocked(closing([workspace]), () => setCloses({ key, group: false })) }];
      const deletesWorktree: Choice[] = workspace.worktrees === "deletes" ? [{ icon: Trash2, label: words.deleteWorktree, uses: "workspace_delete_worktree", ends: true as const, act: unlocked([{ do: "delete_worktree", workspace: workspace.id, folder: "" }], () => setDeletes(key)) }] : [];
      return apart([
        ...trees,
        ...manage.map((choice, i) => i === 0 && trees.length > 0 ? { ...choice, part: "" } : choice),
        ...closes,
        ...deletesWorktree,
      ]);
    };
    const place = <span className="font-mono">{[onOf(workspace), workspace.folder].filter(Boolean).join(" · ")}</span>;
    if (!pane) return { title: nameOf(workspace), place, bare: true, choices: ofWorkspace() };
    const panes = tab ? panesIn(tab.shape).length : 0;
    // a helper stands under its agent, whichever group that is in
    const helps = pane.parent !== undefined && paneOf(pc, pane.parent)?.agent && !pins.some((one) => one.kind === "pane" && one.id === todays(pane));
    const groups = pane.agent && !helps && !ownOf(pcs).watch ? groupsNow() : null, stands = groups && groupNameOf(groups, pc, pane), its = groups?.of[keyIn(pc.address, todays(pane))];
    const regroup = (group: string | null): void => { setFailed(null); void assign(goneIn(pcs), ownOf(pcs), pc, pane, group); };
    const moves: Choice[] = !groups ? [] : [
      ...groups.names.filter((name) => name !== stands).map((name) => ({ icon: FolderInput, label: words.moveToGroup(name), uses: "agent_group" as const, act: () => regroup(name) })),
      ...its !== undefined && groups.names.includes(its) ? [{ icon: FolderOutput, label: words.leaveGroup(its), uses: "agent_group" as const, act: () => regroup(null) }] : [],
    ];
    // a PC calls for those behind it too, and knows each pane as today's Ovis does
    const itself = isReached(pc.address), locked = isLocked(pc, pane), isPinned = pins.some((one) => one.kind === "pane" && one.id === todays(pane)), own = pane.agent ? [...pinned("pane", todays(pane), words.pinAgent, words.unpinAgent),
      ...layout.may && (locked || (isPinned && all["agentLocks"] === true)) ? [{ id: "lock", icon: locked ? LockOpen : Lock, label: locked ? words.unlockAgent : words.lockAgent, uses: "agent_lock" as const, ...!locked && !keepsLocks(pc) && { off: true, hint: words.olderOvis }, act: () => layout.lock(pane, !locked) }] : [], ...moves, { id: "quiet", icon: pane.quiet ? Bell : BellOff, label: pane.quiet ? words.unmute : words.mute, uses: "agent_mute" as const, act: () => void tell(`${itself ? pc.address : ""}/v1/mute`, "POST", { pane: todays(pane), on: !pane.quiet, ...!itself && { pc: pc.id! } } satisfies Mute) }] : [];
    const ofTab: Choice[] = tab ? [
      ...pane.agent ? besideOf(pcs, `${pc.address}|${pane.id}`) : [],
      ...toWorkspace(pc, layout, workspace, tab, pane.title),
      // the row of a worktree or a workspace leaves that to its tabs
      ...kind === "agent" ? [{ icon: Bot, label: t.newAgentTab, uses: "tab_new_agent" as const, href: linkToNew(pc, workspace.id) }] : [],
      { icon: Pencil, label: t.renameTab, uses: "tab_rename", act: () => rename(tab) },
      { id: "close tab", icon: X, label: panes > 1 ? words.closePanes(panes) : t.closeTab, uses: "tab_close", ends: true, act: () => layout.close(tab) },
    ] : [];
    const those = picked.choices(`${address}|${pane.id}`), rest = [...own, ...ofTab.map((choice, i) => i > 0 || own.length === 0 ? choice : { ...choice, part: "" })];
    const choices = [...those, ...apart(rest).map((choice, i) => i > 0 || those.length === 0 ? choice : { ...choice, part: "" })];
    // a mouse has them all at the row
    return kind === "agent" ? { title: pane.title, place: <>{whereIs(pane, workspace, tab)}{isOn(pc) && pane.notes && <span className="block max-h-[33dvh] overflow-y-auto wide:hidden">{pane.notes.join(" · ")}</span>}</>, choices } : { title: pane.title, place, bare: true, choices: [...choices, ...ofWorkspace().map((choice, i) => i > 0 ? choice : { ...choice, part: nameOf(workspace) })] };
  };
  const shownMenu = asked?.open ? subject() : null;
  const openKey = shownMenu && shownMenu.choices.length > 0 && kind === "workspace" ? asked!.key : null;
  const openAgent = openKey !== null ? agent : undefined;
  useEffect(() => { onAsk(openKey !== null ? { key: openKey, agent: openAgent } : null); }, [openKey, openAgent, onAsk]);
  useEffect(() => () => onAsk(null), [onAsk]);
  // a merged worktree row can split or switch to a promoted helper while its menu is open: drop the stale tab actions
  useEffect(() => {
    if (!asked?.open || kind !== "workspace" || agent === undefined || !list.current) return;
    if (!list.current.querySelector(`[data-menu="${CSS.escape(asked.key)}"][data-agent="${CSS.escape(agent)}"]`)) close();
  });
  return <>
    {asked?.open && <Whose address={pc && kind !== "pc" ? pc.address : ownAddress()}><AskedMenu asked={asked} subject={shownMenu} onClose={close} /></Whose>}
    {layout.said}
    {picked.said}
    {failed !== null && <Failed why={failed} onClose={() => setFailed(null)} />}
    {asksOfPc}
    {renamed && pc && <Rename {...renamed.kind === "tab" ? { title: t.renameTab, label: words.tabName } : { title: words.renameWorkspace, label: words.workspaceName }} save={words.save} name={renamed.name ?? pane?.title ?? ""}
      onName={(name) => void layout.change(renamed.kind === "tab" ? { do: "name_tab", tab: renamed.id, name } : { do: "name_workspace", workspace: renamed.id, name })} onClose={() => rename(null)} />}
    {closes?.key === key && pc && workspace && <CloseWorkspace key={key} {...{ pc, workspace, layout }} under={closes.group ? under : []} stays={closes.group ? 0 : under.length} onClose={() => setCloses(null)} />}
    {deletes === key && pc && workspace && <DeleteWorktree key={key} {...{ pc, workspace }} onClose={() => setDeletes(null)} />}
  </>;
}
