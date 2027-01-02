/**
 * Agents' control of browser panels (packages/protocol/browser-control.ts). An agent in a pane of this PC starts a
 * control of a panel of this PC: the server opens the panel's page in the agent's browser (headless-page.ts) and
 * answers with a key, of which it keeps only the sha256. Every action names that key.
 *
 * The person comes first. Whatever they do in the page makes it theirs at once (`uses`), before it is sent to the page; an
 * agent action is checked against that right before each thing it sends (a click, a part of the text typed, a step of
 * a scroll), with no await in between, so once the person has the page, or the control has ended, the agent sends nothing
 * more to it, and what it had under way is refused at once. An agent's actions run one at a time per page, in the order
 * they came. What the person does waits for none of them, nor for a page on its way: it is sent as it comes, after what was
 * sent to the page last.
 *
 * Whoever has the page has the windows that it opened (controlled-page.ts), and uses the one in front. What an agent's action
 * began in one it does in that one to its end, though another has come in front of it: nothing meant for one goes to another.
 *
 * A page that has a dialog open stands still until whoever has it answers that (page-dialogs.ts), and waits for them however
 * long that takes: no answer is made up for them. Nobody else waits with it. An action that the dialog opened on is done,
 * and says so; its agent is refused any other at once, but to answer, to close the window in front, to hand the page over or
 * to end the control.
 *
 * A field that asks for a file (page-files.ts) holds nobody up. Whoever has the page gives it one: a person picks it, and an agent,
 * which is told of it, names files of this PC (`give-files`), of which it can give none that a person could not. Where it goes on
 * with something else the field gets none.
 *
 * While a person holds the page its agent is told nothing of it either: what came of an action under way is refused as a click
 * is. Nobody has to say whose turn it is (page-turns.ts). A page that they only use goes back by itself once they have left it
 * alone, PERSON_HOLD_MS after a press or a key, or as they say something to its agent (`spoke`): a read or a screenshot waits for
 * that, and any other action is refused once after it, so that the agent sees what they have done before it goes on. A page
 * they took (`take`), or that its agent handed over with a reason (`handOver`), is theirs until they give it back (`handBack`);
 * of one that was handed over it is enough that they have said something to that agent since, which comes for it then, or that they
 * have signed in where that was asked of them (`signsIn`).
 *
 * A person may also open a page beside a pane (`openBeside`). It is theirs from the beginning, and no list names it before
 * they give it back, or say something to the agent in that pane: then it is a panel of that pane's tab, and an agent that starts
 * a control of it goes on in the page as they left it.
 *
 * An agent that is done gives up its control (`endByAgent`), and the page stays beside its pane as it is, for the person. In
 * the same conversation it goes on there. Any other agent gets a page of its own, at the panel's address, with nothing of
 * what that one wrote; unless a person has taken the page since: then it is theirs to hand over, as one that they opened is.
 *
 * The agent may also speak the DevTools Protocol to its page (agent-cdp.ts), on a loopback listener of this server's own
 * (agent-cdp-server.ts) that the start names. A connection is let in for the control's key alone, gives nothing but
 * refusals while a person holds the page, and closes as the page goes back to the agent, and with that key.
 *
 * A page may also be in the person's own Chrome (own-chromes.ts): one that a person opens there, or an agent that asks for it
 * once they have let it in. All of that is the same there, but that its agent has no DevTools Protocol of its own. A page does
 * not go from one browser to another: an agent that starts anew in the other one gets a page of its own there.
 *
 * The next server opens a page again at its last address, once somebody looks (sleeping-pages.ts). One that a person had is theirs all
 * that time. One that an agent drove is nobody's, and only the same conversation goes on in it.
 *
 * A page closes with its agent's pane, with the panel and with this server. One that a person holds outlives the first two,
 * until they give it back or close it. One that nobody uses for hours is closed too (`used`). Its panel stays, at whose
 * address its agent starts anew, and the browser keeps the sign-ins.
 */
import { randomBytes } from "node:crypto";
import type { PageEnded } from "../../../../packages/wire/v1.ts";
import { isKept } from "../../../../packages/browser/sites.ts";
import type { OwnChromes } from "./own-chromes.ts";
import { hasOngoingWork, isAgentAtRest, paneStatus } from "../../../../packages/protocol/agent-status.ts";
import {
  CONTROL_VIEWPORT, CONTROL_WAIT_MS, KEY_HEADER, PERSON_HOLD_MS, controlUrl,
  type ActionResult, type AgentAction, type OpenTab, type OwnBrowserId, type BrowserControl, type ControlAction,
  type ControlStarted, type ControlState, type PersonInput,
} from "../../../../packages/protocol/browser-control.ts";
import { BROWSER_CONTROL_END_REASONS, browserNotStarted, FILE_NOT_GIVEN } from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { AgentCdp, type CdpSocket } from "./agent-cdp.ts";
import { AgentCdpServer, type CdpConnection } from "./agent-cdp-server.ts";
import { does as agentDoes, TAKES_MS, windowOf } from "./agent-does.ts";
import { BrowserPanelRefused, type PanelPages } from "./browser-panels.ts";
import type { BrowserControlsOptions } from "./browser-control-options.ts";
import { aside } from "./chrome-cdp.ts";
import { type ControlledPage, IsFile, NotStarted, type PageView } from "./controlled-page.ts";
import { agentIn, type InPane, inPane, sameAgent, terminalOf } from "./in-pane.ts";
import { ActionFailed, type GoingAct, PageActs, siteOf } from "./page-acts.ts";
import { type Asked, isPast, type PageBeside } from "./page-beside.ts";
import type { KeptPage } from "./kept-pages.ts";
import { type Admitted, asked, type Control, goesOn, hash, isKeyOf, LOOKS, sameHerdr, shownOf, taken } from "./page-control.ts";
import { DialogOpen } from "./page-dialogs.ts";
import { clicked, isNamed, pressed, scrolled, typed } from "./page-input.ts";
import { signsIn } from "./page-sign-in.ts";
import { type Keeps, Turns } from "./page-turns.ts";
import { Watches } from "./page-watches.ts";
import { SleepingPages } from "./sleeping-pages.ts";

/** Each page is looked at so often, and closed once so many looks in a row have found nobody who uses it: three hours, without those in which this PC slept. One in the person's own Chrome that its agent is done with has ten minutes. */
const LOOK_MS = 60_000, MOST_UNUSED = 180, MOST_LEFT = 10;
/** Whoever asked for a page looks on for so long, until they ask again. */
const LOOKS_ON_MS = 10_000;

/** Why so many pages are over is remembered: one more, and the oldest is not. */
const MOST_ENDED = 50;
function keepsFew<T>(all: Map<string, T>, name: string, why: T): void {
  all.set(name, why);
  while (all.size > MOST_ENDED) all.delete(all.keys().next().value!);
}

