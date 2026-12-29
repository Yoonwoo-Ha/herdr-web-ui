/**
 * Agents' control of browser panels (packages/protocol/browser-control.ts). An agent in a pane of this PC starts a
 * control of a panel of this PC: the server opens the panel's page in the agent's browser (headless-page.ts) and
 * answers with a key, of which it keeps only the sha256. Every action names that key.
 *
 * The person comes first. Their input in the panel makes the page theirs at once, before it is sent to the page; an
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
 * A field that asks for a file (page-files.ts) holds nobody up. A person who has the page gives it one; an agent gives none, and is
 * told of it, to hand the page over or go on: then the field gets none.
 *
 * While a person holds the page its agent is told nothing of it either: a read, a screenshot and what came of an action
 * under way are refused as a click is. A page they took (`take`), or that its agent handed over with a reason (`handOver`),
 * is theirs until they give it back (`handBack`); one they only used goes back by itself, PERSON_HOLD_MS after their last
 * input.
 *
 * A person may also open a page beside a pane (`openBeside`). It is theirs from the beginning, and no list names it before
 * they give it back: then it is a panel of that pane's tab, and an agent that starts a control of it goes on in the page as
 * they left it.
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
 * A page closes with its agent's pane, with the panel and with this server. One that a person holds outlives the first two,
 * until they give it back or close it. One that nobody uses for hours is closed too (`used`). Its panel stays, at whose
 * address its agent starts anew, and the browser keeps the sign-ins.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { PageEnded } from "../../../../next/protocol/v1.ts";
import { findElementScript, focusedScript, readPageScript } from "../../../../packages/browser/page-scripts.ts";
import { isKept } from "../../../../packages/browser/sites.ts";
import type { OwnChromes } from "./own-chromes.ts";
import { hasOngoingWork, paneStatus } from "../../../../packages/protocol/agent-status.ts";
import {
  CONTROL_VIEWPORT, CONTROL_WAIT_MS, KEY_HEADER, MAX_READ_ELEMENTS, MAX_READ_TEXT, PERSON_HOLD_MS, controlUrl,
  type ActionResult, type AgentAction, type BrowserControl, type ControlAction, type ControlFrame,
  type ControlHolder, type ControlStarted, type ControlState, type PageRead, type PersonInput,
} from "../../../../packages/protocol/browser-control.ts";
import { BROWSER_CONTROL_END_REASONS, browserNotStarted } from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { AgentCdp, type CdpSocket } from "./agent-cdp.ts";
import { AgentCdpServer, type CdpConnection } from "./agent-cdp-server.ts";
import { BrowserPanelRefused, type BrowserPanels, type PanelPages } from "./browser-panels.ts";
import { aside, inTime } from "./chrome-cdp.ts";
import { type ControlledPage, IsFile, NotStarted, type OpenPage, type PageView, type PageWindow } from "./controlled-page.ts";
import { agentIn, type InPane, inPane, sameAgent, terminalOf } from "./in-pane.ts";
import { type ActFacts, ActionFailed, type GoingAct, PageActs, siteOf } from "./page-acts.ts";
import { type Asked, isPast, type PageBeside } from "./page-beside.ts";
import { DialogOpen } from "./page-dialogs.ts";
import { clicked, type InputCall, isNamed, pressed, scrolled, stepsOf, typed } from "./page-input.ts";

/** Characters typed at once: the person's input is honoured between two of them. */
const TYPE_CHUNK = 32;
/** How long the page has to take what an agent sent it, or today's screen. */
const TAKES_MS = 30_000;
/** How long it has to say where the keyboard is, for whoever is shown that. */
const SAYS_MS = 1_000;
/** Each page is looked at so often, and closed once so many looks in a row have found nobody who uses it: three hours, without those in which this PC slept. One in the person's own Chrome that its agent is done with has ten minutes. */
const LOOK_MS = 60_000, MOST_UNUSED = 180, MOST_LEFT = 10;

/** Why so many pages are over is remembered: one more, and the oldest is not. */
const MOST_ENDED = 50;
function keepsFew<T>(all: Map<string, T>, name: string, why: T): void {
  all.set(name, why);
  while (all.size > MOST_ENDED) all.delete(all.keys().next().value!);
}

export interface BrowserControlsOptions {
  panels: BrowserPanels;
  machines(): readonly Machine[];
  /** this PC's roster read now, for an agent that starts a control, and for a pane the kept one does not show yet */
  localSnapshot?: (() => Promise<SessionSnapshot>) | undefined;
  /** the conversation that is in a pane of that roster at this moment, null where this server cannot confirm one itself */
  conversation?: ((roster: SessionSnapshot, paneId: string) => Promise<string | null>) | undefined;
  openPage: OpenPage;
  /** the person's own Chromes */
  own?: Pick<OwnChromes, "lets" | "stays" | "openPage" | "of" | "whyEnded"> | undefined;
  now?: (() => number) | undefined;
  newKey?: (() => string) | undefined;
  /** agents' own DevTools Protocol connections to their pages, on a loopback listener that runs while a control is left */
  cdp?: boolean | undefined;
  /** a tool connected to a page */
  toolConnected?: (() => void) | undefined;
  /** who does the last press, as the person has set it by now */
  lastPress?: (() => ControlHolder) | undefined;
  /** told as an agent in the pane begins to wait for its person in a page that it handed over, and as such a wait ends (`askedBy`) */
  asks?: ((paneId: string, waiting: boolean) => void) | undefined;
}

