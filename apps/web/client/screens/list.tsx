import { ChevronDown, ChevronRight, GitBranch, Monitor, PanelLeft, Pin, Plus, Settings, Undo2 } from "lucide-react";
import { Fragment, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { COLLIE, isCollie, type Pane, type Status, type Workspace } from "../../../../packages/wire/v1-first.ts";
import { Edge, useSize } from "../edge.tsx";
import { enter, go, isShown, lead } from "../go.ts";
import { composes, useKey, written } from "../keys.ts";
import { later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";
import { type Choice, More } from "../more.tsx";
import { joins } from "../moves.ts";
import { Clear, Mark, SEARCH, SettingsLink, TOOL, useNarrow, useSigns } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { canBegin, halts, isAway, isOn, lastLooked, linkTo, ownOf, dogsOf, paneOf, panesOf as panesNow, pcAt, pcOf, pinsIn, shownOf, todays, workspacesOf } from "../pcs.ts";
import { placings } from "../placing.ts";
import { PullMark } from "../pull.tsx";
import { standOf } from "../read.ts";
import { oldName, recall, remember } from "../remember.ts";
import { Restarted } from "../restarted.tsx";
import { saved, settings, settingsVersion, subscribeSettings, touch } from "../settings.ts";
import sheep from "../sheep.svg?no-inline";
import { awayAt, use, usedAt, Whose } from "../used.ts";
import { allPcs, choosePc, devicesAt, DOOR, elsewhere, type Elsewhere, HOME, PAGE, whyAt } from "../way.ts";
import { useAway } from "../why.tsx";
import { t } from "../words.ts";
import { type Branch, branchNote, nameOf, onOf, pinnedFirst, separateBackground, tagOf, viewed } from "../workspaces.ts";
import { type Given, groupIn } from "./agent-row.tsx";
import { Agents, Arrange, useOrder } from "./agents.tsx";
import { useEarlyMenu } from "../early.ts";
import { countOf } from "../run.ts";
import { foundIn } from "./found.ts";
import type { AskedRow, Written } from "./list-menu.tsx";
import { useHold } from "./hold.ts";
import type { Standing } from "./pauses.ts";
import { Asks, Behind, BUTTON, keyOf, openIn, type Place, ROW, SIGN, SMALL, State, TREE, troubleIn } from "./rows.tsx";
import { Naming } from "./tabs.tsx";
import type { NewSpace } from "./plus.tsx";
import type { Held, Twig } from "./tree.tsx";
import { agentKey, treeNow, workspaceKey } from "./tree-now.ts";

/** What a right click and a resting finger have for a row, what is left of the accounts, and the line at the foot; main.tsx fetches them after the list, also while that is folded: after an update they are gone, and that line says so. */
export const useListMenu = later(() => import("./list-menu.tsx")), useUsage = later(() => import("../usage.tsx")), useNotice = later(() => import("../notice.tsx"));
const useHeldPages = later(() => import("./held-pages.tsx"));

/** What draws the agents under their workspaces, where somebody has them there: main.tsx begins with it then. */
export const useTree = later(() => import("./tree.tsx"));
/** The half of the list that is Collie's, where a PC has one. */
const useCollie = later(() => import("./collie.tsx"));

/** A row that opens something, and is lit while that is open. */
const OPENS = "hover:bg-row-hover aria-[current]:bg-row aria-[current]:font-semibold aria-[current]:text-strong";

/** The workspaces of every PC with their worktrees, and below them every agent. `chosen` is the one beside it that somebody is in, `front` that of the address, and `hide` folds the list away. */
export function List({ pcs: all, stand, outbox, drafts, read, chosen, front, covered, hide, newSpace }: ScreenProps & { stand: Standing; chosen?: string | undefined; front?: string | undefined; hide?: (() => void) | undefined; newSpace: NewSpace }) {
  const pcs = shownOf(all), own = ownOf(all);
  // nobody knows what an agent does on a PC that is off
  const panesOf = (pc: PcView, workspace: Workspace): Pane[] => panesNow(pc, workspace).map((pane) => isAway(all, pc) ? { ...pane, status: "idle", failed: false, background: false, backgroundCount: undefined, since: undefined, context: undefined, plan: undefined, notes: undefined } : stand.get(`${pc.address}|${pane.id}`)!.shown);
  const sent = useSyncExternalStore(outbox.subscribe, outbox.items);
  const seen = useSyncExternalStore(read.subscribe, read.panes);
  useSyncExternalStore(placings.subscribe, placings.now);
  /** What is looked for; null while nobody looks for anything. */
  const [wanted, setWanted] = useState<string | null>(null);
  const [isOpen, fold] = useFolds(), menu = useListMenu(false), /** The workspace or PC whose name is written in its row now. */ [writes, write] = useState<Written | null>(null), /** The workspace row whose context menu is open now. */ [asked, setAsked] = useState<AskedRow | null>(null), usage = useUsage(), why = useAway();
  // its name has the address of its PC already
  useEarlyMenu(menu !== null, useListMenu.get, (name) => { const pc = all.find(({ address }) => name.slice(name.indexOf(":") + 1).startsWith(`${address}|`)); return `${pc && countOf(pc)}`; }, "pc", "workspace", "agent");
  useSyncExternalStore(subscribeSettings, settingsVersion);
  const foldHelpers = settings.foldHelpers, wants = treeNow(), grown = useTree(wants !== null), tree = grown && wants, [order, reorder] = useOrder();
  /** Whether what stands under a workspace shows: until somebody folds it here, as they did on the old client's list. */
  const isUnfolded = (pc: PcView, { id, repo }: Workspace): boolean => {
    const away = tree && saved(`ovis:workspace-agents-folded:${oldName(pc.address)}`);
    return isOpen(`${pc.address}|${id}`, !(Array.isArray(away) && away.includes(id)) && (repo?.linked || recall(`ovis:worktree-group-collapsed:${oldName(pc.address)}:${repo?.id}`) !== "1"));
  };
  /** What the menu of a row is known by. A device that may only watch gets none, but to hide a PC. */
  const menuOf = (kind: "pc" | "workspace" | "agent", pc: PcView, id = ""): string | undefined => (kind === "pc" && pc.id !== null || isOn(pc) && canBegin(all, pc)) ? `${kind}:${pc.address}|${id}` : undefined;
  const narrow = useNarrow();
  /** How high the workspaces are above the agents, once somebody moved the edge between them. */
  const [height, resize] = useSize("ovis:next-folders-height", "ovis:sidebar-split");
  /** One that stands alone needs no name, but for another one than the PC the page came from. */
  const many = pcs.length > 1 || pcs[0]!.id !== null;
  /** What the keyboard was at when it came to the search, which gives it back. */
  const before = useRef<HTMLElement | null>(null);
  const field = useRef<HTMLInputElement>(null), list = useOpenInSight(pcs.some(({ connection }) => connection === "connecting"));
  // a phone's list has to come first
  useKey("search", () => { if (narrow) go(`${HOME}/`); setWanted(wanted ?? ""); field.current?.focus(); field.current?.select(); });
  const searching = wanted !== null, away = narrow && !covered, notice = useNotice(!away);
  useEffect(() => { if (searching && !away) field.current?.focus(); }, [searching, away]);

  const word = wanted?.trim().toLowerCase() ?? "";
  const collies = pcs.filter((pc) => paneOf(pc, COLLIE)), collie = useCollie(collies.length > 0);
  /** Which half somebody turned to since the pane beside the list was opened: that has it turned to its own. What is looked for is in Work. */
  const [half, turnTo] = useState<{ at: string | undefined; collie: boolean } | null>(null), isCollies = collies.length > 0 && collie !== null && !word && (half && half.at === chosen ? half.collie : chosen !== undefined && isCollie(chosen.slice(chosen.lastIndexOf("|") + 1)));
  /** Beside the list stands what the half has that somebody turns to, as they left it, and around that what is only shown there. A phone has the list alone. */
  const turn = (collie: boolean): void => {
    // what is looked for is in Work
    if (collie) setWanted(null);
    if (narrow) return turnTo({ at: chosen, collie });
    const last = viewed().find((key) => collies.some((pc) => dogsOf(pc).some(({ id }) => key === `${pc.address}|${id}`))), to = collie ? last ? linkTo(pcAt(collies, last)!, last.slice(last.lastIndexOf("|") + 1)) : linkTo(collies[0]!, COLLIE) : lastLooked(all, false, true, isShown);
    // the half is that of what stands there then, also for whoever goes back
    turnTo(to ? null : { at: chosen, collie });
    if (to) { enter(""); go(to); }
  };
  // what is found is read from the top
  useLayoutEffect(() => { if (word) for (const half of list.current?.querySelectorAll(".scrolls") ?? []) half.scrollTop = 0; }, [word, list]);
  // where one was last in a workspace comes before what stands in front there
  const { branchesOf, allOf, placesOf, lastOf, isRow, everyone, opens: opensOf, first } = foundIn(pcs, word, panesOf, [...chosen === undefined ? [] : [chosen], ...viewed()]);
  /** Finished and looked at on this device is as good as at rest. */
  const statusOf = ({ pc, pane }: Omit<Place, "workspace">): Status => standOf(seen, `${pc.address}|${pane.id}`, pane);
  const pins = pinsIn(all);
  const pinnedOn = (pc: PcView): string[] => pins.flatMap(({ on, kind, id }) => on === pc && kind === "workspace" ? [id] : []);
  // what is looked for shows also where it was folded away; a phone has less room for both, so it has a fold of its own
  const room = narrow ? "agents-phone" : "agents", agents = word !== "" || isOpen(room);

  /** As in the Herdr app a workspace leaves it to its agents to say how they stand, as long as the list of them is there. */
  const herdr = useSigns() === "herdr", silent = herdr && agents && tree !== "alone";

  /** The row of a workspace. `folded` are the ones under it that are not shown: it speaks for them too. With the agents under it, `twig`, it speaks for those alone that have no row there. */
  const row = (pc: PcView, workspace: Workspace, folded: readonly Workspace[], place: "top" | "head" | "under", twig?: { hidden: readonly Place[]; /** One of its agents has a row, which is the one that is lit. */ here: boolean; /** Its sign is the button that folds them. */ folds: boolean }): ReactNode => {
    const own = allOf(pc, workspace), opens = opensOf(pc, workspace), hidden = twig?.hidden ?? folded.flatMap((other) => allOf(pc, other)), more = twig ? hidden.length : folded.length;
    const urgency = (each: Place): number => {
      const status = statusOf(each);
      // work that ended beside it does not hide that what it opens still works
      if (status === "done" && !each.pane.failed && each.workspace === workspace && statusOf(opens) === "working" && !opens.pane.background) return 5;
      return troubleIn(sent, each) ? 0 : status === "blocked" ? 1 : each.pane.failed ? 2 : status === "done" ? 3 : status === "working" ? each.pane.background ? 4.5 : 4 : status === "idle" && each.pane.backgroundCount ? 4.5 : openIn(sent, each) ? 6 : 7;
    };
    const those = [...twig ? [] : own, ...hidden].filter(({ pane }) => pane.agent).sort((a, b) => urgency(a) - urgency(b));
    // that a message did not arrive is no sign of how one stands, and the list of the agents may have that one folded away
    const first = silent ? those.find((each) => troubleIn(sent, each)) ?? those.find((each) => openIn(sent, each)) : those[0];
    const ofRow = menuOf("workspace", pc, workspace.id), onMenu = ofRow !== undefined && asked?.key === ofRow && asked.agent === undefined;
    const lit = !twig?.here && own.some((each) => keyOf(each) === chosen), sign = `flex-none ${lit || onMenu ? "text-strong" : "text-dim"}`;
    // for terminals that are in no workspace its menu may have nothing
    const asks = menu !== null && ofRow !== undefined && (!workspace.loose || pinnedOn(pc).includes(workspace.id));
    /** Words at its end, or nothing, in place of the small sign that "…" stands before. */
    const words = silent && !first || first !== undefined && (troubleIn(sent, first) || openIn(sent, first) || herdr && !first.pane.failed && statusOf(first) === "blocked");
    if (writes?.at === `${pc.address}|${workspace.id}`) return <div className={`${ROW} ${place === "under" ? "min-h-6.5 pl-8" : "min-h-7"}`}><span className={place === "under" ? "w-3.5 flex-none" : SIGN} /><Naming {...writes} /></div>;
    return <><a {...use("list_workspace")} href={linkTo(pc, opens.pane.id)} data-menu={ofRow} data-asked={onMenu ? "" : undefined} title={[nameOf(workspace), workspace.folder, onOf(workspace)].filter(Boolean).join(" · ") || undefined} aria-current={lit ? "page" : undefined}
      className={`peer ${ROW} ${onMenu ? "bg-accent-soft text-strong shadow-[inset_0_0_0_1px_var(--accent)] aria-[current]:font-semibold" : `${OPENS} group-hover/row:bg-row-hover ${place === "under" ? "text-name" : "text-text"}`} touch:min-h-11 ${asks ? "touch:pr-11" : ""} ${ofRow === undefined || !words ? "" : workspace.pulls ? "pr-9" : asks ? "group-hover/row:pr-9 group-has-focus-visible/row:pr-9" : ""} ${place === "under" ? "min-h-6.5 pl-8" : "min-h-7"}`}>
      {/* where others are under it, its sign is the button that folds them */}
      {/* of a worktree: the agent a press on it opens, as today's list has it */}
      {place === "under" ? twig?.folds ? <span className="w-3.5 flex-none" /> : opens.pane.agent && !twig ? <Mark agent={opens.pane.agent} size={14} tint="text-text" /> : <GitBranch size={14} className={sign} /> : <span className={SIGN}>{place === "top" && (workspace.repo?.linked ? <GitBranch size={15} className={sign} /> : <Tag id={workspace.id} />)}</span>}
      {settings.twoRows ? <span className="min-w-0">
        <span className="title block truncate leading-5">{nameOf(workspace)}</span>
        <small className="block truncate pb-0.5 text-xs text-dim">{opens.pane.topic || opens.pane.title}</small>
      </span> : <span className="title min-w-0 truncate leading-5">{nameOf(workspace)}</span>}
      {more > 0 && <small className={`flex-none tabular-nums ${SMALL} ${lit || onMenu ? "text-dim" : "text-faint"}`}>+{more}</small>}
      <Behind lit={lit || onMenu}>{workspace.detached ? t.detached : branchNote(workspace)}</Behind>
      {pinnedOn(pc).includes(workspace.id) && <Pin size={12} className="flex-none text-faint" role="img" aria-label={t.pinned} />}
      {workspace.pulls && <PullMark pulls={workspace.pulls} of={pc.watch ? undefined : `${pc.address}|${workspace.id}`} small />}
      {/* a mark that a pointer rests on does not go from under it, nor as the menu comes */}
      {ofRow !== undefined && !words && (asks || workspace.pulls) && <span className={`w-4 flex-none touch:hidden ${workspace.pulls ? "" : "hidden group-hover/row:block group-has-focus-visible/row:block"}`} />}
      {/* its place is kept, so that what stands before it stands in one line */}
      {(!silent || first) && <span className="grid min-w-3 flex-none">{first && <State place={first} status={statusOf(first)} sent={sent} />}</span>}
    </a>{asks && <Asks name={nameOf(workspace)} of={ofRow} at={`size-6 touch:right-0 touch:size-11 ${words ? "right-2" : "right-5.5"}`} />}</>;
  };
  /** Its sign, which folds away what stands under a workspace: an arrow under the pointer or where that is folded; as wide as a finger needs, over the edge of the list. */
  const folds = (pc: PcView, workspace: Workspace, open: boolean, label: string, step: 0 | 1): ReactNode => <button type="button" {...use("list_fold")} data-menu={menuOf("workspace", pc, workspace.id)} className={`group/sign absolute inset-y-0 grid place-items-center rounded-md hover:bg-hover touch:w-11 ${step ? "left-6.5 w-6.5 touch:left-4.25" : "left-0 w-8 touch:-left-2 touch:pl-1"}`} aria-label={label} aria-expanded={open} onClick={() => fold(`${pc.address}|${workspace.id}`, !open)}>
    {open ? <><span className="group-hover/sign:hidden group-focus-visible/sign:hidden">{workspace.repo?.linked ? <GitBranch size={step ? 14 : 15} className="text-dim" /> : <Tag id={workspace.id} />}</span><ChevronDown size={14} strokeWidth={2.5} className="hidden group-hover/sign:block group-focus-visible/sign:block" style={{ color: tagOf(workspace.id) }} /></> : <ChevronRight size={14} strokeWidth={2.5} style={{ color: tagOf(workspace.id) }} />}</button>;
  /** What there is to show of a workspace: all of it, or what fits what is looked for, below it. */
  const fitsOf = (pc: PcView, { workspace, under }: Branch): Branch[] => {
    const fit = (other: Workspace): boolean => placesOf(pc, other).length > 0, left = under.filter(fit);
    return left.length > 0 || fit(workspace) ? [{ workspace, under: left }] : [];
  };
  /** A person has pages there still whose panes are gone. A phone shows none of any, and who looks for something looks for no page. */
  const holds = (pc: PcView): boolean => !word && !touch && !pc.watch && (pcOf(pc)?.pages?.length ?? 0) > 0, pages = useHeldPages(pcs.some(holds));
  const trees = pcs.map((pc) => ({ pc, branches: pinnedFirst(branchesOf(pc), pinnedOn(pc)).flatMap((branch) => fitsOf(pc, branch)) })), nothing = trees.every(({ branches }) => branches.length === 0);

  const groupOf = groupIn(statusOf), given: Given = { statusOf, chosen, sent, menuOf: ({ pc, pane }) => menuOf("agent", pc, pane.id), asks: menu !== null }, pinned = pins.flatMap(({ on, kind, id }) => kind === "pane" ? everyone.filter(({ pc, pane }) => pc === on && todays(pane) === id).map(keyOf) : []);
  /** The agents under their workspaces stand still while the pointer is over them, but for whoever looks for one. */
  const { held, free, part, over } = useHold((): Held => {
    const all = trees.flatMap(({ pc, branches }) => branches.flatMap((branch) => twigsIn(pc, branch, null).keys));
    return { at: new Map(all.map((key, at) => [key, at])), known: new Set([...all, ...everyone.map(agentKey), ...trees.flatMap(({ pc, branches }) => branches.flatMap(({ workspace, under }) => [workspace, ...under].map((one) => workspaceKey(pc, one))))]), asking: new Set(everyone.filter((place) => groupOf(place) === "blocked").map(agentKey)) };
  });
  /** Of a PC of which nothing was there to be seen then, nothing is held. */
  const heldIn = (pc: PcView, branches: readonly Branch[]): Held | null => !word && branches.some(({ workspace }) => held?.known.has(workspaceKey(pc, workspace))) ? held : null;
  /** A workspace that comes meanwhile has a row once the pointer is gone, as whatever comes under one; below the others at once if somebody opened it here, or has put into it what was there. */
  const standing = (pc: PcView, branches: readonly Branch[], as: Held | null): readonly Branch[] => {
    if (!as) return branches;
    const isKnown = ({ workspace }: Branch): boolean => as.known.has(workspaceKey(pc, workspace)), has = (one: Workspace): boolean => as.known.has(workspaceKey(pc, one)) || placesOf(pc, one).some((place) => keyOf(place) === chosen || as.known.has(agentKey(place)));
    return [...branches.filter(isKnown), ...branches.filter((branch) => !isKnown(branch) && [branch.workspace, ...branch.under].some(has))];
  };
  const twigsIn = (pc: PcView, branch: Branch, as: Held | null) => grown!.twigsOf(pc, branch, {
    agentsOf: (workspace) => placesOf(pc, workspace).filter(isRow), groupOf, order: grown!.orderIn(tree!, order), pinned: tree === "alone" ? pinned : [], chosen, held: as,
    isOpen: (workspace) => word !== "" || isUnfolded(pc, workspace), unfolds: (agent) => word !== "" || isOpen(`helpers:${keyOf(agent)}`, !foldHelpers),
  });
  // whoever pins one, or no more, sees it go at once. And what stood there was not all that there is: during a search, without the agents, or of a PC that answers only now
  const pinnedNow = pinned.join(" "), answer = pcs.flatMap((pc) => isOn(pc) ? pc.address : []).join(" ");
  useLayoutEffect(() => { free(); }, [pinnedNow, word === "", tree, answer]);

  const on = pcAt(all, chosen) ?? own, keys = written("search")?.replaceAll("+", " ").replace("Shift", "⇧");
  const plus = isOn(on) && canBegin(all, on) && <button type="button" {...use("list_new")} className={`${BUTTON} text-dim disabled:opacity-50`} disabled={newSpace.busy(on)} aria-label={t.newSpace} title={t.newSpace} onClick={() => newSpace.start(on)}><Plus size={16} /></button>;
  const hides = hide && <button type="button" {...use("sidebar_by_button")} className={`${BUTTON} text-dim`} aria-label={t.hideList} title={written("list", t.hideList)} onClick={hide}><PanelLeft size={16} /></button>;
  if (own.connection === "signed_out") return <section className="list h-full bg-chrome p-2">{hides && <div className="flex justify-end">{hides}</div>}<p className="p-6">{t.signIn} <a className="text-accent" href={whyAt("")}>{t.openOvis}</a></p></section>;
  return (
    <section ref={list} /* what is taken before the part is here that draws it (early.ts): a browser would draw the link itself */ onPointerDown={touch ? undefined : useListMenu.want} onDragStart={menu ? undefined : (event) => event.preventDefault()} tabIndex={-1} className="list flex h-full min-h-0 flex-col bg-chrome pl-safe text-sm outline-none touch:text-base" aria-label={t.workspaces}>
      {narrow && <Restarted pcs={all} inList />}
      {newSpace.said}
      {menu && <menu.ListMenu {...{ pcs: all, list, drafts }} chosen={covered ? undefined : front} searching={word !== ""} tree={tree} write={narrow ? undefined : write} onAsk={setAsked} />}
      <div className="flex flex-none items-center gap-1 px-2 py-2 touch:pt-2.5">
        <label className="flex h-7.5 min-w-0 flex-1 cursor-text items-center gap-2 rounded-md bg-row-hover px-2 text-faint outline-accent has-[input:focus]:outline-1 touch:h-11">
          <img src={sheep} alt="" width={16} height={16} className="flex-none" />
          <input ref={field} type="search" {...use("sidebar_filter")} data-sought={wanted === null ? undefined : ""} className={`h-full min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-faint touch:text-field ${SEARCH}`} value={wanted ?? ""} placeholder={t.searchOvis} aria-label={t.search} title={written("search", t.search)}
            onFocus={({ relatedTarget }) => { if (relatedTarget) before.current = relatedTarget as HTMLElement; setWanted(wanted ?? ""); }} onBlur={() => { if (wanted === "") setWanted(null); }} onChange={({ target: { value } }) => setWanted(value)}
            onKeyDown={({ key, nativeEvent, currentTarget }) => {
              if (composes(nativeEvent)) return;
              const opens = key === "Enter" && word !== "" && first();
              if (opens) { usedAt(opens.pc.address, "list_agent"); lead(linkTo(opens.pc, opens.pane.id)); }
              if (opens || key === "Escape") setWanted(null);
              if (opens || (key === "Escape" && narrow)) currentTarget.blur();
            }}
            // not before the key is let go: held, it would go on in a terminal and stop what works there
            onKeyUp={({ key, currentTarget }) => { if (key === "Escape" && wanted === null && !narrow) { currentTarget.blur(); before.current?.focus(); } }} />
          {keys && !wanted && tree !== "alone" && <kbd aria-hidden className={`flex-none font-sans touch:hidden ${SMALL}`}>{keys}</kbd>}
          {wanted && <Clear act={() => { field.current?.focus(); setWanted(""); }} />}
        </label>
        {grown && tree === "alone" && <><grown.Waits places={everyone.filter((place) => groupOf(place) === "blocked")} /><Arrange order={grown.orderIn(tree, order)} arrange={(change) => { reorder({ ...order, ...change }); free(); }} /></>}
        {plus}
        {hides}
      </div>
      {collie && collies.length > 0 && <collie.Halves isCollies={isCollies} turn={turn} />}
      {collie && isCollies && <collie.Collies {...{ pcs: all, collies, sent, statusOf, chosen }} />}
      {/* with every PC folded it is as high as their names, whatever room somebody gave it */}
      <div ref={part} {...tree && over} hidden={isCollies} className="flex min-h-0 flex-1 basis-0 flex-col not-has-[li]:flex-none!" style={height && agents && tree !== "alone" ? { flex: `0 1 ${height}px` } : undefined}>
        <div className={`scrolls min-h-0 flex-1 pb-2 pl-2 ${tree && held ? "[overflow-anchor:none]" : ""}`}>
          {word && nothing && !pcs.some(holds) && pcs.some(({ seen }) => seen !== null) && <p className="p-2 text-dim">{t.nothingFound}</p>}
          {trees.map(({ pc, branches: there }) => {
            const as = tree && heldIn(pc, there), branches = standing(pc, there, as);
            // A selected workspace or one waiting for a reply must stay reachable.
            const [main, behind] = settings.separateBackground && !word
              ? separateBackground(branches, (one) => allOf(pc, one).some((place) => keyOf(place) === chosen || statusOf(place) === "blocked"))
              : [branches, []];
            const back = `background:${pc.address}`, showBack = isOpen(back, false);
            // as it was folded in the old client, until somebody turns it here
            const shut = many && !word && !isOpen(`pc:${pc.address}`, recall(`ovis:pc-collapsed:${PAGE === null ? "" : `${PAGE}:`}${pc.id ?? "local"}`) !== "1"), way = pc.id === null ? t.host : t.ways[pc.way ?? ""], Arrow = shut ? ChevronRight : ChevronDown, ofPc = menuOf("pc", pc);
            return (branches.length > 0 || (many && !word) || holds(pc)) && <Whose key={pc.address} address={pc.address}><section {...awayAt(pc.address)} className="pc not-first:pt-1" aria-label={many ? pc.name : undefined}>
              {many && (writes?.at === `${pc.address}|` ? <div className={`${ROW} min-h-6.5`}><span className={SIGN}><Monitor size={14} className="text-dim" /></span><Naming {...writes} /></div> : <h3 className={`group/row relative ${isAway(all, pc) ? "opacity-70" : ""}`} data-menu={ofPc}><button type="button" {...use("list_fold")} className={`${ROW} ${SMALL} min-h-6.5 hover:bg-row-hover touch:min-h-11 ${pc === on && chosen !== undefined ? "text-text" : "text-dim"}`} aria-expanded={!shut} onClick={() => fold(`pc:${pc.address}`, shut)}>
                <span className={SIGN}><Monitor size={14} className="text-dim" /></span><span className="min-w-0 truncate">{pc.name}</span>
                {way && <small className="flex-none text-[1em] text-faint">{way}</small>}
                {pc.connection === "connecting" && isOn(own) && <small className="min-w-0 truncate text-[1em]">{t.connection.connecting}</small>}
                <span className={`ml-auto flex flex-none items-center gap-2 pl-7 text-dim touch:pl-11 ${menu && ofPc ? "group-hover/row:pl-14 group-has-focus-visible/row:pl-14" : ""}`}><i role="img" aria-label={t.connection[isOn(pc) ? "live" : pc.connection]} className={`size-1.75 rounded-full ${isOn(pc) ? "bg-done" : pc.connection === "connecting" ? "bg-notice" : "bg-line-strong"}`} /><Arrow size={14} className="-mx-px" /></span></button>
                {isOn(pc) && canBegin(all, pc) && <button type="button" {...use("list_new")} className={`${BUTTON} absolute inset-y-0 right-8.5 my-auto text-dim opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 disabled:opacity-50 touch:opacity-100`} disabled={newSpace.busy(pc)} aria-label={`${t.newSpace} · ${pc.name}`} title={t.newSpace} onClick={() => newSpace.start(pc)}><Plus size={14} /></button>}
                {menu && ofPc && <Asks name={pc.name} of={ofPc} at={`size-7 touch:hidden ${isOn(pc) && canBegin(all, pc) ? "right-15.5" : "right-8.5"}`} />}</h3>)}
              {pc.id !== null && why && <why.Whereabouts pc={pc} away={isAway(all, pc)} watch={own.watch} />}
              {!shut && branches.length === 0 && !holds(pc) && isOn(pc) && !pcOf(pc)?.problem && <p className={`pb-1 pl-8 text-faint ${SMALL}`}>{t.nothingOpen}</p>}
              {!shut && [main, behind].map((group, i) => group.length > 0 && <Fragment key={i}>
                {i === 1 && <button type="button" {...use("list_background")} className={`${ROW} min-h-8 w-full text-dim hover:bg-row-hover touch:min-h-11`} aria-expanded={showBack} onClick={() => fold(back, !showBack)}>
                  {showBack ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{t.background} <small>{behind.length}</small>
                </button>}
                {(i === 0 || showBack) && <ul className={isOn(pc) ? "" : "opacity-60"}>{group.map(({ workspace, under }) => {
                const open = word !== "" || isUnfolded(pc, workspace), isHere = (other: Workspace): boolean => other.panes.some((pane) => chosen === `${pc.address}|${pane}`);
                // the one that is open beside the list stays in sight
                const shown = under.filter((other) => open || isHere(other)), twigs = tree && twigsIn(pc, { workspace, under }, as), place = (twigs?.keys.length ?? under.length) > 0 ? "head" : "top";
                const isLit = (twigs: readonly Twig[]): boolean => twigs.some(({ families }) => families.some(({ agent, seen }) => [agent, ...seen].some((one) => keyOf(one) === chosen)));
                return <li key={workspace.id} ref={joins} className="workspace">
                  <div className="group/row relative">
                    {row(pc, workspace, under.filter((other) => !shown.includes(other)), place, twigs ? { hidden: twigs.hidden, here: isLit(twigs.twigs), folds: place === "head" } : undefined)}
                    {place === "head" && folds(pc, workspace, open, (tree ? t.agentsOf : t.worktreesOf)(nameOf(workspace)), 0)}
                  </div>
                  {twigs && grown ? twigs.twigs.length > 0 && <grown.Twigs given={{ ...given, asked: asked ?? undefined }} isPinned={(place) => tree === "alone" && pinned.includes(keyOf(place))} twigs={twigs.twigs} menuOf={(other) => menuOf("workspace", pc, other.id)} fold={(agent, open) => fold(`helpers:${keyOf(agent)}`, open)}
                    head={(twig) => <div className="group/row relative">{row(pc, twig.workspace!, [], "under", { hidden: twig.hidden, here: isLit([twig]), folds: twig.several })}{twig.several && folds(pc, twig.workspace!, twig.open, t.agentsOf(nameOf(twig.workspace!)), 1)}</div>} />
                    : shown.length > 0 && <ul>{shown.map((other) => <li key={other.id} ref={joins} className={`group/row ${TREE}`}>{row(pc, other, [], "under")}</li>)}</ul>}
                </li>;
              })}</ul>}
              </Fragment>)}
              {!shut && pages && holds(pc) && <pages.HeldPages {...{ pc, chosen }} look={OPENS} />}
            </section></Whose>;
          })}
        </div>
      </div>
      {!isCollies && everyone.length > 0 && tree !== "alone" && <Edge uses="list_resize_agents" way="down" label={t.agentsHeight} size={height} least={90} most={(room) => room - 90} resize={resize} onMove={() => { if (!isOpen(room)) fold(room, true); }} past={() => { if (isOpen(room)) fold(room, false); }}
        className="relative z-10 h-px flex-none cursor-row-resize bg-line outline-none before:absolute before:inset-x-0 before:-top-1 before:h-2 hover:bg-line-strong focus-visible:bg-accent active:bg-accent touch:before:inset-x-[calc(50%-3rem)] touch:before:-top-6 touch:before:h-8 touch:after:absolute touch:after:top-1/2 touch:after:left-1/2 touch:after:h-1 touch:after:w-8 touch:after:-translate-1/2 touch:after:rounded-full touch:after:bg-line-strong" />}
      {!isCollies && everyone.length > 0 && tree !== "alone" && <Agents places={everyone} searching={word !== ""} open={agents} turn={() => fold(room, !isOpen(room))} {...{ ...given, pinned, isOpen, fold }} />}
      {notice && !away && <notice.Notice pc={own} pcs={all} />}
      <footer className="mt-auto flex-none border-t border-line pb-safe">
        <div className="relative flex h-9.5 items-center pr-2 pl-1.75 touch:h-14 touch:pl-1">
          <SettingsLink size={16} />
          {/* A first start has no pane menu, and the notice for an upgrade is shown only once. */}
          <PcButton {...{ all, pcs, on, own }} backAt={(pc) => lastOf(workspacesOf(pc).flatMap((workspace) => allOf(pc, workspace)))} />
          <div className="relative flex h-full min-w-0 flex-1 items-center justify-end">{why && <why.Connection pc={own} />}{usage && <usage.Usage pcs={all.filter(({ twin }) => !twin)} />}</div>
        </div>
      </footer>
    </section>
  );
}

/** The PCs that only another page reaches, asked for again whenever somebody comes back: one may have been added or forgotten there. */
function useElsewhere(): readonly Elsewhere[] {
  const [others, setOthers] = useState<readonly Elsewhere[]>([]);
  useEffect(() => {
    if (!elsewhere) return;
    let over = false;
    const look = (): void => { if (!document.hidden) elsewhere!().then((now) => { if (!over) setOthers(now); }, (error: unknown) => { console.warn("Ovis: the other PCs of this device could not be read", error); }); };
    look();
    document.addEventListener("visibilitychange", look);
    return () => { over = true; document.removeEventListener("visibilitychange", look); };
  }, []);
  return others;
}

/** The other PCs: a press goes to what was open last on one, or to new work where nothing is; one that is off and of which nothing is known leads nowhere. It says on which one is, where that is not the PC the page came from. */
function PcButton({ all, pcs, on, own, backAt }: { all: readonly PcView[]; pcs: readonly PcView[]; on: PcView; own: PcView; backAt: (pc: PcView) => Place | undefined }) {
  const hint = (pc: PcView): string => {
    const waiting = workspacesOf(pc).flatMap((workspace) => panesNow(pc, workspace)).filter((pane) => pane.agent && halts(pane)).length;
    return isAway(all, pc) ? pc.connection === "update" ? t.updateOvis : t.connection[pc.connection] : waiting > 0 ? t.needYou(waiting) : "";
  };
  const others = useElsewhere(), known = new Set(all.map((pc) => pc.server ?? pcOf(pc)?.server));
  return <More label={t.pcsNow(on.name)} align="start" look={on === own ? `${TOOL} text-dim aria-expanded:bg-hover` : "flex h-8.5 max-w-28 min-w-8.5 flex-none items-center gap-1.5 rounded-sm px-2.25 text-accent hover:bg-hover aria-expanded:bg-hover touch:h-11 touch:px-3.25"}
    trigger={<><Monitor size={16} className="flex-none" />{on !== own && <span className={`min-w-0 truncate ${SMALL}`}>{on.name}</span>}</>} choices={[
      ...pcs.map((pc, index): Choice => {
        const place = backAt(pc), leads = place ? { href: linkTo(pc, place.pane.id) } : isOn(pc) && canBegin(all, pc) ? { href: `${HOME}${pc.address}/new` } : { off: true };
        return { id: `pc:${pc.address}`, icon: Monitor, label: pc.name, uses: "list_pc", hint: hint(pc), on: pc === on, ...leads, ...index === 0 ? { part: t.pcs } : {} };
      }),
      ...others.filter(({ server }) => !server || !known.has(server)).map(({ id, name, hint, open }): Choice => ({ id: `elsewhere:${id}`, icon: Monitor, label: name, uses: "list_pc", hint, on: false, act: () => { open().catch((error: unknown) => { console.warn("Ovis: that PC was not opened", error); }); } })),
      ...isOn(on) && canBegin(all, on) ? [{ icon: Plus, label: t.newWork, uses: "list_new" as const, part: "", href: `${HOME}${on.address}/new` }] : [],
      ...choosePc ?? allPcs ? [{ icon: Undo2, label: t.yourPcs, uses: "list_all_pcs" as const, part: "", act: choosePc ?? (() => { void allPcs!().then((at) => { location.assign(at); }); }) }] : [],
      ...own.watch ? [] : [{ icon: Plus, label: t.addPc, uses: "devices_add_pc" as const, part: "", href: DOOR ?? devicesAt() }, { icon: Settings, label: t.managePcs, uses: "list_manage_pcs" as const, href: devicesAt() }],
    ]} />;
}

const Tag = ({ id }: { id: string }) => <i aria-hidden className="block size-2.5 flex-none rounded-[3px]" style={{ background: tagOf(id) }} />;

const FOLDS = "ovis:next-folds";
/** What somebody folded (false) or unfolded, on this device, by name; all else is as it usually is. */
function useFolds(): [isOpen: (key: string, usual?: boolean) => boolean, fold: (key: string, open: boolean) => void] {
  const [chosen, choose] = useState<Readonly<Record<string, boolean>>>(() => { const kept = saved(FOLDS); return kept === null || typeof kept !== "object" || Array.isArray(kept) ? {} : kept as Record<string, boolean>; });
  useEffect(() => { remember(FOLDS, JSON.stringify(chosen)); }, [chosen]);
  return [(key, usual = true) => chosen[key] ?? usual, (key, open) => choose((now) => ({ ...now, [key]: open }))];
}

/** While the list comes, the rows of what is open are brought into sight in both its halves; `comes` until every PC was heard of, whose rows may push them out again. No row moves for one that is in sight, nor once somebody has scrolled or done anything in the list. */
function useOpenInSight(comes: boolean): RefObject<HTMLElement | null> {
  const list = useRef<HTMLElement>(null), left = useRef<Map<Element, number> | null>(new Map());
  useLayoutEffect(() => {
    if (!left.current || !list.current) return;
    const ends = new AbortController(), how = { capture: true, passive: true, signal: ends.signal };
    for (const done of ["pointerdown", "wheel", "keydown"]) list.current.addEventListener(done, () => { left.current = null; }, how);
    // it tells before the next picture, and on a phone again when the drawer is opened
    const sizes = new ResizeObserver(() => {
      if (!left.current || !list.current?.offsetHeight) return;
      let found = false;
      for (const half of list.current.querySelectorAll(".scrolls")) {
        const row = half.querySelector("[aria-current]")?.closest("li > *")?.getBoundingClientRect(), { top, bottom } = half.getBoundingClientRect();
        if (row) found = true;
        if (!row || half.scrollTop !== (left.current.get(half) ?? 0)) continue;
        if (row.top < top || row.bottom > bottom) half.scrollTop += (row.top + row.bottom - top - bottom) / 2;
        left.current.set(half, half.scrollTop);
      }
      // the address of an old alert has no row until it has become that of its pane
      if (found && !comes) left.current = null;
    });
    sizes.observe(list.current);
    return () => { sizes.disconnect(); ends.abort(); };
  });
  return list;
}