export class BrowserControls implements PanelPages {
  private readonly controls = new Map<string, Control>();
  private readonly endedReasons = new Map<string, string>();
  /** by the terminal of the pane that it was beside: why the last page there ended, where that was in the person's own Chrome and nobody here has ended it */
  private readonly endedThere = new Map<string, PageEnded>();
  private readonly watches = new Watches();
  private readonly turns: Turns;
  /** the server is stopping: a start that resumes after it opens no browser */
  private stopped = false;
  private readonly now: () => number;
  /** So many things agents have done in all pages. */
  private acted = 0;
  /** So many pages were kept, and so many times one was chosen. */
  private kept = 0;
  private choices = 0;
  private readonly newKey: () => string;
  private readonly cdp: AgentCdpServer | null;
  private readonly unsubscribe: () => void;
  /** the pages of the server before this one */
  private readonly sleeps: SleepingPages;
  /** runs while there is a control */
  private looks: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly options: BrowserControlsOptions) {
    this.now = options.now ?? Date.now;
    this.newKey = options.newKey ?? (() => randomBytes(32).toString("base64url"));
    this.cdp = options.cdp === true ? new AgentCdpServer((panelId, key, socket) => this.connectCdp(panelId, key, socket)) : null;
    this.turns = new Turns({
      now: this.now, changed: ({ panelId }) => { this.changed(panelId); }, next: () => this.watches.next, isLeft: (control) => this.agentLeft(control), returned: (control) => { this.returned(control); },
    });
    options.panels.pages = this;
    this.sleeps = new SleepingPages(options.stateDir, options.panels, () => options.machines(), this.controls, (page) => this.reopens(page), this.now, (id) => { this.changed(id); }, options.localSnapshot && (() => options.localSnapshot!()));
    this.choices = this.sleeps.chosen;
    // the panels let a panel go on their own too (a tab no roster ever showed, once their wait is over): its control
    // goes with it. Only the panel is checked here; a pane is checked against a roster as it comes (observe)
    this.unsubscribe = options.panels.subscribe(() => {
      for (const control of [...this.controls.values()]) if (!taken(control) && this.panelLeft(control)) this.end(control, this.endReason(control));
      this.sleeps.forgets();
    });
  }

  /** Calls `listener` after each change of a control, a frame of its page among them, until the function it returns is called. */
  listen(listener: () => void): () => void { return this.watches.listen(listener); }
  private changed(panelId: string): void {
    this.watches.changed(panelId);
    this.sleeps.writes();
  }

  /** Beside which panes somebody looks at the page, or for it, each with who is told that one could not be opened again. */
  shows(panes: () => ReadonlyMap<string, (error: unknown) => void>): void { this.sleeps.shows(panes); }

  /** Opens a page of the server before this one where it was. Whose it was, it is from the beginning. */
  private async reopens({ id, url, file, agent, lifetime, kind, conversation, opened, listed, chosen, taken, until = 0 }: KeptPage): Promise<void> {
    const held = taken ? Infinity : until > this.now() ? until : 0;
    const control = this.keep(id, { agent, kind, conversation, lifetime, named: null, rosterSeen: true }, { reopened: true, address: url, file, opened: opened ? url : null, driven: !opened, listed, chosen, ...held > 0 && { holder: "person", personUntil: held, ...!taken && { inUse: true, leftAt: held } } });
    if (held > 0) this.turns.arms(control);
    const page = await this.open(control);
    page.tells({ kind: "reopened" });
    // they may have said meanwhile where else it is to go
    // nothing that an agent does: it goes on as a person takes the page
    if (!file || control.address !== url) await page.navigate(control.address ?? url).catch((error: unknown) => { control.file = error instanceof IsFile; });
  }

  /** Which pages somebody looks at by now, by their controls: of one that is far away pictures come for them alone. */
  looked(ids: ReadonlySet<string>, congested?: ReadonlySet<string>): void {
    for (const { panelId, page } of this.controls.values()) {
      page?.looked(ids.has(panelId));
      if (page && ids.has(panelId)) page.front().setCongested?.(congested?.has(panelId) ?? false);
    }
  }

  /** The controls, the one that began last first. */
  private newest(): Control[] {
    return [...this.controls.values()].reverse();
  }

  private local(): Machine | undefined {
    return this.options.machines().find((machine) => machine.id === LOCAL_MACHINE);
  }

  /**
   * The pane as this PC's roster shows it. That is read now where the kept one does not show it yet, and for an agent that `drives`
   * from there, with the conversation it is in: the kept one is some seconds old, and another may have begun since.
   */
  private async pane(paneId: string, drives = false): Promise<InPane> {
    const inRoster = (roster: SessionSnapshot | null | undefined | void): HerdrPane | undefined => roster?.panes.find((candidate) => candidate.pane_id === paneId);
    const kept = inRoster(this.local()?.snapshot);
    if (kept && !drives) return { ...inPane(kept, true), lifetime: this.local()?.snapshot?.herdr_lifetime };
    const roster = await this.options.localSnapshot?.().catch((error: unknown) => { if (!kept) throw error; }), now = inRoster(roster), pane = now ?? kept;
    if (pane === undefined) throw new BrowserPanelRefused("pane_not_found");
    return { ...inPane(pane, kept !== undefined), lifetime: (now ? roster : this.local()?.snapshot)?.herdr_lifetime, conversation: roster && now ? await this.options.conversation?.(roster, paneId) ?? null : null };
  }

  private panelLeft({ listed, panelId }: Control): boolean {
    if (listed) try { this.options.panels.get(panelId); } catch { return true; }
    return false;
  }

  private ended(panelId: string): BrowserPanelRefused {
    return new BrowserPanelRefused("browser_control_ended", this.endedReasons.get(panelId));
  }

  private endedControl(control: Control): BrowserPanelRefused {
    return new BrowserPanelRefused("browser_control_ended", control.endedReason ?? undefined);
  }

  /** Which of the two it is. A page beside its agent alone goes with the pane, so that comes first. */
  private endReason(control: Control): string {
    return this.paneLeft(control) ? BROWSER_CONTROL_END_REASONS.paneClosed : BROWSER_CONTROL_END_REASONS.pageClosed;
  }

  /** The control's pane as this PC's roster has it by now: as it moved it may have got another ID. */
  private paneOf(control: Control): HerdrPane | undefined {
    const found = this.local()?.snapshot?.panes.find((candidate) => this.isIn(control, candidate));
    if (found) control.rosterSeen = true;
    return found;
  }

  private paneId(control: Control): string { return (this.paneOf(control) ?? control.agent).pane_id; }

  /** Whether the pane is gone from this PC's roster. A roster not read counts as still there, and so does one that may not know the pane yet. */
  private paneLeft(control: Control): boolean {
    const local = this.local();
    return local?.state === "connected" && local.snapshot !== null && this.paneOf(control) === undefined && control.rosterSeen;
  }

  /** Reads the roster anew where the kept one has not shown the pane of a control yet: one that this does not have either is gone. */
  private async asksAnew(): Promise<void> {
    const unseen = [...this.controls.values()].filter((control) => !this.paneOf(control) && !control.rosterSeen).map((control) => ({ control, agent: control.agent }));
    const roster = unseen.length > 0 ? await this.options.localSnapshot?.().catch(() => undefined) : undefined;
    if (!roster) return;
    // another agent may go on in it since, which this one does not have to know
    for (const { control, agent } of unseen) if (control.agent === agent && !roster.panes.some((pane) => sameAgent(agent, agentIn(pane)))) {
      control.rosterSeen = true;
      // one that a person has stays, and is `left` from now on
      this.changed(control.panelId);
    }
    this.observe();
  }

  /** Whether the panel or the agent's pane is gone. */
  private agentLeft(control: Control): boolean {
    return this.panelLeft(control) || this.paneLeft(control);
  }

  /** The pages that a person has though their pane is gone: beside no other one is any of them found. */
  left(): { id: string; pane: string; page: ControlledPage | null }[] {
    return [...this.controls.values()].flatMap((control) => taken(control) && this.paneLeft(control) ? [{ id: control.panelId, pane: control.agent.pane_id, page: control.page }] : []);
  }

  drivenFrom(panelId: string): string | undefined {
    const held = this.controls.get(panelId);
    return held && held.keyHash !== null && !this.agentLeft(held) ? terminalOf(held.agent) : undefined;
  }

  /** One that a person opened, or took, is theirs: it is never unused. */
  unusedFor(panelId: string): number {
    const held = this.controls.get(panelId);
    return !held ? this.sleeps.taken(panelId) ? 0 : Infinity : held.keyHash === null && held.opened === null && !this.used(held) ? held.unused * LOOK_MS : 0;
  }

  /** The control that is there, if that agent may have the page of it. */
  private free(panelId: string, { agent }: InPane): Control | undefined {
    const held = this.controls.get(panelId);
    if (held && !this.agentLeft(held) && held.keyHash !== null && !sameAgent(held.agent, agent)) throw new BrowserPanelRefused("browser_control_held");
    if (this.heldByPerson(panelId)) throw new BrowserPanelRefused("browser_control_paused");
    return held;
  }
  /** Whether it is a person's until they say so, and they have not: what an agent asks for there waits for nothing then. */
  private waitsForThem(panelId: string): boolean {
    const control = this.controls.get(panelId);
    return this.heldByPerson(panelId) && (control ? !control.inUse && !control.told : this.sleeps.page(panelId)?.taken === true);
  }
  /** As `free`, once an agent has come for it, and a person who only uses it has left it alone. */
  private async freed(panelId: string, pane: InPane, gone?: AbortSignal): Promise<Control | undefined> {
    const end = Date.now() + CONTROL_WAIT_MS, sleeps = (): boolean => !this.controls.has(panelId) && this.sleeps.taken(panelId);
    // they used it just before this server began, and nobody has looked at it since
    if (sleeps()) await this.watches.until(panelId, () => !sleeps(), CONTROL_WAIT_MS, gone);
    const held = this.controls.get(panelId), isAnothers = held !== undefined && held.keyHash !== null && !sameAgent(held.agent, pane.agent);
    if (held && !isAnothers) {
      this.comes(held);
      await this.leaves(held, end - Date.now(), gone);
    }
    return this.free(panelId, pane);
  }

  /**
   * Starts the agent's control of the panel, for the agent in `paneId`, any pane of this PC; `fresh` gives the page an
   * empty profile of its own instead of the agent profile, and `own` has it in the person's own browser, or in that one of them. Another agent's live
   * control is not taken over; the same agent starting again gets a new key and the old one ends, unless a person holds the
   * page, for which it waits where they only use that. The page is another one then, at the panel's address, but where the agent goes on in it (goesOn). In one of the
   * person's own Chrome it does that only as they have let it in, too. `tab`: one that they have open there themselves (`tabs`), of which the page is a
   * copy, wherever that is. `gone`: whoever asks waits no longer, as they were asked.
   */
  async start(panelId: string, paneId: string, { fresh = false, own = false, tab }: { fresh?: boolean; own?: boolean | OwnBrowserId; tab?: string | undefined } = {}, gone?: AbortSignal): Promise<ControlStarted> {
    if (this.options.panels.get(panelId).machine_id !== LOCAL_MACHINE) throw new BrowserPanelRefused("browser_control_unavailable");
    // one that waits for the person's word is refused at once, and not kept for when they give that
    if (this.waitsForThem(panelId)) throw new BrowserPanelRefused("browser_control_paused");
    // of several that ask for one of the server before this one at a time each goes on in it, and the last has it
    const slept = this.sleeps.page(panelId), opener = await this.options.panels.agentPaneFor(panelId, paneId);
    const pane = await this.pane(opener ?? paneId, true);
    await this.freed(panelId, pane, gone);
    await this.sleeps.starts(panelId, slept, pane, ({ conversation, opened, url }) => !fresh && own === false && tab === undefined && goesOn({ conversation, opened: opened ? url : null, keyHash: null, fresh }, pane), gone);
    const before = this.free(panelId, pane);
    const asks = own !== false || (!fresh && before?.own !== undefined && goesOn(before, pane)), chromes = this.options.own;
    this.options.panels.asksOwn(panelId, pane.agent, asks);
    if (asks && !chromes) throw new BrowserPanelRefused("browser_own_unsupported");
    const chrome = asks ? await chromes!.lets(pane, this.options.panels.get(panelId).url, gone, typeof own === "string" ? own : undefined, tab === undefined ? before?.own : undefined) : undefined;
    if (this.stopped || gone?.aborted) throw new BrowserPanelRefused("browser_control_unavailable");
    // read again after the wait for the roster and for the person: the panel may be gone by now
    const panel = this.options.panels.get(panelId);
    const held = this.free(panelId, pane);
    const key = this.newKey();
    if (held !== undefined) {
      if (!this.agentLeft(held) && !fresh && tab === undefined && held.page !== null && held.own === chrome && (chrome !== undefined || sameHerdr(held.lifetime, pane.lifetime)) && goesOn(slept && held.reopened ? { ...held, keyHash: null } : held, pane)) {
        this.unkey(held, false);
        if (pane.conversation === null || pane.conversation !== held.conversation || !sameAgent(pane.agent, held.agent)) held.acts.empties();
        Object.assign(held, { ...pane, keyHash: hash(key), driven: true, startedAt: this.now(), seen: CONTROL_VIEWPORT, known: held.deeds, unused: 0 } satisfies Partial<Control>);
        this.controls.delete(panelId);
        this.controls.set(panelId, held);
        this.changed(panelId);
        return this.started(held, key);
      }
      this.end(held);
    }
    this.unchosen(pane.agent);
    const control = this.keep(panelId, pane, { fresh, own: chrome, of: tab, keyHash: hash(key), driven: true, address: panel.url }), admitted = { turn: control.turn, keyHash: control.keyHash };
    const page = await this.open(control);
    // they may have paused that browser as the page came there, and nobody has the key yet
    if (chrome !== undefined && control.turn !== admitted.turn && control.holder === "agent") {
      this.end(control);
      throw new BrowserPanelRefused("browser_own_paused");
    }
    let kept = false;
    await this.turn(control, async () => {
      const stop = new AbortController(), act = control.going = control.acts.begins("navigate");
      control.inflight = stop;
      act.knows(siteOf(panel.url));
      try {
        await (tab === undefined ? page.navigate(panel.url, stop.signal) : page.arrives(stop.signal));
        act.ends("done");
      } catch (error) {
        kept = chrome !== undefined && isKept(error);
        control.file = error instanceof IsFile;
        // the page says why itself (a dev server not up yet): the control stands
        act.ends("failed", "unloaded");
      }
      this.did(control, act, "navigate", { target: tab === undefined ? panel.url : page.url() });
      control.inflight = null;
    });
    // its pane, its panel or its browser went while the page loaded: no key for a control that is gone
    if (control.ended) throw this.endedControl(control);
    if (kept) {
      this.end(control);
      throw new BrowserPanelRefused("browser_own_address");
    }
    this.changed(panelId);
    return this.started(control, key);
  }

  /** Which tabs the person has open in their own browser themselves, once they have let that agent in there. */
  async tabs(paneId: string, own: true | OwnBrowserId = true, gone?: AbortSignal): Promise<OpenTab[]> {
    const pane = await this.pane(paneId, true), { own: chromes } = this.options;
    if (!chromes) throw new BrowserPanelRefused("browser_own_unsupported");
    const id = await chromes.lets(pane, null, gone, own === true ? undefined : own), open = await chromes.tabs(id);
    // their yes may be over by now, or another conversation be there
    if (!await chromes.stays(id, terminalOf(pane.agent), () => this.pane(paneId, true), gone)) throw new BrowserPanelRefused("browser_own_asked");
    return open;
  }

  /** A control kept before anything is waited for: whoever asks for the panel meanwhile finds it there. */
  private keep(panelId: string, pane: InPane, given: Partial<Control>): Control {
    const control: Control = {
      panelId, ...pane, fresh: false, own: undefined, keyHash: null, opened: null, driven: false, address: null, listed: true, startedAt: this.now(), nth: ++this.kept, chosen: 0, page: null, window: null, seen: CONTROL_VIEWPORT, holder: "agent", personUntil: 0, inUse: false, askedBefore: [], told: false, deeds: 0, known: 0, usedAt: 0, leftAt: 0, pressedUntil: 0, returns: 0, waiting: 0, heldAt: this.watches.next,
      lastAction: null, unused: 0, called: false, lane: Promise.resolve(), sent: Promise.resolve(), turn: 0, inflight: null, acts: new PageActs(this.now, () => this.changed(panelId), () => ++this.acted), going: null, lastAct: null, ended: false, endedReason: null, release: undefined, cdp: new Map(), ...given,
    };
    this.sleeps.over(panelId);
    this.endedReasons.delete(panelId);
    this.endedThere.delete(terminalOf(pane.agent));
    this.controls.set(panelId, control);
    this.looks ??= setInterval(() => this.look(), LOOK_MS).unref();
    this.changed(panelId);
    return control;
  }

  /** Whether the page is in use by now: a person has it, or opened it and no agent has done anything there; a window shows it, a file is on its way, or its agent's turn goes on, which a page of a person waits for too. A roster that is not read says nothing of the agent. */
  private used(control: Control): boolean {
    const pane = this.local()?.state === "connected" ? this.paneOf(control) : undefined;
    return !pane || (control.keyHash === null && control.opened !== null && control.acts.all.length === 0) || ((control.keyHash !== null || control.opened !== null) && hasOngoingWork(paneStatus(pane))) || control.window !== null || this.heldByPerson(control.panelId) || control.page?.isSaving() === true
      // its agent goes on in it once they turn that browser on again
      || (control.keyHash !== null && this.ownOf(control)?.paused === true);
  }

  private look(): void {
    void this.asksAnew();
    for (const control of [...this.controls.values()]) {
      control.unused = this.used(control) ? 0 : control.unused + 1;
      if (control.unused >= (control.own !== undefined && control.keyHash === null ? MOST_LEFT : MOST_UNUSED)) this.end(control, BROWSER_CONTROL_END_REASONS[control.own === undefined ? "unused" : "ownClosed"]);
    }
  }

  /** Opens the page of a control in its browser; a control that gets none ends. */
  private async open(control: Control): Promise<ControlledPage> {
    const { panelId, fresh, own } = control;
    let page: ControlledPage;
    try {
      page = await (own === undefined ? this.options.openPage : this.options.own!.openPage(own, control.keyHash === null ? undefined : terminalOf(control.agent)))({
        onFrame: (frame, at, drawnOf) => {
          if (this.controls.get(panelId) !== control) return;
          const front = frame ? control.page?.front() : undefined;
          Object.assign(this.watches.of(panelId), { frame, drawnAt: at ?? front?.url(), drawnIn: front?.targetId, drawnOf });
          // no more than its picture is another one: nothing of that is written down
          this.watches.changed(panelId);
        },
        onChange: () => { if (this.controls.get(panelId) === control) this.changed(panelId); },
        onWindow: (window) => { for (const tool of control.cdp.values()) tool.came(window); },
        // the page or its browser crashed or was killed: there is no page left to drive
        onExit: (barred) => { if (own === undefined) this.sleeps.loses(control, () => { this.end(control, BROWSER_CONTROL_END_REASONS.browserClosed); }); else this.end(control, ...this.options.own!.whyEnded(own, barred)); },
      }, { fresh, of: control.of });
    } catch (error) {
      if (this.controls.get(panelId) === control) this.end(control);
      if (error instanceof BrowserPanelRefused) throw error;
      console.warn(`Could not open a page for a pane: ${error instanceof Error ? error.message : String(error)}`);
      throw error instanceof NotStarted ? new BrowserPanelRefused("browser_control_unavailable", browserNotStarted(error.browser), { cause: error }) : new BrowserPanelRefused("browser_control_unavailable");
    }
    if (control.ended) {
      page.close();
      throw this.endedControl(control);
    }
    control.page = page;
    void page.view(control.window);
    this.changed(panelId);
    return page;
  }

  private async started(control: Control, key: string): Promise<ControlStarted> {
    const lets = await this.isLet(control);
    if (control.ended) throw this.endedControl(control);
    if (!isKeyOf(control, key)) throw this.ended(control.panelId);
    if (this.ownOf(control)?.paused) throw new BrowserPanelRefused("browser_own_paused");
    const cdp = control.own === undefined && this.cdp?.url(control.panelId) || null;
    return { control: this.shown(control, true, !lets), key, ...(cdp === null ? {} : { cdp: { url: cdp, header: KEY_HEADER } }), last_press: this.options.lastPress?.() ?? "agent" };
  }

  /**
   * A person opens a page beside a pane of this PC. Where they have one there already it goes to that address; one that an
   * agent has stays where it is until they take it, and one that nobody has stays as it was left, behind theirs. `chrome`: in
   * that one of their own, or with null in Ovis's browser. A page of theirs that is in another one closes for it. `anew`: beside
   * all that are there, whoever has them.
   */
  async openBeside(paneId: string, given: string, chrome?: string | null, anew = false): Promise<void> {
    const url = controlUrl(given), own = chrome ?? undefined;
    if (url === null) throw new BrowserPanelRefused("browser_not_web");
    /** has the one that is there go, if there is one */
    const goes = (): Promise<void> | undefined => {
      const there = anew ? undefined : this.at(paneId);
      if (!there || !(taken(there) || there.keyHash)) return undefined;
      if (!taken(there)) return Promise.resolve();
      if (chrome !== undefined && there.own !== own && !there.keyHash) {
        // nothing would come in its place
        if (this.paneLeft(there)) throw new BrowserPanelRefused("pane_not_found");
        this.close(there.panelId);
        return undefined;
      }
      // one that is still being opened goes there as soon as it is
      there.opened &&= url;
      if (!there.page) {
        there.address = url;
        this.sleeps.writes();
      }
      return there.page?.front().go({ url }) ?? Promise.resolve();
    };
    const first = goes();
    if (first) return first;
    const pane = await this.pane(paneId);
    if (this.stopped) throw new BrowserPanelRefused("browser_control_unavailable");
    const meanwhile = goes();
    if (meanwhile) return meanwhile;
    const control = this.keep(this.options.panels.reserve(), pane, { own, opened: url, listed: false, holder: "person", personUntil: Infinity, chosen: ++this.choices });
    await (await this.open(control)).go({ url: control.opened ?? url });
  }

  /**
   * The page beside the pane: the one that a person chose last of several, else the one a person has there, though that pane may be gone, else the newest its agent drives, else the
   * newest left there without one. Of several they have it is the one they had first: none that is handed over comes under their hands.
   * One that a person has is found by its own ID too.
   */
  private at(paneId: string): Control | undefined {
    const pane = this.paneNamed(paneId), there = this.allAt(paneId), [chosen] = there.filter((control) => control.chosen > 0).sort((a, b) => b.chosen - a.chosen);
    return chosen ?? there.filter(taken).sort((a, b) => a.heldAt - b.heldAt)[0] ?? there.find(({ keyHash, kind }) => keyHash !== null && kind === (pane?.agent ?? undefined)) ?? there.find(({ keyHash }) => keyHash === null);
  }

  /** All pages beside the pane, the one that began last first. One that is named by its own ID stands alone. */
  private allAt(paneId: string): Control[] {
    const itself = this.controls.get(paneId), pane = this.paneNamed(paneId);
    if (itself && taken(itself)) return [itself];
    return this.newest().filter((control) => pane === undefined ? taken(control) && control.agent.pane_id === paneId : this.isIn(control, pane));
  }

  /** Of one in the person's own Chrome that says itself what becomes of it with another herdr (`endsOwn`). */
  private isIn({ agent, lifetime, own }: Control, pane: HerdrPane): boolean {
    return sameAgent(agent, agentIn(pane)) && (own !== undefined || sameHerdr(lifetime, this.local()?.snapshot?.herdr_lifetime));
  }

  /** What that agent does next is to be seen: of its pages none that a person only looked at stays before it. One that they have does. */
  private unchosen(agent: Control["agent"]): void {
    for (const control of this.controls.values()) if (!taken(control) && sameAgent(control.agent, agent)) control.chosen = 0;
    this.sleeps.unchosen(agent);
  }

  /** Whether no agent is at work there: a person who closes it, or whose mouse goes over it, disturbs nobody. */
  private rests(control: Control): boolean {
    const pane = this.paneOf(control), status = pane && paneStatus(pane);
    return control.keyHash === null || isAgentAtRest(status) || status === "failed";
  }

  /** The pages beside the pane as they stand side by side. `free`: no agent is at work in it, so that a person may close it or turn to another window of it. */
  allBeside(paneId: string): { id: string; page: ControlledPage | null; front: boolean; free: boolean; asks: boolean }[] {
    const front = this.at(paneId);
    return this.allAt(paneId).sort((a, b) => a.nth - b.nth).map((control) => ({
      id: control.panelId, page: control.page, front: control === front, free: taken(control) || this.rests(control), asks: asked(control) !== undefined,
    }));
  }

  /** A person turns to that one of the pages beside the pane. */
  choose(paneId: string, panelId: string): void {
    const control = this.allAt(paneId).find((one) => one.panelId === panelId);
    if (!control) return;
    control.chosen = ++this.choices;
    control.unused = 0;
    this.changed(panelId);
  }

  beside(paneId: string): PageBeside | undefined {
    const control = this.at(paneId), pane = this.paneNamed(paneId), { frame = null, drawnAt, drawnIn, drawnOf } = control && this.watches.known(control.panelId) || {};
    return control && {
      // its first one may come before the page is known here
      id: control.panelId, page: control.page, frame, drawnAt, drawnIn: drawnIn ?? (frame ? control.page?.targetId : undefined), drawnOf, past: isPast(drawnOf, control.page?.front()),
      held: this.heldByPerson(control.panelId), taken: taken(control), free: taken(control) || this.rests(control), waits: control.waiting > 0, driven: control.keyHash !== null, other: control.keyHash === null && !(pane && goesOn(control, inPane(pane))), reason: asked(control)?.reason, acts: control.acts.all, own: this.ownOf(control),
    };
  }

  private ownOf({ own }: Control): ReturnType<OwnChromes["of"]> { return own === undefined ? undefined : this.options.own?.of(own); }

  /** The pages in one of the person's own Chromes are over: of the agent in that terminal, or of anybody. Where that agent is to go, one that the person has or has opened stays theirs. */
  endsOwn(chrome: string, why: string, terminal?: string): void {
    for (const control of [...this.controls.values()]) {
      if (control.own !== chrome || (terminal !== undefined && control.agent.terminal_id !== terminal)) continue;
      if (terminal === undefined || !(taken(control) || (control.keyHash === null && control.opened !== null))) {
        this.end(control, why);
        if (control.listed && taken(control) && !this.panelLeft(control)) this.options.panels.close(control.panelId);
      } else if (control.keyHash !== null) {
        keepsFew(this.endedReasons, control.panelId, why);
        control.opened ??= control.page?.url() ?? null;
        this.unkey(control);
        this.changed(control.panelId);
        if (asked(control)) this.asks(control, false);
      }
    }
  }

  /** The person has paused that one of their Chromes: what an agent has under way there stops, and its page stays as it is. */
  haltsOwn(chrome: string): void {
    for (const control of this.controls.values()) {
      if (control.own !== chrome || control.keyHash === null || control.holder === "person") continue;
      control.turn += 1;
      control.going?.ends("stopped");
      control.inflight?.abort();
      this.changed(control.panelId);
    }
  }

  /** The window that shows a page gives it its size, null once none does. A page a person has keeps the last one meanwhile. */
  async resize(panelId: string, window: PageView | null): Promise<void> {
    const control = this.controls.get(panelId);
    if (control === undefined) return;
    Object.assign(control, { window, unused: 0 } satisfies Partial<Control>);
    if (window !== null || !taken(control)) await control.page?.view(window);
  }

  /** The page of a panel that a person took, for what they do in it; in any other they do nothing. */
  takenBy(panelId: string): ControlledPage | null {
    const control = this.controls.get(panelId);
    return control !== undefined && taken(control) ? control.page : null;
  }

  /** A person closes the page, its panel with it: it ends, whoever has it. */
  close(panelId: string): void {
    const control = this.controls.get(panelId);
    const slept = this.sleeps.has(panelId);
    this.sleeps.closes(panelId);
    if (control === undefined) {
      if (slept) this.changed(panelId);
      return;
    }
    this.end(control, BROWSER_CONTROL_END_REASONS.pageClosed);
    if (control.listed && !this.panelLeft(control)) this.options.panels.close(panelId);
  }

  /** The pages that the pane's agent has the keys of now, the newest first. */
  private keptBy(pane: HerdrPane): Control[] {
    return this.newest().filter((one) => one.keyHash !== null && one.kind === (pane.agent ?? undefined) && this.isIn(one, pane) && !this.panelLeft(one));
  }

  private paneNamed(paneId: string, among: { readonly size: number } = this.controls): HerdrPane | undefined {
    return among.size === 0 ? undefined : this.local()?.snapshot?.panes.find(({ pane_id }) => pane_id === paneId);
  }

  /** Why there is no page beside that pane any more, where that is to be told. */
  endedBeside(paneId: string): PageEnded | undefined {
    const pane = this.paneNamed(paneId, this.endedThere);
    return pane && this.endedThere.get(terminalOf(agentIn(pane)));
  }

  /** The page that the pane's agent drives now, by the address of its panel, since when, and the pane beside which it is shown; of several the newest. */
  drivenBy(paneId: string): { url: string; at: number; driven: string; chrome?: string | undefined; browser?: string | undefined } | undefined {
    const pane = this.paneNamed(paneId), [control] = pane ? this.keptBy(pane) : [];
    if (!pane || !control) return undefined;
    // it may have been put into a tab of its own, or beside another pane
    const { url, owners } = this.options.panels.get(control.panelId);
    return { url, at: control.startedAt, chrome: this.ownOf(control)?.name, browser: this.ownOf(control)?.browser, driven: (owners.find((owner) => owner.pane_id === paneId) ?? owners.find((owner) => owner.tab_id === pane.tab_id) ?? owners.at(-1))?.pane_id ?? paneId };
  }

  /** What the pane's agent waits for in a page that it handed over, until it has that back; of several the one it handed over first, which stands beside it too. */
  askedBy(paneId: string): Asked | undefined {
    const pane = this.paneNamed(paneId), [first] = pane ? this.keptBy(pane).filter((one) => asked(one)).sort((a, b) => a.heldAt - b.heldAt) : [];
    return first && asked(first);
  }

  /** Whether a person holds the panel's page now: an agent neither closes the panel nor starts anew under them. */
  heldByPerson(panelId: string): boolean {
    const control = this.controls.get(panelId);
    return control === undefined ? this.sleeps.taken(panelId) : this.turns.isTheirs(control);
  }

  /** The control as a window is shown it, or as its `agent` is told it: not where the page is, while a person holds it. `other`: an agent that has nothing to do with it is told who has it alone. */
  private shown(control: Control, agent = false, other = false): BrowserControl {
    this.turns.lapse(control);
    return shownOf(control, other || (agent && control.holder === "person"), other);
  }

  /** A person does something in the page that `keeps` it theirs for a while: that page, or null where it is not theirs with that. */
  uses(panelId: string, keeps: Keeps): ControlledPage | null {
    const control = this.controls.get(panelId), page = control?.page, until = control?.personUntil;
    if (!control || !page || !this.turns.uses(control, page, keeps, this.rests(control))) return null;
    // the next server is to know that it is theirs for longer, also where this one ends without a word
    if (control.personUntil !== until) this.sleeps.writes();
    return page;
  }
  /** Over once the page has all that its agent sent there last: what a person does next comes after that. */
  sentTo(panelId: string): Promise<unknown> { return this.controls.get(panelId)?.sent ?? Promise.resolve(); }
  /** So many times a person has had that page: what they did in an earlier time of theirs comes too late in this one. */
  times(panelId: string): number | undefined { return this.controls.get(panelId)?.returns; }

  /**
   * A person has said something to the agent in that pane, and with that it is its turn: what they have used there is its again at once,
   * and the page of their own that stands in front is there for agents too. One that it handed over it has only as it comes for it: it
   * alone can tell whether they have said that they are done, or have asked something about that.
   */
  spoke(paneId: string): void {
    const front = this.paneNamed(paneId)?.agent ? this.at(paneId) : undefined;
    for (const control of front ? this.allAt(paneId) : []) {
      if (control.inUse || (taken(control) && control === front && control.keyHash === null)) this.handBack(control.panelId);
      else if (asked(control)) control.told = true;
    }
  }
  /** Its agent comes for the page: one that it handed over is its again where they have said something to it since. */
  private comes(control: Control): void {
    if (this.heldByPerson(control.panelId) && control.told) this.handBack(control.panelId);
  }
  /** Whether an agent that comes for the page gets nothing of it now. */
  refuses(panelId: string): boolean {
    const control = this.controls.get(panelId);
    if (control) this.comes(control);
    return this.heldByPerson(panelId);
  }
  /** Over once they have left the page alone that they only use, or after `ms`. Whoever shows it is told that its agent waits for that. */
  private async leaves(control: Control, ms: number, gone?: AbortSignal): Promise<void> {
    const { panelId } = control, uses = (): boolean => this.heldByPerson(panelId) && control.inUse && !control.ended;
    if (!uses()) return;
    control.waiting += 1;
    this.changed(panelId);
    await this.watches.until(panelId, () => !uses(), ms, gone);
    control.waiting -= 1;
    if (!control.ended) this.changed(panelId);
  }

  private returned(control: Control): void {
    if (asked(control)) {
      control.lastAction = { by: "person", kind: "hand-back", at: this.now() };
      this.asks(control, false);
    }
    // a page they had while its pane or its panel went has nobody to go back to
    if (this.agentLeft(control)) {
      this.sleeps.over(control.panelId);
      return this.end(control, this.endReason(control));
    }
    void control.page?.view(control.window);
    if (!control.listed) void this.list(control);
    this.changed(control.panelId);
  }

  /** A page that a person opened becomes a panel of its pane's tab as they give it back: agents find it by that. */
  private async list(control: Control): Promise<void> {
    const { panelId: id } = control, url = controlUrl(control.page?.tabs()[0]?.url()) ?? control.opened;
    if (url === null) return;
    try {
      await this.options.panels.open({ machineId: LOCAL_MACHINE, paneId: this.paneId(control), url, id });
      control.listed = true;
      // closed before it had its panel
      if (control.ended) this.options.panels.close(id);
    } catch {
      this.end(control);
    }
    this.changed(id);
  }

  /** The control `key` drives; refused when no control is left, or the key is another's. */
  private keyed(panelId: string, key: string): Control {
    const control = this.controls.get(panelId);
    if (control === undefined || control.keyHash === null) throw this.ended(panelId);
    if (!isKeyOf(control, key)) throw new BrowserPanelRefused("browser_control_not_yours");
    return control;
  }

  /**
   * Throws unless the agent may use the page and hear of it now, for an action that was `admitted` earlier. Synchronous: what
   * follows it in the same turn sends at once. An action the person interrupted stays stopped, even once their hold has
   * lapsed, and so does one whose key is the control's no more.
   */
  private agentTurn(control: Control, admitted: Admitted = control): ControlledPage {
    this.turns.lapse(control);
    if (control.ended || control.page === null || control.keyHash !== admitted.keyHash) throw this.endedControl(control);
    if (control.holder === "person") throw new BrowserPanelRefused("browser_control_paused");
    if (this.ownOf(control)?.paused) throw new BrowserPanelRefused("browser_own_paused");
    if (control.turn !== admitted.turn) throw new BrowserPanelRefused("browser_control_paused");
    if (this.ownOf(control)?.away) throw new BrowserPanelRefused("browser_own_away");
    return control.page;
  }

  private turn<T>(control: Control, run: () => Promise<T>): Promise<T> {
    const result = control.lane.then(run);
    control.lane = result.catch(() => undefined);
    return result;
  }

  /**
   * The one gate to a page in the person's own Chrome, for all that an agent does or hears there by its key: whether it is the one still
   * that they have let in. Another conversation may have begun in its pane since, and the page closes then. `asks`: where nobody can tell
   * they are asked anew. `gone`: whoever calls waits no longer.
   */
  private async isLet(control: Control, gone?: AbortSignal, asks = false): Promise<boolean> {
    const { own, agent, panelId, page } = control, { promise: ends, resolve } = Promise.withResolvers<boolean>();
    if (own === undefined) return true;
    gone?.addEventListener("abort", () => { resolve(false); }, { once: true });
    // where it is by now, as far as all their devices are told: the rest may hold a key
    const about = asks ? new URL("/", controlUrl(page?.url()) ?? this.options.panels.get(panelId).url).href : undefined;
    return Promise.race([this.options.own!.stays(own, terminalOf(agent), () => this.pane(this.paneId(control), true), gone, about), ends]);
  }

  /** Before the agent does something with such a page. */
  private async stays(control: Control, admitted: Admitted, gone?: AbortSignal): Promise<void> {
    if (control.own === undefined) return;
    this.agentTurn(control, admitted);
    const stop = control.inflight = new AbortController(), lets = await this.isLet(control, gone ? AbortSignal.any([gone, stop.signal]) : stop.signal, true);
    this.agentTurn(control, admitted);
    if (!lets) throw new BrowserPanelRefused("browser_own_asked");
  }

  /** What an agent does in its page. One that only looks there waits for a person who uses the page just then, and looks anew where they have begun to meanwhile. */
  async act(panelId: string, key: string, action: AgentAction, gone?: AbortSignal): Promise<ActionResult> {
    const control = this.keyed(panelId, key), { keyHash } = control, looks = LOOKS.has(action.kind);
    // any web page, as a panel's page is; never a file, a browser page or a script
    if (action.kind === "navigate" && controlUrl(action.url) === null) throw new BrowserPanelRefused("browser_not_web");
    this.comes(control);
    for (const until = Date.now() + CONTROL_WAIT_MS; ;) {
      if (looks && control.inUse) await this.leaves(control, until - Date.now(), gone);
      const { turn } = control;
      try { return await this.acts(control, { turn, keyHash }, action, looks, gone); } catch (error) {
        if (!looks || control.usedAt <= turn || Date.now() >= until || gone?.aborted || !(error instanceof BrowserPanelRefused && error.code === "browser_control_paused")) throw error;
      }
    }
  }
  private async acts(control: Control, admitted: Admitted, action: AgentAction, looks: boolean, gone?: AbortSignal): Promise<ActionResult> {
    this.agentTurn(control, admitted);
    control.unused = 0;
    // it would go on from what was there before they did something: it hears of that once, and nothing is done
    if (control.known !== control.deeds && !looks) {
      control.known = control.deeds;
      throw new BrowserPanelRefused("browser_page_used");
    }
    const result = await this.turn(control, async () => {
      await this.stays(control, admitted, gone);
      const stop = new AbortController(), over = gone ? AbortSignal.any([gone, stop.signal]) : stop.signal, letter = action.kind === "press" && !isNamed(action.key), act = control.going = control.acts.begins(letter ? "type" : action.kind === "wait" || action.kind === "collect" ? "read" : action.kind, letter);
      control.inflight = stop;
      try {
        const does = agentDoes(action, {
          turn: () => this.agentTurn(control, admitted), isIts: () => control.turn === admitted.turn && control.keyHash === admitted.keyHash, signal: stop.signal, act, own: control.own !== undefined,
          hands: async (path) => {
            if (!this.options.hands) throw new ActionFailed(FILE_NOT_GIVEN.never);
            return this.options.hands(path);
          },
          comesMs: this.options.comesMs, saw: () => control.seen, seen: (saw) => { control.seen = saw; }, sends: (sent) => { control.sent = sent; }, did: (...what) => { this.did(control, act, ...what); },
        });
        await does.catch(() => undefined);
        // it was done before they began to use the page. To hear of no more than that they did would have its agent do it twice
        if (!looks && control.usedAt > admitted.turn && control.lastAct === act) return { kind: "done" as const, url: "", title: "" };
        // done or failed, what came of it would tell what is on a page the person took meanwhile, or whose agent is another one by now
        this.agentTurn(control, admitted);
        const lets = await this.isLet(control, over, action.kind === "read" || action.kind === "screenshot");
        this.agentTurn(control, admitted);
        const result = await does;
        if (looks) control.known = control.deeds;
        act.ends("done");
        // it is done, though nobody can tell: to be asked for it once more would do it twice
        return lets ? result : { kind: "done" as const, url: "", title: "" };
      } catch (error) {
        act.ends("failed", error instanceof ActionFailed ? error.why : error instanceof DialogOpen ? "dialog" : undefined);
        if (error instanceof BrowserPanelRefused || error instanceof ActionFailed) throw error;
        if (control.ended) throw this.endedControl(control);
        if (error instanceof DialogOpen) throw new BrowserPanelRefused("browser_dialog_open");
        throw new ActionFailed("The page did not do it.");
      } finally {
        if (control.inflight === stop) control.inflight = null;
      }
    });
    this.changed(control.panelId);
    return result;
  }

  private did(control: Control, act: Pick<GoingAct, "secret" | "at">, kind: ControlAction["kind"], extra: Omit<ControlAction, "by" | "kind" | "at"> = {}): void {
    // one the person interrupted is not shown as done: their take-over is what was last done
    if (control.inflight?.signal.aborted) return;
    control.lastAction = { by: "agent", kind, ...extra, at: this.now() };
    control.lastAct = act;
  }

  /**
   * The agent hands the page to the person, and says why, once what it did there before is done: it is theirs as if they had taken it.
   * So is one that they use just then. One they have for good already is refused as anything else of the agent's is: asking twice
   * changes nothing.
   */
  async handOver(panelId: string, key: string, reason: string, gone?: AbortSignal): Promise<BrowserControl> {
    const control = this.keyed(panelId, key), { keyHash } = control, uses = (): boolean => control.inUse && control.keyHash === keyHash && !control.ended;
    this.comes(control);
    const admitted = { turn: control.turn, keyHash };
    if (!uses()) this.agentTurn(control, admitted);
    return this.turn(control, async () => {
      if (!uses()) await this.stays(control, admitted, gone);
      else if (!await this.isLet(control, gone)) throw new BrowserPanelRefused("browser_own_asked");
      if (!uses()) this.agentTurn(control, admitted);
      control.inUse = false;
      this.unchosen(control.agent);
      this.turns.holds(control, Infinity, { by: "agent", kind: "hand-over", reason, at: this.now() });
      this.asks(control, true);
      const { lastAction } = control;
      void signsIn(control, { now: this.now, watches: this.watches, waits: () => !this.stopped && !control.ended && control.lastAction === lastAction, over: () => { this.handBack(panelId); } });
      return this.shown(control, true);
    });
  }

  /**
   * The person takes the page: it is theirs from this call on until they give it back (`handBack`). Whoever calls it has
   * made sure that a person asks, as for `input` and `handBack`.
   */
  take(panelId: string): BrowserControl {
    const control = this.controls.get(panelId);
    if (control === undefined || control.page === null) throw this.ended(panelId);
    // nobody's until now, it is theirs to hand over, as one that they opened is
    if (control.keyHash === null) {
      control.opened ??= control.page.url();
      control.driven = false;
    }
    control.inUse = false;
    this.turns.holds(control, Infinity);
    return this.shown(control);
  }

  /**
   * The person's input in today's panel, whose page is CONTROL_VIEWPORT large to them. The page is theirs from this call
   * on, before anything is sent: an agent action still running sends nothing after this. `meant`: the target that they saw.
   */
  async input(panelId: string, input: PersonInput, meant?: string): Promise<BrowserControl> {
    const control = this.controls.get(panelId);
    if (control === undefined || control.page === null) throw this.ended(panelId);
    this.turns.holds(control, this.now() + PERSON_HOLD_MS);
    // a click sent before Chrome has handed over a wheel overtakes it
    await control.sent;
    // given back while it waited for that, or left alone for longer than their hold, the page is the agent's again
    if (!control.ended && !this.heldByPerson(panelId)) throw new ActionFailed("The page was given back before it took the input.");
    const page = control.page.front(), { width, height } = page.size();
    if (meant !== undefined && meant !== page.targetId) throw new ActionFailed("A window has opened or closed since.");
    try {
      switch (input.kind) {
        case "click": await page.input(clicked(input.x * width / CONTROL_VIEWPORT.width, input.y * height / CONTROL_VIEWPORT.height), TAKES_MS); break;
        case "scroll": await page.input([scrolled(page, input.dx, input.dy)], TAKES_MS); break;
        case "press": await page.input(pressed(input.key), TAKES_MS); break;
        case "text": await page.input([typed(input.text)], TAKES_MS); break;
        case "close-window": windowOf(control.page)?.close(); break;
        case "answer-dialog": await control.page.answer(input.dialog, input.accept, input.text); break;
      }
    } catch {
      throw control.ended ? this.endedControl(control) : new ActionFailed("The page did not take the input.");
    }
    return this.shown(control);
  }

  handBack(panelId: string): BrowserControl {
    const control = this.controls.get(panelId);
    if (control === undefined) throw this.ended(panelId);
    if (control.holder === "person") {
      if (!asked(control)) control.lastAction = { by: "person", kind: "hand-back", at: this.now() };
      this.turns.gives(control);
    }
    return this.shown(control);
  }

  /** Told also where it calls nobody yet: the roster is read anew by it, and calls them then (`observe`). */
  private asks(control: Control, waiting: boolean): void {
    const id = this.paneId(control);
    control.called = waiting && this.askedBy(id) !== undefined;
    if (!this.stopped) this.options.asks?.(id, waiting);
  }

  endByAgent(panelId: string, key: string): void {
    const control = this.keyed(panelId, key);
    // it takes nothing from one who only uses the page
    if (this.refuses(panelId) && !control.inUse) throw new BrowserPanelRefused("browser_control_paused");
    // the page stays open for the person (and for the next control of this panel): the agent alone is done with it
    this.unkey(control);
    this.changed(panelId);
    aside(() => this.isLet(control));
  }

  /** The control's key drives nothing any more: neither what it has under way there nor its tools. */
  private unkey(control: Control, idle = true): void {
    control.keyHash = null;
    control.going?.ends("stopped");
    control.inflight?.abort();
    for (const socket of [...control.cdp.keys()]) socket.close("browser_control_ended");
    // no control has a key left to open a CDP connection: stop listening until the next start
    if (idle && ![...this.controls.values()].some((one) => one.keyHash !== null)) this.cdp?.idle();
  }

  /**
   * An agent's own DevTools Protocol connection to the page of the control `key` drives (agent-cdp.ts), refused as an
   * action is: for a key that is not the control's, a control that has ended or a page a person holds. What it did
   * shows in the panel as an action does.
   */
  connectCdp(panelId: string, key: string, socket: CdpSocket): CdpConnection {
    const control = this.keyed(panelId, key);
    this.comes(control);
    const page = this.agentTurn(control);
    if (control.own !== undefined) throw new BrowserPanelRefused("browser_control_unavailable", "A page in the person's own Chrome has no DevTools Protocol for its agent.");
    // it would have no answer to its first question
    if (page.dialog()) throw new BrowserPanelRefused("browser_dialog_open");
    const session = new AgentCdp(page, {
      did: (kind, extra = {}, facts = {}) => {
        // a reload names no address: the page's own is the one it opened
        this.did(control, control.acts.did(kind, facts), kind, kind === "navigate" && extra.target === undefined ? { ...extra, target: page.front().url() } : extra);
        this.changed(panelId);
      },
    }, socket);
    control.cdp.set(socket, session);
    this.options.toolConnected?.();
    return {
      handle: (text) => {
        control.unused = 0;
        session.handle(text);
      },
      closed: () => {
        control.cdp.delete(socket);
        session.close();
      },
    };
  }

  private end(control: Control, reason?: string, there?: PageEnded): void {
    if (control.ended) return;
    control.ended = true;
    control.endedReason = reason ?? null;
    if (reason) keepsFew(this.endedReasons, control.panelId, reason);
    if (there) keepsFew(this.endedThere, terminalOf(control.agent), there); else this.endedThere.delete(terminalOf(control.agent));
    clearTimeout(control.release);
    if (this.controls.get(control.panelId) === control) this.controls.delete(control.panelId);
    this.options.panels.release(control.panelId);
    this.unkey(control);
    if (this.controls.size === 0) {
      // no control is left to name its address: the next start listens again
      this.cdp?.idle();
      clearInterval(this.looks);
      this.looks = undefined;
    }
    control.page?.close();
    Object.assign(this.watches.of(control.panelId), { frame: null, drawnAt: undefined, drawnIn: undefined, drawnOf: undefined });
    this.changed(control.panelId);
    if (asked(control)) this.asks(control, false);
  }

  /**
   * The control of the panel as it is now; with `after`, once it differs from the one numbered `after`, or after
   * CONTROL_WAIT_MS. A panel that is closed is refused, so a window stops asking. An `agent` that asks is told who holds
   * the page, and nothing of the page while a person does: not that it changes either, which would tell when they write. Of one
   * in the person's own Chrome it hears more only by its `key`, as the one that is let in there still, and a picture by `act` alone.
   */
  async state(panelId: string, after?: number, signal?: AbortSignal, agent = false, key = ""): Promise<ControlState> {
    this.options.panels.get(panelId);
    const asked = this.controls.get(panelId);
    // a window of the other screens asks again and again
    if (!agent) asked?.page?.looked(true, CONTROL_WAIT_MS + LOOKS_ON_MS);
    let watched = this.watches.of(panelId);
    // whoever waits for the page uses it, too
    if (asked) asked.unused = 0;
    /** the control of a page in the person's own Chrome, for its agent */
    const its = (): Control | undefined => { const control = this.controls.get(panelId); return agent && control?.own !== undefined && isKeyOf(control, key) ? control : undefined; };
    /** the last change that whoever asks may hear of */
    const seq = (): number => (agent && this.heldByPerson(panelId) ? this.controls.get(panelId)?.heldAt : undefined) ?? watched.seq;
    if (after !== undefined && seq() <= after && signal?.aborted !== true) {
      const before = its();
      // another one may be there already: the page closes then, which is a change
      if (before) aside(() => this.isLet(before, signal));
      await this.watches.until(panelId, () => seq() > after, CONTROL_WAIT_MS, signal);
    }
    const now = its(), lets = now !== undefined && await this.isLet(now, signal), control = this.controls.get(panelId);
    watched = this.watches.of(panelId);
    if (control === undefined) this.watches.drops(panelId);
    // shown first: a hold it finds lapsed is a change of its own, counted in the seq answered
    const theirs = agent && control?.own !== undefined, shown = control === undefined ? agent ? this.sleeps.shown(panelId) : null : this.shown(control, agent, theirs && !(lets && its() === now && !this.ownOf(control)?.paused));
    const { frame, drawnIn = control?.page?.targetId ?? "", drawnOf } = watched;
    // what a window has come in front of since is not shown under the address of that. Nor is a page that has gone on: not to whoever comes only now, nor to an agent, as a person may have had it then
    const hides = shown === null || theirs || (agent && shown.holder === "person") || drawnIn !== shown.target_id || ((agent || after === undefined) && isPast(drawnOf, control?.page?.front()));
    return { seq: seq(), control: shown, frame: hides ? null : frame };
  }

  /** Ends each control whose panel or agent pane is gone, but for a page a person has. For one that was handed over before the roster showed its agent they are called now. */
  observe(): void {
    for (const control of [...this.controls.values()]) {
      if (!taken(control) && this.agentLeft(control)) this.end(control, this.endReason(control));
      else if (asked(control) && !control.called && this.askedBy(this.paneId(control))) this.asks(control, true);
    }
    this.sleeps.observe();
  }

  stop(): void {
    this.sleeps.stop();
    this.stopped = true;
    this.unsubscribe();
    for (const control of [...this.controls.values()]) this.end(control);
    this.cdp?.stop();
    this.watches.stop();
  }
}