interface Control extends InPane {
  readonly panelId: string;
  /** an empty profile of its own instead of the agent profile */
  readonly fresh: boolean;
  /** the person's own Chrome that it is in, if it is */
  readonly own: string | undefined;
  /** another one at each start of an agent; null while none drives it: a person opened it, or its agent is done with it (browser.end) */
  keyHash: Buffer | null;
  /** the address a person opened the page at, or took it at where no agent had it; null for one that is an agent's */
  opened: string | null;
  /** whether the panels name it: not a page that a person opened, before they gave it back */
  listed: boolean;
  startedAt: number;
  page: ControlledPage | null;
  /** the size of the window that shows it, for as long as one does */
  window: PageView | null;
  /** how large the page was in the agent's last screenshot, by which it clicks, and the window in front of it that this was of */
  seen: { readonly width: number; readonly height: number; readonly window?: PageWindow | undefined };
  holder: BrowserControl["holder"];
  /** when the person's hold ends by itself: Infinity for a page they took, which they give back */
  personUntil: number;
  /** the change with which it became theirs: the last one its agent hears of until it has the page back */
  heldAt: number;
  lastAction: ControlAction | null;
  /** so many looks in a row have found nobody who uses the page, nor has anybody asked for it or done something there since */
  unused: number;
  /** whether the person was called for a page that is handed over: not yet, where the kept roster does not show its agent (`askedBy`) */
  called: boolean;
  /** the page's actions in turn: each one starts once the one before it has ended */
  lane: Promise<unknown>;
  /** the last input an agent's action sent to the page, until Chrome has handed it over */
  sent: Promise<unknown>;
  /** counts the person's takes and inputs: an agent action admitted before one of them sends and tells nothing after it */
  turn: number;
  /** the agent's action running now, which the person's input stops waiting for (a slow page load) */
  inflight: AbortController | null;
  /** what its agent has done there, for whoever is shown the page, and what of that goes on */
  readonly acts: PageActs;
  going: GoingAct | null;
  /** the one that `lastAction` is of, where that is the agent's */
  lastAct: Pick<GoingAct, "secret" | "at"> | null;
  ended: boolean;
  /** why this control ended, kept on the object for calls that were waiting while a replacement started */
  endedReason: string | null;
  release: ReturnType<typeof setTimeout> | undefined;
  /** the agent's own DevTools Protocol connections to the page (agent-cdp.ts), closed with the control */
  readonly cdp: Map<CdpSocket, AgentCdp>;
}

/** What an agent's action was let in by: it sends and tells nothing more once one of the two has changed. */
type Admitted = Pick<Control, "turn" | "keyHash">;
/** How such an action asks something of the window that it was done in. */
type Asks = <T>(ask: (page: PageWindow) => Promise<T>) => Promise<T>;

interface Watched extends Pick<PageBeside, "drawnAt" | "drawnIn" | "drawnOf"> { seq: number; frame: ControlFrame | null; waiters: Set<() => void> }

const hash = (key: string): Buffer => createHash("sha256").update(key).digest();
/** The window that stands in front of the page, if one does. */
const windowOf = (page: ControlledPage | null): PageWindow | undefined => page?.front() === page ? undefined : page?.front();
/**
 * Whether the agent that is in a pane by now goes on in the page as it is. Any does in one that is a person's. In one that an
 * agent left open only that one does, and in the same conversation: another gets nothing of what it wrote there.
 */
const goesOn = ({ opened, keyHash, fresh, conversation }: Control, now: InPane): boolean =>
  opened !== null || (keyHash === null && !fresh && conversation !== null && conversation === now.conversation);
/** What was last done to the page, as anybody is told of it: of a secret field only that something was. */
const lastOf = ({ lastAction, lastAct }: Control): ControlAction | null =>
  lastAction?.by === "agent" && lastAction.kind !== "hand-over" && lastAct?.secret ? { by: "agent", kind: lastAction.kind, at: lastAct.at } : lastAction;
const isKeyOf = ({ keyHash }: Control, key: string): boolean => keyHash !== null && timingSafeEqual(hash(key), keyHash);
/** Whether a person has the page until they give it back: it ends for nothing but them, or its browser. */
const taken = ({ personUntil }: Control): boolean => personUntil === Infinity;
/** Why its agent handed the page over and when, for as long as the person has it: one they took themselves has no reason. */
const asked = ({ lastAction }: Control): Asked | undefined => lastAction?.kind === "hand-over" ? { at: lastAction.at, reason: lastAction.reason ?? "" } : undefined;

