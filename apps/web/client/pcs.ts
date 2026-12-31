import { panesIn } from "../../../packages/wire/shape.ts";
import { isCollie, OWN_CHROME } from "../../../packages/wire/v1-first.ts";
import type { Pane, Pc, Pin, Question, Stopped, Tab, Workspace } from "../../../packages/wire/v1.ts";
import { onClosed } from "./closed.ts";
import { inTime, writeAll } from "./kept.ts";
import { isSaid, PcConnection, type PcKept, type PcView } from "./pc.ts";
import { standing } from "./placing.ts";
import { LAST, oldName, oldPane, recall, remember } from "./remember.ts";
import { fits, runOf } from "./run.ts";
import { onHidden, saved, settings, touch } from "./settings.ts";
import { inBreaths } from "./together.ts";
import { HOME, isElsewhere, isReached, type Reached, reached, SERVED } from "./way.ts";
import { t } from "./words.ts";
import { lastOf, viewed } from "./workspaces.ts";

const KEEP_EVERY_MS = 1_000;

/** Every PC of the list, and what is kept of each between two visits. */
export class Pcs {
  /** Of each PC this device reaches by itself, by its address. */
  #connections = new Map<string, PcConnection>();
  #reached: readonly Reached[] = [];
  /** In the order somebody gave them on this device. */
  #views: readonly PcView[] | null = null;
  /** What came since the others were told last, while that is held from them. */
  #latest: readonly PcView[] | null = null;
  #changed = new Set<() => void>();
  #each = new Set<() => void>();
  #keeping: ReturnType<typeof setTimeout> | undefined;
  /** How old what was written last is: a tab that has heard nothing since has nothing to write, and another one may. */
  #written: Map<string, number>;