const GONE = "That dialog is not open any more. browser.state says what is.";

export class BrowserControls implements PanelPages {
  private readonly controls = new Map<string, Control>();
  private readonly endedReasons = new Map<string, string>();
  /** by the terminal of the pane that it was beside: why the last page there ended, where that was in the person's own Chrome and nobody here has ended it */
  private readonly endedThere = new Map<string, PageEnded>();
  private readonly watched = new Map<string, Watched>();
  /** one count for every panel, so a panel's `seq` never goes back once its entry was dropped and made again */
  private changes = 0;
  private readonly listeners = new Set<() => void>();
  /** the server is stopping: a start that resumes after it opens no browser */
  private stopped = false;
  private readonly now: () => number;
  /** So many things agents have done in all pages. */
  private acted = 0;
  private readonly newKey: () => string;
  private readonly cdp: AgentCdpServer | null;
  private readonly unsubscribe: () => void;
  /** runs while there is a control */
  private looks: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly options: BrowserControlsOptions) {
    this.now = options.now ?? Date.now;
    this.newKey = options.newKey ?? (() => randomBytes(32).toString("base64url"));
    this.cdp = options.cdp === true ? new AgentCdpServer((panelId, key, socket) => this.connectCdp(panelId, key, socket)) : null;
    options.panels.pages = this;
    // the panels let a panel go on their own too (a tab no roster ever showed, once their wait is over): its control
    // goes with it. Only the panel is checked here; a pane is checked against a roster as it comes (observe)
    this.unsubscribe = options.panels.subscribe(() => {
      for (const control of [...this.controls.values()]) if (!taken(control) && this.panelLeft(control)) this.end(control, this.endReason(control));
    });
  }

  /** Calls `listener` after each change of a control, a frame of its page among them, until the function it returns is called. */
  listen(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private watch(panelId: string): Watched {
    let watched = this.watched.get(panelId);
    if (watched === undefined) {
      watched = { seq: this.changes, frame: null, waiters: new Set() };
      this.watched.set(panelId, watched);
    }
    return watched;
  }

  private changed(panelId: string): void {
    const watched = this.watch(panelId);
    watched.seq = ++this.changes;
    for (const wake of [...watched.waiters]) wake();
    for (const listener of [...this.listeners]) listener();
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
    if (kept && !drives) return inPane(kept, true);
    const roster = await this.options.localSnapshot?.().catch((error: unknown) => { if (!kept) throw error; }), now = inRoster(roster), pane = now ?? kept;
    if (pane === undefined) throw new BrowserPanelRefused("pane_not_found");
    return { ...inPane(pane, kept !== undefined), conversation: roster && now ? await this.options.conversation?.(roster, paneId) ?? null : null };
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
    const found = this.local()?.snapshot?.panes.find((candidate) => sameAgent(control.agent, agentIn(candidate)));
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
    return !held ? Infinity : held.keyHash === null && held.opened === null && !this.used(held) ? held.unused * LOOK_MS : 0;
  }

  /** The control that is there, if that agent may have the page of it. */
  private free(panelId: string, { agent }: InPane): Control | undefined {
    const held = this.controls.get(panelId);
    if (held && !this.agentLeft(held) && held.keyHash !== null && !sameAgent(held.agent, agent)) throw new BrowserPanelRefused("browser_control_held");
    if (this.heldByPerson(panelId)) throw new BrowserPanelRefused("browser_control_paused");
    return held;
  }

  /**
   * Starts the agent's control of the panel, for the agent in `paneId`, any pane of this PC; `fresh` gives the page an
   * empty profile of its own instead of the agent profile, and `own` has it in the person's own Chrome. Another agent's live
   * control is not taken over; the same agent starting again gets a new key and the old one ends, unless a person holds the
   * page. The page is another one then, at the panel's address, but where the agent goes on in it (goesOn). In one of the
   * person's own Chrome it does that only as they have let it in, too. `gone`: whoever asks waits no longer, as they were asked.
   */
  async start(panelId: string, paneId: string, { fresh = false, own = false }: { fresh?: boolean; own?: boolean } = {}, gone?: AbortSignal): Promise<ControlStarted> {
    if (this.options.panels.get(panelId).machine_id !== LOCAL_MACHINE) throw new BrowserPanelRefused("browser_control_unavailable");
    const opener = await this.options.panels.agentPaneFor(panelId, paneId);
    const pane = await this.pane(opener ?? paneId, true), before = this.free(panelId, pane);
    const asks = own || (!fresh && before?.own !== undefined && goesOn(before, pane)), chromes = this.options.own;
    this.options.panels.asksOwn(panelId, pane.agent, asks);
    if (asks && !chromes) throw new BrowserPanelRefused("browser_own_unsupported");
    const chrome = asks ? await chromes!.lets(pane, this.options.panels.get(panelId).url, gone) : undefined;
    if (this.stopped || gone?.aborted) throw new BrowserPanelRefused("browser_control_unavailable");
    // read again after the wait for the roster and for the person: the panel may be gone by now
    const panel = this.options.panels.get(panelId);
    const held = this.free(panelId, pane);
    const key = this.newKey();
    if (held !== undefined) {
      if (!this.agentLeft(held) && !fresh && held.page !== null && held.own === chrome && goesOn(held, pane)) {
        this.unkey(held, false);
        if (pane.conversation === null || pane.conversation !== held.conversation || !sameAgent(pane.agent, held.agent)) held.acts.empties();
        Object.assign(held, { ...pane, keyHash: hash(key), startedAt: this.now(), seen: CONTROL_VIEWPORT, unused: 0 } satisfies Partial<Control>);
        this.controls.delete(panelId);
        this.controls.set(panelId, held);
        this.changed(panelId);
        return this.started(held, key);
      }
      this.end(held);
    }
    const control = this.keep(panelId, pane, { fresh, own: chrome, keyHash: hash(key) });
    const page = await this.open(control);
    let kept = false;
    await this.turn(control, async () => {
      const stop = new AbortController(), act = control.going = control.acts.begins("navigate");
      control.inflight = stop;
      act.knows(siteOf(panel.url));
      try {
        await page.navigate(panel.url, stop.signal);
        act.ends("done");
      } catch (error) {
        kept = chrome !== undefined && isKept(error);
        // the page says why itself (a dev server not up yet): the control stands
        act.ends("failed", "unloaded");
      }
      this.did(control, act, "navigate", { target: panel.url });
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

  /** A control kept before anything is waited for: whoever asks for the panel meanwhile finds it there. */
  private keep(panelId: string, pane: InPane, given: Partial<Control>): Control {
    const control: Control = {
      panelId, ...pane, fresh: false, own: undefined, keyHash: null, opened: null, listed: true, startedAt: this.now(), page: null, window: null, seen: CONTROL_VIEWPORT, holder: "agent", personUntil: 0, heldAt: this.changes + 1,
      lastAction: null, unused: 0, called: false, lane: Promise.resolve(), sent: Promise.resolve(), turn: 0, inflight: null, acts: new PageActs(this.now, () => this.changed(panelId), () => ++this.acted), going: null, lastAct: null, ended: false, endedReason: null, release: undefined, cdp: new Map(), ...given,
    };
    this.endedReasons.delete(panelId);
    this.endedThere.delete(terminalOf(pane.agent));
    this.controls.set(panelId, control);
    this.looks ??= setInterval(() => this.look(), LOOK_MS).unref();
    this.changed(panelId);
    return control;
  }

  /** Whether the page is in use by now: a person has it, a window shows it, a file is on its way, or its agent's turn goes on, which a page of a person waits for too. A roster that is not read says nothing of the agent. */
  private used(control: Control): boolean {
    const pane = this.local()?.state === "connected" ? this.paneOf(control) : undefined;
    return !pane || ((control.keyHash !== null || control.opened !== null) && hasOngoingWork(paneStatus(pane))) || control.window !== null || this.heldByPerson(control.panelId) || control.page?.isSaving() === true;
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
          Object.assign(this.watch(panelId), { frame, drawnAt: at ?? front?.url(), drawnIn: front?.targetId, drawnOf });
          this.changed(panelId);
        },
        onChange: () => { if (this.controls.get(panelId) === control) this.changed(panelId); },
        onWindow: (window) => { for (const tool of control.cdp.values()) tool.came(window); },
        // the page or its browser crashed or was killed: there is no page left to drive
        onExit: (barred) => { if (own === undefined) this.end(control, BROWSER_CONTROL_END_REASONS.browserClosed); else this.end(control, ...this.options.own!.whyEnded(own, barred)); },
      }, { fresh });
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
    const cdp = control.own === undefined && this.cdp?.url(control.panelId) || null;
    return { control: this.shown(control, true, !lets), key, ...(cdp === null ? {} : { cdp: { url: cdp, header: KEY_HEADER } }), last_press: this.options.lastPress?.() ?? "person" };
  }

  /**
   * A person opens a page beside a pane of this PC. Where they have one there already it goes to that address; one that an
   * agent has stays where it is until they take it, and one that nobody has stays as it was left, behind theirs. `chrome`: in
   * that one of their own, or with null in Ovis's browser. A page of theirs that is in another one closes for it.
   */
  async openBeside(paneId: string, given: string, chrome?: string | null): Promise<void> {
    const url = controlUrl(given), own = chrome ?? undefined;
    if (url === null) throw new BrowserPanelRefused("browser_not_web");
    /** has the one that is there go, if there is one */
    const goes = (): Promise<void> | undefined => {
      const there = this.at(paneId);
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
      return there.page?.front().go({ url }) ?? Promise.resolve();
    };
    const first = goes();
    if (first) return first;
    const pane = await this.pane(paneId);
    if (this.stopped) throw new BrowserPanelRefused("browser_control_unavailable");
    const meanwhile = goes();
    if (meanwhile) return meanwhile;
    const control = this.keep(this.options.panels.reserve(), pane, { own, opened: url, listed: false, holder: "person", personUntil: Infinity });
    await (await this.open(control)).go({ url: control.opened ?? url });
  }

  /**
   * The page beside the pane: the one a person has there, though that pane may be gone, else the newest its agent drives, else the
   * newest left there without one. Of several they have it is the one they had first: none that is handed over comes under their hands.
   * One that a person has is found by its own ID too.
   */
  private at(paneId: string): Control | undefined {
    if (this.controls.size === 0) return undefined;
    const itself = this.controls.get(paneId);
    if (itself && taken(itself)) return itself;
    const pane = this.local()?.snapshot?.panes.find(({ pane_id }) => pane_id === paneId);
    const there = this.newest().filter((control) => pane === undefined ? taken(control) && control.agent.pane_id === paneId : sameAgent(control.agent, agentIn(pane)));
    return there.filter(taken).sort((a, b) => a.heldAt - b.heldAt)[0] ?? there.find(({ keyHash, kind }) => keyHash !== null && kind === (pane?.agent ?? undefined)) ?? there.find(({ keyHash }) => keyHash === null);
  }

  beside(paneId: string): PageBeside | undefined {
    const control = this.at(paneId), pane = this.paneNamed(paneId), { frame = null, drawnAt, drawnIn, drawnOf } = control && this.watched.get(control.panelId) || {};
    return control && {
      // its first one may come before the page is known here
      id: control.panelId, page: control.page, frame, drawnAt, drawnIn: drawnIn ?? (frame ? control.page?.targetId : undefined), drawnOf, past: isPast(drawnOf, control.page?.front()),
      taken: taken(control), held: this.heldByPerson(control.panelId), driven: control.keyHash !== null, other: control.keyHash === null && !(pane && goesOn(control, inPane(pane))), reason: asked(control)?.reason, acts: control.acts.all, own: this.ownOf(control),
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
    if (control === undefined) return;
    this.end(control, BROWSER_CONTROL_END_REASONS.pageClosed);
    if (control.listed && !this.panelLeft(control)) this.options.panels.close(panelId);
  }

  /** The pages that the pane's agent has the keys of now, the newest first. */
  private keptBy(pane: HerdrPane): Control[] {
    return this.newest().filter((one) => one.keyHash !== null && one.kind === (pane.agent ?? undefined) && sameAgent(one.agent, agentIn(pane)) && !this.panelLeft(one));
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
  drivenBy(paneId: string): { url: string; at: number; driven: string; chrome?: string | undefined } | undefined {
    const pane = this.paneNamed(paneId), [control] = pane ? this.keptBy(pane) : [];
    if (!pane || !control) return undefined;
    // it may have been put into a tab of its own, or beside another pane
    const { url, owners } = this.options.panels.get(control.panelId);
    return { url, at: control.startedAt, chrome: this.ownOf(control)?.name, driven: (owners.find((owner) => owner.pane_id === paneId) ?? owners.find((owner) => owner.tab_id === pane.tab_id) ?? owners.at(-1))?.pane_id ?? paneId };
  }

  /** What the pane's agent waits for in a page that it handed over, until it has that back; of several the one it handed over first, which stands beside it too. */
  askedBy(paneId: string): Asked | undefined {
    const pane = this.paneNamed(paneId), [first] = pane ? this.keptBy(pane).filter((one) => asked(one)).sort((a, b) => a.heldAt - b.heldAt) : [];
    return first && asked(first);
  }

  /** Whether a person holds the panel's page now: an agent neither closes the panel nor starts anew under them. */
  heldByPerson(panelId: string): boolean {
    const control = this.controls.get(panelId);
    if (control === undefined) return false;
    this.lapse(control);
    return control.holder === "person";
  }

  /** The control as a window is shown it, or as its `agent` is told it: not where the page is, while a person holds it. `other`: an agent that has nothing to do with it is told who has it alone. */
  private shown(control: Control, agent = false, other = false): BrowserControl {
    this.lapse(control);
    const hidden = other || (agent && control.holder === "person"), front = hidden ? undefined : control.page?.front(), dialog = hidden ? undefined : control.page?.dialog(), file = hidden ? undefined : control.page?.file();
    return {
      panel_id: control.panelId, machine_id: LOCAL_MACHINE, runs_in: "pc", profile: control.own !== undefined ? "own" : control.fresh ? "fresh" : "agent", agent: control.agent,
      target_id: (front ?? control.page)?.targetId ?? "", ...(hidden ? {} : { window: windowOf(control.page) !== undefined }), ...(dialog && { dialog }), ...(file && { file }), holder: control.holder,
      ...(control.holder === "person" && control.personUntil !== Infinity ? { person_until: control.personUntil } : {}),
      url: front?.url() ?? "", title: front?.title() ?? "", last_action: other && control.holder === "agent" ? null : lastOf(control), started_at: control.startedAt,
    };
  }

  /** The page is the person's from this call on, until `until`; one they took stays theirs whatever they do in it. */
  private hold(control: Control, until: number, how: ControlAction = { by: "person", kind: "take-over", at: this.now() }): void {
    this.lapse(control);
    if (control.holder === "agent") {
      control.holder = "person";
      control.lastAction = how;
      control.heldAt = this.changes + 1;
      for (const tool of control.cdp.values()) tool.pause();
    }
    control.turn += 1;
    control.going?.ends("stopped");
    control.inflight?.abort();
    if (control.personUntil !== Infinity) control.personUntil = until;
    clearTimeout(control.release);
    if (control.personUntil !== Infinity) {
      // the panel hears when the page goes back to the agent, though nothing else changes then
      control.release = setTimeout(() => this.lapse(control), PERSON_HOLD_MS + 50);
      control.release.unref?.();
    }
    this.changed(control.panelId);
  }

  /** The hold of a page they only used lapses once the person has left it alone long enough; whoever waits on the panel hears it. */
  private lapse(control: Control): void {
    if (control.holder === "person" && this.now() >= control.personUntil) this.giveBack(control);
  }

  private giveBack(control: Control): void {
    control.holder = "agent";
    control.personUntil = 0;
    clearTimeout(control.release);
    // a tool heard nothing since the person took the page, and what it knew of it is old: it connects anew
    for (const socket of [...control.cdp.keys()]) socket.close("The page is yours again. Connect anew.");
    // a page they had while its pane or its panel went has nobody to go back to
    if (this.agentLeft(control)) return this.end(control, this.endReason(control));
    void control.page?.view(control.window);
    if (!control.listed) void this.list(control);
    this.changed(control.panelId);
  }

  /** A page that a person opened becomes a panel of its pane's tab as they give it back: agents find it by that. */
  private async list(control: Control): Promise<void> {
    const { panelId: id } = control, url = controlUrl(control.page?.url()) ?? control.opened;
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
    this.lapse(control);
    if (control.ended || control.page === null || control.keyHash !== admitted.keyHash) throw this.endedControl(control);
    if (control.holder === "person" || control.turn !== admitted.turn) throw new BrowserPanelRefused("browser_control_paused");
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

  async act(panelId: string, key: string, action: AgentAction, gone?: AbortSignal): Promise<ActionResult> {
    const control = this.keyed(panelId, key);
    // any web page, as a panel's page is; never a file, a browser page or a script
    if (action.kind === "navigate" && controlUrl(action.url) === null) throw new BrowserPanelRefused("browser_not_web");
    this.agentTurn(control);
    control.unused = 0;
    const { turn, keyHash } = control, admitted = { turn, keyHash };
    const result = await this.turn(control, async () => {
      await this.stays(control, admitted, gone);
      const stop = new AbortController(), over = gone ? AbortSignal.any([gone, stop.signal]) : stop.signal, letter = action.kind === "press" && !isNamed(action.key), act = control.going = control.acts.begins(letter ? "type" : action.kind, letter);
      control.inflight = stop;
      try {
        const does = this.perform(control, action, admitted, stop.signal, act);
        await does.catch(() => undefined);
        // done or failed, what came of it would tell what is on a page the person took meanwhile, or whose agent is another one by now
        this.agentTurn(control, admitted);
        const lets = await this.isLet(control, over, action.kind === "read" || action.kind === "screenshot");
        this.agentTurn(control, admitted);
        const result = await does;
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
    this.changed(panelId);
    return result;
  }

  private did(control: Control, act: Pick<GoingAct, "secret" | "at">, kind: ControlAction["kind"], extra: Omit<ControlAction, "by" | "kind" | "at"> = {}): void {
    // one the person interrupted is not shown as done: their take-over is what was last done
    if (control.inflight?.signal.aborted) return;
    control.lastAction = { by: "agent", kind, ...extra, at: this.now() };
    control.lastAct = act;
  }

  private async perform(control: Control, action: AgentAction, admitted: Admitted, signal: AbortSignal, act: GoingAct): Promise<ActionResult> {
    const whole = this.agentTurn(control, admitted), page = whole.front(), window = windowOf(whole), said = window && { window: true as const };
    if (whole.dialog() && action.kind !== "answer-dialog" && action.kind !== "close-window") throw new DialogOpen();
    const { promise: over, reject } = Promise.withResolvers<never>();
    over.catch(() => undefined);
    signal.addEventListener("abort", () => reject(new Error("the agent has the page no more")), { once: true });
    /** What is asked of the page goes there in the turn in which the agent is found to have it still, and is waited for no longer than it has. */
    const asks: Asks = (ask) => {
      this.agentTurn(control, admitted);
      return Promise.race([ask(page), over]);
    };
    /** sent whole */
    const send = (...calls: InputCall[]): Promise<void> => asks(() => {
      const sent = page.input(calls, TAKES_MS);
      control.sent = sent.catch(() => undefined);
      return sent;
    });
    const done = (): ActionResult => {
      const front = whole.front(), dialog = whole.dialog(), file = whole.file();
      return { kind: "done", url: front.url(), title: front.title(), ...(windowOf(whole) && { window: true as const }), ...(dialog && { dialog }), ...(file && { file }) };
    };
    /** done, once the page itself has said where it is by now: what was sent may have led elsewhere, or to another window */
    const led = async (): Promise<ActionResult> => {
      await asks(() => page.look().catch(() => undefined));
      if (whole.front() !== page) await asks(() => whole.front().look().catch(() => undefined));
      return done();
    };
    const { targetId: front } = page, knows = (facts: ActFacts): void => { act.knows({ ...facts, front, document: page.document() }); };
    /** Where the next letters go. It is asked before they are sent, and nobody waits for the answer. */
    const goesThere = (tells: (field: ActFacts) => ActFacts): void => {
      void inTime(page.evaluate(focusedScript), SAYS_MS).then((said) => said as ActFacts | null, () => ({ secret: true as const })).then((field) => {
        // by then the keyboard may be where a person writes
        if (control.turn === admitted.turn && control.keyHash === admitted.keyHash) knows(tells(field ?? {}));
      });
    };
    switch (action.kind) {
      case "read": {
        const read = await asks(() => page.evaluate(readPageScript(action.selector ?? null, MAX_READ_TEXT, MAX_READ_ELEMENTS))) as PageRead & { facts?: ActFacts } | { error: string };
        if ("error" in read) throw new ActionFailed(`No element matches ${action.selector}.`, "missing");
        this.agentTurn(control, admitted);
        const { facts, ...its } = read;
        knows(facts ?? {});
        this.did(control, act, "read");
        return { kind: "read", page: { ...its, ...said } };
      }
      case "close-window":
        if (window === undefined) throw new ActionFailed("No window stands in front of the page.");
        window.close();
        this.did(control, act, "close-window");
        return led();
      case "answer-dialog":
        if (!await asks(() => whole.answer(action.dialog, action.accept, action.text))) throw new ActionFailed(GONE);
        this.did(control, act, "answer-dialog");
        return led();
      case "screenshot": {
        knows({});
        const { data, ...size } = await asks(() => page.screenshot());
        this.agentTurn(control, admitted);
        control.seen = { ...size, window };
        this.did(control, act, "screenshot");
        return { kind: "screenshot", mime: "image/png", data, ...said };
      }
      case "navigate":
        knows(siteOf(action.url));
        await page.navigate(action.url, signal).catch((error: unknown) => {
          // the person took the page while it loaded: that is why the wait ended
          this.agentTurn(control, admitted);
          // the page asks something as it comes, or the one before as it is to go
          if (error instanceof DialogOpen) return;
          throw error instanceof IsFile ? new BrowserPanelRefused("browser_leads_to_file") : control.own !== undefined && isKept(error) ? new BrowserPanelRefused("browser_own_address") : new ActionFailed(`The page at ${action.url} did not load.`, "unloaded");
        });
        this.did(control, act, "navigate", { target: action.url });
        return done();
      case "click": {
        if ("selector" in action) {
          const name = await this.clickElement(asks, action.selector, send, knows);
          this.did(control, act, "click", { target: name });
        } else {
          const { width, height } = page.size();
          if (window !== control.seen.window) throw new ActionFailed("A window has opened or closed since. Take a screenshot, and click by that one.");
          if (width !== control.seen.width || height !== control.seen.height || action.x >= width || action.y >= height) {
            throw new ActionFailed(`The page is ${width}x${height} now. Take a screenshot, and click by that one.`);
          }
          knows({ box: { x: action.x / width, y: action.y / height, width: 0, height: 0 } });
          await send(...clicked(action.x, action.y));
          this.did(control, act, "click");
        }
        return led();
      }
      case "type": {
        let most = action.text.length, field: ActFacts | undefined;
        const goesTo = (facts: ActFacts): ActFacts => ({ ...field = facts, chars: most });
        const name = action.selector === undefined ? undefined : await this.clickElement(asks, action.selector, send, (facts) => knows(goesTo(facts)));
        if (action.selector === undefined) goesThere(goesTo);
        // a dialog that it opens is what it answers with, and what it had left to do is not done
        let chars = 0;
        for (; chars < action.text.length && !whole.dialog(); chars = Math.min(chars + TYPE_CHUNK, action.text.length)) await send(typed(action.text.slice(chars, chars + TYPE_CHUNK)));
        if (chars < most) { most = chars; if (field) knows(goesTo(field)); }
        if (action.submit === true && !whole.dialog()) await send(...pressed("Enter"));
        this.did(control, act, "type", { chars, ...(name === undefined ? {} : { target: name }) });
        return led();
      }
      case "press":
        goesThere((field) => isNamed(action.key) ? { secret: field.secret, name: action.key } : field);
        await send(...pressed(action.key));
        // a letter is what was typed
        this.did(control, act, "press", isNamed(action.key) ? { target: action.key } : {});
        return led();
      case "scroll": {
        const dx = action.dx ?? 0;
        knows({ across: dx, down: action.dy });
        const steps = stepsOf(dx, action.dy);
        for (let step = 0; step < steps && !whole.dialog(); step++) await send(scrolled(page, dx / steps, action.dy / steps));
        this.did(control, act, "scroll");
        return done();
      }
    }
  }

  /** Clicks the element `selector` names, at its centre once it is scrolled into view and nothing covers it; its name. */
  private async clickElement(asks: Asks, selector: string, send: (...calls: InputCall[]) => Promise<void>, knows: (facts: ActFacts) => void): Promise<string> {
    const found = await asks((page) => page.evaluate(findElementScript(selector))) as { x: number; y: number; name: string; facts?: ActFacts } | { error: "not_found" | "hidden" | "covered"; facts?: ActFacts };
    if (found.facts) knows(found.facts);
    if ("error" in found) throw new ActionFailed(found.error === "covered" ? `Another element covers ${selector}.` : found.error === "hidden" ? `${selector} is not shown.` : `No element matches ${selector}.`, found.error === "not_found" ? "missing" : found.error);
    await send(...clicked(found.x, found.y));
    // what is written in a field is no name of it
    return found.facts ? found.facts.name ?? "" : found.name;
  }

  /**
   * The agent hands the page to the person, and says why, once what it did there before is done: it is theirs as if they had taken it.
   * One they have already is refused as anything else of the agent's is: asking twice changes nothing.
   */
  async handOver(panelId: string, key: string, reason: string, gone?: AbortSignal): Promise<BrowserControl> {
    const control = this.keyed(panelId, key);
    this.agentTurn(control);
    const { turn, keyHash } = control, admitted = { turn, keyHash };
    return this.turn(control, async () => {
      await this.stays(control, admitted, gone);
      this.agentTurn(control, admitted);
      this.hold(control, Infinity, { by: "agent", kind: "hand-over", reason, at: this.now() });
      this.asks(control, true);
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
    if (control.keyHash === null) control.opened ??= control.page.url();
    this.hold(control, Infinity);
    return this.shown(control);
  }

  /**
   * The person's input in today's panel, whose page is CONTROL_VIEWPORT large to them. The page is theirs from this call
   * on, before anything is sent: an agent action still running sends nothing after this. `meant`: the target that they saw.
   */
  async input(panelId: string, input: PersonInput, meant?: string): Promise<BrowserControl> {
    const control = this.controls.get(panelId);
    if (control === undefined || control.page === null) throw this.ended(panelId);
    this.hold(control, this.now() + PERSON_HOLD_MS);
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
      const waited = asked(control);
      control.lastAction = { by: "person", kind: "hand-back", at: this.now() };
      this.giveBack(control);
      if (waited) this.asks(control, false);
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
    if (this.heldByPerson(panelId)) throw new BrowserPanelRefused("browser_control_paused");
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
    if (!control.listed) this.options.panels.release(control.panelId);
    this.unkey(control);
    if (this.controls.size === 0) {
      // no control is left to name its address: the next start listens again
      this.cdp?.idle();
      clearInterval(this.looks);
      this.looks = undefined;
    }
    control.page?.close();
    Object.assign(this.watch(control.panelId), { frame: null, drawnAt: undefined, drawnIn: undefined, drawnOf: undefined });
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
    let watched = this.watch(panelId);
    // whoever waits for the page uses it, too
    if (asked) asked.unused = 0;
    /** the control of a page in the person's own Chrome, for its agent */
    const its = (): Control | undefined => { const control = this.controls.get(panelId); return agent && control?.own !== undefined && isKeyOf(control, key) ? control : undefined; };
    /** the last change that whoever asks may hear of */
    const seq = (): number => agent && this.heldByPerson(panelId) ? this.controls.get(panelId)!.heldAt : watched.seq;
    if (after !== undefined && seq() <= after && signal?.aborted !== true) {
      const before = its();
      // another one may be there already: the page closes then, which is a change
      if (before) aside(() => this.isLet(before, signal));
      await new Promise<void>((resolve) => {
        const done = (): void => { clearTimeout(timer); signal?.removeEventListener("abort", done); watched.waiters.delete(wake); resolve(); };
        const wake = (): void => { if (this.stopped || seq() > after) done(); };
        const timer = setTimeout(done, CONTROL_WAIT_MS);
        watched.waiters.add(wake);
        signal?.addEventListener("abort", done, { once: true });
      });
    }
    const now = its(), lets = now !== undefined && await this.isLet(now, signal), control = this.controls.get(panelId);
    watched = this.watch(panelId);
    if (control === undefined && watched.waiters.size === 0 && watched.frame === null) this.watched.delete(panelId);
    // shown first: a hold it finds lapsed is a change of its own, counted in the seq answered
    const theirs = agent && control?.own !== undefined, shown = control === undefined ? null : this.shown(control, agent, theirs && !(lets && its() === now));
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
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe();
    for (const control of [...this.controls.values()]) this.end(control);
    this.cdp?.stop();
    for (const watched of this.watched.values()) for (const wake of [...watched.waiters]) wake();
  }
}