  /** `before` is what was kept of each PC, by its address. */
  constructor(private readonly before: Map<string, PcKept>, private readonly usage = false) {
    this.#written = new Map([...before].map(([address, { seen }]) => [address, seen]));
    this.#open();
    reached?.follow(this.#open);
    onHidden(this.#tell);
    onClosed((address, panes, tabs) => { for (const connection of this.#connections.values()) connection.drop(address, [...panes.map((id) => `pane:${id}`), ...tabs.map((id) => `tab:${id}`)]); });
    // why a PC is not reached is another matter then
    for (const turned of ["online", "offline"]) window.addEventListener(turned, this.#tell);
  }

  readonly views = (): readonly PcView[] => this.#views ??= arranged(this.#known());
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };
  /** For who has to hear of each change, as of a turn that ended just before the next one began, and sees it as `changed` is called. */
  readonly each = (changed: () => void): void => { this.#each.add(changed); };
  /** How it stands by now, for the same. */
  readonly latest = (): readonly PcView[] => this.#latest ?? this.views();
  wake(anew = false): void { for (const connection of this.#connections.values()) connection.wake(anew); }

  /** Writes down what the PCs show, at once: a page put away may never come back. */
  keepNow = (): void => {
    clearTimeout(this.#keeping);
    this.#keeping = undefined;
    // also what is held from the others for a moment
    const views = this.#known(), all = new Map<string, PcKept | undefined>(), /** As of when each is told here. */ seenAt = new Map<string, number>();
    for (const { address, entities, seen, watch } of views) {
      if (seen === null || seen === this.#written.get(address)) continue;
      this.#written.set(address, seen);
      seenAt.set(`pc:${address}`, seen);
      all.set(`pc:${address}`, { entities: [...entities.values()].map((entity) => entity.kind === "question" ? { ...entity, screen: undefined } : entity), seen, watch });
    }
    for (const [address, seen] of this.#written) if (!views.some((view) => view.address === address)) {
      this.#written.delete(address);
      if (!isElsewhere(address)) { seenAt.set(`pc:${address}`, seen); all.set(`pc:${address}`, undefined); }
    }
    // another window may have heard from it later
    void inTime(writeAll(all, (key, now) => ((now as PcKept | undefined)?.seen ?? 0) <= seenAt.get(key)!));
  };

  #open = (): void => {
    this.#reached = reached?.list() ?? [{ address: "", id: null, name: "" }];
    for (const [address, connection] of this.#connections) if (!this.#reached.some((pc) => pc.address === address)) { connection.close(); this.#connections.delete(address); }
    for (const pc of this.#reached) {
      const open = this.#connections.get(pc.address);
      if (open) { open.name(pc); continue; }
      const connection = new PcConnection(pc, undefined, this.before, this.usage, t.collie);
      this.#connections.set(pc.address, connection);
      connection.subscribe(this.#tell);
    }
    this.#tell();
  };

  #tell = (): void => {
    const before = this.#views;
    this.#views = this.#latest = null;
    this.#keeping ??= setTimeout(this.keepNow, KEEP_EVERY_MS);
    for (const changed of this.#each) changed();
    // until the rest is told all go on with what they were told last: one that knew more would undo what the others do
    if (!this.#mayTell()) { this.#latest = this.views(); this.#views = before; return; }
    for (const changed of this.#changed) changed();
  };
  #mayTell = inBreaths(3, this.#tell);

  /**
   * One that this device reaches by itself may stand behind another too: an address there opens it as well. The list shows
   * it by its own way alone, also while that is away: what waits to be sent, and what is written, is kept by address.
   */
  #known(): readonly PcView[] {
    const views = this.#reached.flatMap(({ address }) => this.#connections.get(address)!.views());
    // on a page that a PC serves two may say the same of themselves, as a copied machine does, and both are shown
    const itself = new Set(reached ? views.flatMap(({ address, server }) => server && isReached(address) ? [server] : []) : []);
    return views.map((pc) => pc.server && itself.has(pc.server) && !isReached(pc.address) ? shownAs(pc, { twin: true }) : pc);
  }
}

/** The same PC, shown otherwise. When it was `seen` last goes on without a new view each time, and so it does here. */
const shownAs = (pc: PcView, as: Partial<PcView>): PcView => Object.defineProperty({ ...pc, ...as }, "seen", { get: () => pc.seen, enumerable: true });

/** By the old client's name for each; one that was added since stands after those. Of two that go by one name each says the first signs of what it is by itself, four or as many as tell them apart. */
function arranged(pcs: readonly PcView[]): PcView[] {
  const place = ({ id }: PcView): number => { const at = settings.pcOrder.indexOf(id ?? "local"); return at < 0 ? settings.pcOrder.length : at; };
  const same = ({ name }: PcView): string => name.trim().toLowerCase();
  return [...pcs].sort((a, b) => place(a) - place(b)).map((pc) => {
    const others = shownOf(pcs).filter((other) => same(other) === same(pc) && other.server && other.server !== pc.server);
    if (!pc.server || others.length === 0) return pc;
    let signs = 4;
    while (signs < 12 && others.some(({ server }) => server!.slice(0, signs) === pc.server!.slice(0, signs))) signs += 1;
    return shownAs(pc, { name: `${pc.name} · ${pc.server.slice(0, signs)}` });
  });
}


/** The PC the page belongs to. */
export const ownOf = (pcs: readonly PcView[]): PcView => pcs.find(({ id }) => id === null) ?? pcs[0]!;
/** The PC of a place, as `address|pane`. */
export const pcAt = (pcs: readonly PcView[], place: string | undefined): PcView | undefined => pcs.find(({ address }) => place?.startsWith(`${address}|`));
/** What runs in a pane, by `address|pane`, and where. One that is in no workspace, as a Collie, is nowhere. */
export function placeAt(pcs: readonly PcView[], key: string): { pc: PcView; workspace: Workspace; pane: Pane } | undefined {
  const pc = pcAt(pcs, key), pane = pc && paneOf(pc, key.slice(pc.address.length + 1)), workspace = pane && workspacesOf(pc).find(({ panes }) => panes.includes(pane.id));
  return workspace && { pc, workspace, pane };
}
/** Those that are not hidden on this device, in the old client; a link and an alert open a pane of any. */
export function shownOf(pcs: readonly PcView[]): readonly PcView[] {
  const all = pcs.filter(({ twin }) => !twin), shown = all.filter(({ id }) => !settings.hiddenPcs.includes(id ?? "local"));
  return shown.length > 0 ? shown : all;
}
/** Also while it is cut off for a moment, but not where somebody did that. */
export const isOn = ({ connection, brief, cut }: Pick<PcView, "connection" | "brief" | "cut">): boolean => connection === "live" || (brief && !cut);
/** It does not answer, and that is not for this device having no connection: what stood there last asks nobody now. */
export const isAway = (pcs: readonly PcView[], pc: PcView): boolean => !isOn(pc) && pc.connection !== "connecting" && (isSaid(pc) || pcs.some(isOn));

export const pinKey = ({ pc, kind, id }: Pin): string => JSON.stringify([pc ?? null, kind, id]);
/** What is pinned, in its order, each with the PC it is on: the one the page belongs to keeps that for all of them, as in today's Ovis. */
export const pinsIn = (pcs: readonly PcView[]): (Pin & { on: PcView })[] => standing("pins", pcOf(ownOf(pcs))?.pins ?? [], pinKey).flatMap((pin) => {
  const named = pcs.find(({ id }) => id === (pin.pc ?? null)), on = named?.twin ? pcs.find(({ twin, server }) => !twin && server === named.server) : named;
  return on ? [{ ...pin, on }] : [];
});
/** The id today's Ovis has for a pane, which is another one once it went to another workspace. */
export const todays = ({ id, own }: Pane): string => own ?? id;

export const pcOf = ({ entities }: PcView): Pc | undefined => entities.get("pc") as Pc | undefined;
export const paneOf = ({ entities }: PcView, id: string): Pane | undefined => entities.get(`pane:${id}`) as Pane | undefined;
/** Whether a person has the web page of that pane still, though it is gone itself. */
export const isHeld = (pc: PcView, pane: string): boolean => pcOf(pc)?.pages?.some((page) => page.pane === pane) ?? false;
/** Stands for a pane that is gone, where such a page is shown. */
export const goneOf = (id: string): Pane => ({ kind: "pane", id, agent: null, status: "unknown", title: "", folder: "" });
/** The id by which the pane is told that herdr itself has as `own`, where that is another one: it went to another workspace. */
export const toldBy = ({ entities }: PcView, own: string): string | undefined => [...entities.values()].find((entity): entity is Pane => entity.kind === "pane" && entity.own === own)?.id;
/** One that the plugin omo-herdr-dag opens beside an OmO, to draw its jobs there: it calls that by the number of the conversation. */
export const isGraph = ({ agent, title }: Pane): boolean => !agent && /^DAG · [\da-f]{8}$/.test(title);
export const panesOf = (pc: PcView, workspace: Workspace): Pane[] => workspace.panes.flatMap((id) => paneOf(pc, id) ?? []);
/** The Collies of a PC, which stand in no workspace. */
export const dogsOf = ({ entities }: PcView): Pane[] => [...entities.values()].filter((entity): entity is Pane => entity.kind === "pane" && isCollie(entity.id));
const named = ({ id }: { id: string }): string => id;
export const workspacesOf = (pc: PcView): Workspace[] => standing(`${pc.address} workspaces`, (pcOf(pc)?.workspaces ?? []).flatMap((id) => pc.entities.get(`workspace:${id}`) as Workspace | undefined ?? []), named);
export const tabOf = ({ entities }: PcView, { id }: Pane): Tab | undefined => [...entities.values()].find((entity): entity is Tab => entity.kind === "tab" && panesIn(entity.shape).includes(id));
export const questionIn = ({ entities }: PcView, pane: string): Question | undefined =>
  [...entities.values()].find((entity): entity is Question => entity.kind === "question" && entity.pane === pane);
/** Under which its tabs are given another order. */
export const orderOf = (pc: PcView, workspace: Workspace): string => `${pc.address}|${workspace.id}`;
export const tabsOf = (pc: PcView, workspace: Workspace): Tab[] => standing(orderOf(pc, workspace), workspace.tabs.flatMap((id) => pc.entities.get(`tab:${id}`) as Tab | undefined ?? []), named);
/** What is left beside `pane`, which ended: in its tab, or else in the next one or the one before, as they stood while it `was` there, or in a newer one. undefined: nothing in its workspace. */
export function besideOf(was: PcView, now: PcView, pane: string): string | undefined {
  const workspace = workspacesOf(was).find(({ panes }) => panes.includes(pane)), tabs = workspace ? tabsOf(was, workspace).map(({ shape }) => panesIn(shape)) : [];
  const at = Math.max(0, tabs.findIndex((panes) => panes.includes(pane))), newer = workspacesOf(now).find(({ id }) => id === workspace?.id)?.panes ?? [];
  const left = [...tabs.slice(at), ...tabs.slice(0, at).reverse(), newer].map((panes) => panes.filter((id) => paneOf(now, id)));
  return lastOf(now.address, left.find((panes) => panes.length > 0) ?? []);
}
/** The face that the pane was left with, where it is the last one that this device showed: a link may have named another than it would open with by itself, and that is nobody's choice for the days to come. */
const leftWith = (pc: PcView, pane: string): string | undefined => { const last = recall(LAST), chat = linkTo(pc, pane, "").slice(HOME.length); return last === chat || last === `${chat}/chat` ? "" : last === `${chat}/terminal` ? "terminal" : undefined; };
/** Where a window goes that was not told where: to the pane that was looked at last on this device, of those there are; where these screens are new to it, to the one today's showed last; else to the first agent of its own PC, or its first terminal. `waits`: wait for a PC that is still connecting instead of skipping to an earlier one. `guesses`: false for whoever has a list to choose from where nothing was looked at yet. `stands`: whether one stands on the screen beside whatever comes, by `address|pane`. */
export function lastLooked(pcs: readonly PcView[], waits = true, guesses = true, stands?: (key: string) => boolean): string | undefined {
  // the page's own PC comes back first, and says a moment later how the others do
  const page = ownOf(pcs), shown = shownOf(pcs), on = shown.filter((pc) => !isAway(pcs, pc) || (pc.connection === "lost" && page.connection === "live"));
  // on app.ovis.sh somebody chose this PC: a pane of another one is not to stand in its place
  const held = !SERVED ? [page] : on.length > 0 ? on : shown;
  const all = held.flatMap((pc) => workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace)).map((pane) => ({ pc, pane }))), own = all.filter(({ pc }) => pc === page);
  for (const key of viewed()) {
    if (stands?.(key)) continue;
    const found = all.find(({ pc, pane }) => key === `${pc.address}|${pane.id}`);
    if (found) return linkTo(found.pc, found.pane.id, leftWith(found.pc, found.pane.id));
    if (waits && pcAt(held, key)?.connection === "connecting") return undefined;
  }
  // with a `page` it was kept on app.ovis.sh, where each page calls another PC its own
  const kept = (saved("ovis:selection") ?? {}) as { machine_id?: string; pane_id?: string; page?: string }, there = kept.page === undefined && kept.pane_id ? held.find(({ address }) => oldName(address) === (kept.machine_id ?? "local")) : undefined;
  // that PC says what it has a moment after this one
  if (waits && there?.connection === "connecting") return undefined;
  const isFree = ({ pc, pane }: (typeof all)[number]): boolean => !stands?.(`${pc.address}|${pane.id}`), free = own.filter(isFree), among = free.length > 0 ? free : own;
  const found = all.find((one) => one.pc === there && [one.pane.id, one.pane.own].includes(kept.pane_id) && isFree(one)) ?? (guesses ? among.find(({ pane }) => pane.agent) ?? among[0] : undefined);
  return found && linkTo(found.pc, found.pane.id);
}
/** What a restart ended there, and this device may start again: a terminal that is gone, or in which an agent runs again, offers none. */
export const stoppedIn = (pc: PcView): Stopped["panes"] => pc.watch || !isOn(pc) ? [] : (pcOf(pc)?.stopped?.panes ?? []).filter(({ pane }) => paneOf(pc, pane)?.agent === null);

/** The face each pane was looked at with last, since the page was opened. Another one is somebody's choice, and kept where the old client keeps it. */
const seen = new Map<string, string>(), CHOSEN = "ovis:view:";
/** What they were seen under: another choice of what panes open in puts all of them back on it. */
let opened: string | null | undefined;
const faces = (): Map<string, string> => { if (opened !== settings.opensWith) { opened = settings.opensWith; seen.clear(); } return seen; };
/** Where this page began an agent that the list does not show yet, and until when that is waited for; and where it has shown one. */
const begun = new Map<string, number>(), talked = new Set<string>(), BEGINS_MS = 10_000;
export const beginsIn = (address: string, pane: string): void => { begun.set(`${address}|${pane}`, Date.now() + BEGINS_MS); };
/** So long an agent that was begun there may still come. */
export const beginsFor = (address: string, pane: string): number => Math.max(0, (begun.get(`${address}|${pane}`) ?? 0) - Date.now());
/** Where one has come nobody waits for it any more, whichever pane is looked at: it may end before somebody is back. */
export function hasBegun(pcs: readonly PcView[]): void {
  for (const key of begun.keys()) { const pc = pcAt(pcs, key); if (pc && paneOf(pc, key.slice(pc.address.length + 1))?.agent) begun.delete(key); }
}
/** A chat needs somebody to talk with: a pane that has no agent is a terminal, whatever face its address names. */
export const isShell = (address: string, { id, agent }: Pane): boolean => agent === null && beginsFor(address, id) === 0;
/** A restart ended an agent there, also where this page never saw it. */
const isStopped = (pc: PcView, id: string): boolean => !!pcOf(pc)?.stopped?.panes.some(({ pane }) => pane === id);
const hadAgent = (pc: PcView, id: string): boolean => talked.has(`${pc.address}|${id}`) || isStopped(pc, id);
/** Whether it was one all along. Where an agent ended its chat is there again with the next one; in a shell the terminal stays when somebody starts one. */
export function wasShell(pc: PcView, pane: Pane): boolean {
  if (pane.agent || isStopped(pc, pane.id)) talked.add(`${pc.address}|${pane.id}`);
  return isShell(pc.address, pane) && !hadAgent(pc, pane.id);
}
export function seenWith(address: string, pane: string, face: string): void {
  const chat = `${address}|${pane}`;
  if ((faces().get(chat) ?? face) !== face) remember(CHOSEN + oldPane(chat), face || "chat");
  faces().set(chat, face);
}
/** As the old client opens one that was not looked at yet: with what was `chosen` for it, by the setting, or an agent's chat on a phone and the terminal on a PC. */
export const agentsFace = (chosen: string | null = null): string => (chosen ?? settings.opensWith ?? (touch ? "chat" : "terminal")) === "chat" ? "" : "terminal";
const firstFace = (pc: PcView, pane: string): string => paneOf(pc, pane)?.agent !== null || hadAgent(pc, pane) ? agentsFace(fits(pc.address, runOf(pc)) ? recall(CHOSEN + oldPane(`${pc.address}|${pane}`)) : null) : "terminal";

/** Collie has a chat alone. */
export const faceOf = (pc: PcView, pane: string): string => isCollie(pane) ? "" : faces().get(`${pc.address}|${pane}`) ?? firstFace(pc, pane);

export const linkTo = (pc: PcView, pane: string, face = faceOf(pc, pane)): string => `${HOME}${pc.address}/pane/${encodeURIComponent(pane)}${face && `/${face}`}`;
/** Where new work begins in a new tab of `workspace`. */
/** Whether new work can be begun on a PC from this device. */
export const canBegin = (pcs: readonly PcView[], pc: PcView): boolean => !ownOf(pcs).watch && !pc.watch && !isSaid(pc);
export const linkToNew = (pc: PcView, workspace: string): string => `${HOME}${pc.address}/new/${encodeURIComponent(workspace)}`;
/** Whether this device shows the web pages beside the panes of that PC. */
export const showsPages = (pc: PcView): boolean => !pc.watch && pcOf(pc)?.browses === true && (!touch || pcOf(pc)?.glances === true);
/** What its agent waits for stands in the chat alone: Ovis asks that itself, and no program does on its screen. */
const isInChat = (pc: PcView, pane: string): boolean => questionIn(pc, pane)?.tool === OWN_CHROME;
/** Where somebody sees what its agent waits for. */
export const linkToAsked = (pc: PcView, pane: string): string => linkTo(pc, pane, isInChat(pc, pane) ? "" : undefined);
/** Its agent waits for an answer, though it may go on meanwhile. */
export const needs = ({ status, asks }: Pane): boolean => status === "blocked" || !!asks;
/** It goes no further until somebody looks: it asks, or its turn failed. */
export const halts = (pane: Pane): boolean => needs(pane) || pane.failed === true;
/** How many agents go no further until somebody looks, as the title and the icon of the app say it: one that asks, and one whose turn failed. */
export const inNeed = (pcs: readonly PcView[]): number => shownOf(pcs).filter((pc) => isOn(pc) || pc.connection !== "connecting" && !isAway(pcs, pc)).flatMap((pc) => workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace))).filter((pane) => pane.agent && halts(pane)).length;
/** What the tab of the browser says: how many need somebody, and what one looks at, with a sign while its agent works, as far as its PC is `there` to say so. */
export const titleOf = (needs: number, one: { title: string; status?: Pane["status"] } | undefined, there: boolean | undefined): string => `${needs > 0 ? `(${needs}) ` : ""}${there && one?.status === "working" ? "◐ " : ""}${one?.title ? `${one.title} · ` : ""}Ovis`;
/** Where agents wait for an answer, and after those the ones whose turn failed, from `place` (`address|pane`) on and round again, so that one after the other has its turn. On a PC that is hidden they do while somebody is there. The very pane too, first of all, where what it asks is not on that `face` of it. */
export function waitingAfter(pcs: readonly PcView[], place: string | undefined, face?: string): string[] {
  const there = pcs.find(({ address }) => place?.startsWith(`${address}|`)), other = there?.twin && !isAway(pcs, there) ? there.server : undefined, shown = shownOf(pcs).filter(({ server }) => !other || server !== other);
  const all = pcs.filter((pc) => (pc === there || shown.includes(pc)) && !isAway(pcs, pc)).flatMap((pc) => workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace)).map((pane) => ({ pc, pane }))), here = all.findIndex(({ pc, pane }) => `${pc.address}|${pane.id}` === place);
  const at = all[here], from = at && face === "terminal" && isInChat(at.pc, at.pane.id) ? here : here + 1, round = [...all.slice(from), ...all.slice(0, Math.max(0, here))].filter(({ pane }) => pane.agent && halts(pane));
  return [...round.filter(({ pane }) => needs(pane)), ...round.filter(({ pane }) => !needs(pane))].map(({ pc, pane }) => linkToAsked(pc, pane.id));
}
