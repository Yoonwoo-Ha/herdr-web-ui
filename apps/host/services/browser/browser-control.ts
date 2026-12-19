/**
 * Agents' control of browser panels (packages/protocol/browser-control.ts). An agent in a pane of this PC starts a
 * control of a panel of this PC: the server opens the panel's page in the agent's browser (headless-page.ts) and
 * answers with a key, of which it keeps only the sha256. Every action names that key.
 *
 * The person comes first. Their input in the panel makes the page theirs at once, before it is sent to the page; an
 * agent action is checked against that right before each thing it sends (a click, a part of the text typed, a step of
 * a scroll), with no await in between, so once the person has the page the agent sends nothing more to it. Actions
 * run one at a time per page, the person's included, in the order they came.
 *
 * The agent may also speak the DevTools Protocol to its page (agent-cdp.ts), on a loopback listener of this server's own
 * (agent-cdp-server.ts) that the start names. A connection is let in for the control's key alone, is held back by the
 * person's hold as an action is, and closes with the control.
 *
 * A control ends with its agent's pane, with the panel and with this server.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  CONTROL_WAIT_MS, KEY_HEADER, MAX_READ_ELEMENTS, MAX_READ_TEXT, PERSON_HOLD_MS, controlUrl,
  type ActionResult, type AgentAction, type BrowserControl, type ControlAction, type ControlAgent, type ControlFrame,
  type ControlStarted, type ControlState, type PageRead, type PersonInput,
} from "../../../../packages/protocol/browser-control.ts";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { AgentCdp, type CdpSocket } from "./agent-cdp.ts";
import { AgentCdpServer, type CdpConnection } from "./agent-cdp-server.ts";
import { BrowserPanelRefused, type BrowserPanels } from "./browser-panels.ts";
import type { ControlledPage, OpenPage } from "./headless-page.ts";
import { findElementScript, readPageScript } from "./page-scripts.ts";

/** Characters typed at once, and pixels scrolled at once: the person's input is honoured between two of them. */
const TYPE_CHUNK = 32;
const SCROLL_STEP = 120;
const MAX_SCROLL_STEPS = 100;

export interface BrowserControlsOptions {
  panels: BrowserPanels;
  machines(): readonly Machine[];
  /** this PC's roster read now, for a pane the kept one does not show yet */
  localSnapshot?: (() => Promise<SessionSnapshot>) | undefined;
  openPage: OpenPage;
  now?: (() => number) | undefined;
  newKey?: (() => string) | undefined;
  /** agents' own DevTools Protocol connections to their pages, on a loopback listener that runs while a control is left */
  cdp?: boolean | undefined;
}

interface Control {
  readonly id: string;
  readonly panelId: string;
  readonly agent: ControlAgent;
  /** an empty profile of its own instead of the agent profile */
  readonly fresh: boolean;
  readonly keyHash: Buffer;
  readonly startedAt: number;
  page: ControlledPage | null;
  holder: BrowserControl["holder"];
  personUntil: number;
  lastAction: ControlAction | null;
  /** the page's actions in turn: each one starts once the one before it has ended */
  lane: Promise<unknown>;
  /** counts the person's inputs: an agent action admitted before one of them sends nothing more after it */
  turn: number;
  /** the agent's action running now, which the person's input stops waiting for (a slow page load) */
  inflight: AbortController | null;
  ended: boolean;
  release: ReturnType<typeof setTimeout> | undefined;
  /** the agent's own DevTools Protocol connections to the page (agent-cdp.ts), closed with the control */
  readonly cdp: Set<CdpSocket>;
}

interface Watched { seq: number; frame: ControlFrame | null; waiters: Set<() => void> }

const hash = (key: string): Buffer => createHash("sha256").update(key).digest();
const sameAgent = (a: ControlAgent, b: ControlAgent): boolean =>
  a.terminal_id !== undefined || b.terminal_id !== undefined ? a.terminal_id === b.terminal_id : a.pane_id === b.pane_id && a.tab_id === b.tab_id;

/** What an action could not do (`browser_action_failed`), in this server's words: the page's are not repeated. */
export class ActionFailed extends Error {}

export class BrowserControls {
  private readonly controls = new Map<string, Control>();
  private readonly watched = new Map<string, Watched>();
  /** one count for every panel, so a panel's `seq` never goes back once its entry was dropped and made again */
  private changes = 0;
  /** the server is stopping: a start that resumes after it opens no browser */
  private stopped = false;
  private readonly now: () => number;
  private readonly newKey: () => string;
  private readonly cdp: AgentCdpServer | null;
  private readonly unsubscribe: () => void;

  constructor(private readonly options: BrowserControlsOptions) {
    this.now = options.now ?? Date.now;
    this.newKey = options.newKey ?? (() => randomBytes(32).toString("base64url"));
    this.cdp = options.cdp === true ? new AgentCdpServer((panelId, key, socket) => this.connectCdp(panelId, key, socket)) : null;
    // the panels let a panel go on their own too (a tab no roster ever showed, once their wait is over): its control
    // goes with it. Only the panel is checked here; a pane is checked against a roster as it comes (observe)
    this.unsubscribe = options.panels.subscribe(() => {
      for (const control of [...this.controls.values()]) {
        try { options.panels.get(control.panelId); } catch { this.end(control); }
      }
    });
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
  }

  private local(): Machine | undefined {
    return this.options.machines().find((machine) => machine.id === LOCAL_MACHINE);
  }

  /** The pane as this PC's roster shows it, from a read taken now when the kept roster does not show it yet. */
  private async pane(paneId: string): Promise<ControlAgent> {
    let pane = this.local()?.snapshot?.panes.find((candidate) => candidate.pane_id === paneId);
    if (pane === undefined && this.options.localSnapshot) pane = (await this.options.localSnapshot()).panes.find((candidate) => candidate.pane_id === paneId);
    if (pane === undefined) throw new BrowserPanelRefused("pane_not_found");
    return { tab_id: pane.tab_id, pane_id: pane.pane_id, ...(pane.terminal_id ? { terminal_id: pane.terminal_id } : {}) };
  }

  /** Whether the panel or the agent's pane is gone from this PC's roster. A roster not read counts as still there. */
  private agentLeft(control: Control): boolean {
    try { this.options.panels.get(control.panelId); } catch { return true; }
    const local = this.local();
    const panes = local?.state === "connected" ? local.snapshot?.panes : undefined;
    if (panes === undefined) return false;
    return !panes.some((candidate) => sameAgent(control.agent, { tab_id: candidate.tab_id, pane_id: candidate.pane_id, ...(candidate.terminal_id ? { terminal_id: candidate.terminal_id } : {}) }));
  }

  /**
   * Starts the agent's control of the panel, for the agent in `paneId`, any pane of this PC; `fresh` gives the page an
   * empty profile of its own instead of the agent profile. Another agent's live control is not taken over; the same
   * agent starting again gets a new key and the old one ends.
   */
  async start(panelId: string, paneId: string, fresh = false): Promise<ControlStarted> {
    if (this.options.panels.get(panelId).machine_id !== LOCAL_MACHINE) throw new BrowserPanelRefused("browser_control_unavailable");
    const agent = await this.pane(paneId);
    if (this.stopped) throw new BrowserPanelRefused("browser_control_unavailable");
    // read again after the wait for the roster: the panel may be gone by now
    const panel = this.options.panels.get(panelId);
    const held = this.controls.get(panelId);
    if (held !== undefined) {
      if (!sameAgent(held.agent, agent) && !this.agentLeft(held)) throw new BrowserPanelRefused("browser_control_held");
      this.end(held);
    }
    const key = this.newKey();
    const control: Control = {
      id: crypto.randomUUID(), panelId, agent, fresh, keyHash: hash(key), startedAt: this.now(), page: null, holder: "agent", personUntil: 0, lastAction: null,
      lane: Promise.resolve(), turn: 0, inflight: null, ended: false, release: undefined, cdp: new Set(),
    };
    // kept before the first await: a second agent asking meanwhile finds it held
    this.controls.set(panelId, control);
    this.changed(panelId);
    let page: ControlledPage;
    try {
      page = await this.options.openPage({
        onFrame: (frame) => {
          if (this.controls.get(panelId) !== control) return;
          this.watch(panelId).frame = frame;
          this.changed(panelId);
        },
        // the page or its browser crashed or was killed: there is no page left to drive
        onExit: () => this.end(control),
      }, { fresh });
    } catch (error) {
      if (this.controls.get(panelId) === control) this.end(control);
      console.warn(`Could not start a browser for an agent's control: ${error instanceof Error ? error.message : String(error)}`);
      throw new BrowserPanelRefused("browser_control_unavailable");
    }
    if (control.ended) {
      page.close();
      throw new BrowserPanelRefused("browser_control_ended");
    }
    control.page = page;
    await this.turn(control, async () => {
      const stop = new AbortController();
      control.inflight = stop;
      try { await page.navigate(panel.url, stop.signal); } catch { /* the page says why itself (a dev server not up yet): the control stands */ }
      finally { if (control.inflight === stop) control.inflight = null; }
      control.lastAction = { by: "agent", kind: "navigate", target: panel.url, at: this.now() };
    });
    // its pane, its panel or its browser went while the page loaded: no key for a control that is gone
    if (control.ended) throw new BrowserPanelRefused("browser_control_ended");
    this.changed(panelId);
    const cdp = this.cdp?.url(panelId) ?? null;
    return { control: this.shown(control), key, ...(cdp === null ? {} : { cdp: { url: cdp, header: KEY_HEADER } }) };
  }

  /** A live panel of this exact terminal. A second page is ambiguous. Never return the control key. */
  forTerminal(terminalId: string) {
    const matches = [...this.controls.values()].filter(c => !c.ended && c.page && c.agent.terminal_id === terminalId);
    const only = matches[0];
    if (matches.length !== 1 || !only || this.agentLeft(only)) return null;
    return { panelId: only.panelId, controlId: only.id, paneId: only.agent.pane_id };
  }

  private shown(control: Control): BrowserControl {
    this.lapse(control);
    return {
      panel_id: control.panelId, machine_id: LOCAL_MACHINE, runs_in: "pc", profile: control.fresh ? "fresh" : "agent", agent: control.agent,
      target_id: control.page?.targetId ?? "", holder: control.holder,
      ...(control.holder === "person" ? { person_until: control.personUntil } : {}),
      url: control.page?.url() ?? "", title: control.page?.title() ?? "", last_action: control.lastAction, started_at: control.startedAt,
    };
  }

  /** The person's hold lapses once they have left the page alone long enough; whoever waits on the panel hears it. */
  private lapse(control: Control): void {
    if (control.holder !== "person" || this.now() < control.personUntil) return;
    control.holder = "agent";
    clearTimeout(control.release);
    control.release = undefined;
    this.changed(control.panelId);
  }

  /** The control `key` drives; refused when no control is left, or the key is another's. */
  private keyed(panelId: string, key: string): Control {
    const control = this.controls.get(panelId);
    if (control === undefined) throw new BrowserPanelRefused("browser_control_ended");
    const given = hash(key);
    if (!timingSafeEqual(given, control.keyHash)) throw new BrowserPanelRefused("browser_control_not_yours");
    return control;
  }

  /**
   * Throws unless the agent may send to the page now, for an action admitted at `turn`. Synchronous: what follows it
   * in the same turn sends at once. An action the person interrupted stays stopped, even once their hold has lapsed.
   */
  private agentTurn(control: Control, turn: number): ControlledPage {
    if (control.ended || control.page === null) throw new BrowserPanelRefused("browser_control_ended");
    this.lapse(control);
    if (control.holder === "person" || control.turn !== turn) throw new BrowserPanelRefused("browser_control_paused");
    return control.page;
  }

  private turn<T>(control: Control, run: () => Promise<T>): Promise<T> {
    const result = control.lane.then(run);
    control.lane = result.catch(() => undefined);
    return result;
  }

  async act(panelId: string, key: string, action: AgentAction): Promise<ActionResult> {
    const control = this.keyed(panelId, key);
    // any web page, as a panel's page is; never a file, a browser page or a script
    if (action.kind === "navigate" && controlUrl(action.url) === null) throw new BrowserPanelRefused("browser_not_web");
    const looks = action.kind === "read" || action.kind === "screenshot";
    const turn = control.turn;
    // the person's page is not changed, but the agent may still look at what they do
    if (!looks) this.agentTurn(control, turn);
    const result = await this.turn(control, async () => {
      const stop = new AbortController();
      control.inflight = stop;
      try { return await this.perform(control, action, turn, stop.signal); } catch (error) {
        if (error instanceof BrowserPanelRefused || error instanceof ActionFailed) throw error;
        if (control.ended) throw new BrowserPanelRefused("browser_control_ended");
        throw new ActionFailed("The page did not do it.");
      } finally {
        if (control.inflight === stop) control.inflight = null;
      }
    });
    this.changed(panelId);
    return result;
  }

  private did(control: Control, kind: ControlAction["kind"], extra: Omit<ControlAction, "by" | "kind" | "at"> = {}): void {
    control.lastAction = { by: "agent", kind, ...extra, at: this.now() };
  }

  private async perform(control: Control, action: AgentAction, turn: number, signal: AbortSignal): Promise<ActionResult> {
    const page = control.page;
    if (page === null || control.ended) throw new BrowserPanelRefused("browser_control_ended");
    const done = (): ActionResult => ({ kind: "done", url: page.url(), title: page.title() });
    switch (action.kind) {
      case "read": {
        const read = await page.evaluate(readPageScript(action.selector ?? null, MAX_READ_TEXT, MAX_READ_ELEMENTS)) as PageRead | { error: string };
        if ("error" in read) throw new ActionFailed(`No element matches ${action.selector}.`);
        this.did(control, "read");
        return { kind: "read", page: read };
      }
      case "screenshot": {
        const data = await page.screenshot();
        this.did(control, "screenshot");
        return { kind: "screenshot", mime: "image/png", data };
      }
      case "navigate":
        this.agentTurn(control, turn);
        await page.navigate(action.url, signal).catch(() => {
          // the person took the page while it loaded: that is why the wait ended
          this.agentTurn(control, turn);
          throw new ActionFailed(`The page at ${action.url} did not load.`);
        });
        this.did(control, "navigate", { target: action.url });
        return done();
      case "click": {
        if ("selector" in action) {
          const name = await this.clickElement(control, page, action.selector, turn);
          this.did(control, "click", { target: name });
        } else {
          this.agentTurn(control, turn);
          await page.click(action.x, action.y, () => this.agentTurn(control, turn));
          this.did(control, "click");
        }
        return done();
      }
      case "type": {
        const name = action.selector === undefined ? undefined : await this.clickElement(control, page, action.selector, turn);
        for (let at = 0; at < action.text.length; at += TYPE_CHUNK) {
          this.agentTurn(control, turn);
          await page.type(action.text.slice(at, at + TYPE_CHUNK));
        }
        if (action.submit === true) {
          this.agentTurn(control, turn);
          await page.press("Enter");
        }
        this.did(control, "type", { chars: action.text.length, ...(name === undefined ? {} : { target: name }) });
        return done();
      }
      case "press":
        this.agentTurn(control, turn);
        await page.press(action.key);
        this.did(control, "press", { target: action.key });
        return done();
      case "scroll": {
        const dx = action.dx ?? 0;
        const steps = Math.min(MAX_SCROLL_STEPS, Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(action.dy)) / SCROLL_STEP)));
        for (let step = 0; step < steps; step++) {
          this.agentTurn(control, turn);
          await page.scroll(dx / steps, action.dy / steps);
        }
        this.did(control, "scroll");
        return done();
      }
    }
  }

  /** Clicks the element `selector` names, at its centre once it is scrolled into view and nothing covers it; its name. */
  private async clickElement(control: Control, page: ControlledPage, selector: string, turn: number): Promise<string> {
    const found = await page.evaluate(findElementScript(selector)) as { x: number; y: number; name: string } | { error: string };
    if ("error" in found) throw new ActionFailed(found.error === "covered" ? `Another element covers ${selector}.` : found.error === "hidden" ? `${selector} is not shown.` : `No element matches ${selector}.`);
    this.agentTurn(control, turn);
    await page.click(found.x, found.y, () => this.agentTurn(control, turn));
    return found.name;
  }

  /**
   * The person's input in the panel. The page is theirs from this call on, before anything is sent: an agent action
   * still running sends nothing after this, and the input goes to the page once that action has stopped.
   */
  async input(panelId: string, input: PersonInput, allowed?: () => boolean): Promise<BrowserControl> {
    const control = this.controls.get(panelId);
    if (control === undefined || control.page === null) throw new BrowserPanelRefused("browser_control_ended");
    const check = () => {
      if (control.ended || (allowed && !allowed())) throw new BrowserPanelRefused("browser_control_ended");
    };
    check();
    const page = control.page;
    const took = control.holder !== "person" || this.now() >= control.personUntil;
    control.holder = "person";
    control.personUntil = this.now() + PERSON_HOLD_MS;
    control.turn += 1;
    control.inflight?.abort();
    if (took) control.lastAction = { by: "person", kind: "take-over", at: this.now() };
    clearTimeout(control.release);
    // the panel hears when the page goes back to the agent, though nothing else changes then
    control.release = setTimeout(() => { control.release = undefined; this.lapse(control); }, PERSON_HOLD_MS + 50);
    control.release.unref?.();
    this.changed(panelId);
    try {
      await this.turn(control, async () => {
        check();
        try {
          switch (input.kind) {
            case "click": await page.click(input.x, input.y, check); break;
            case "scroll": await page.scroll(input.dx, input.dy); break;
            case "press": await page.press(input.key); break;
            case "text": await page.type(input.text); break;
          }
        } catch (error) {
          if (error instanceof BrowserPanelRefused) throw error;
          throw control.ended ? new BrowserPanelRefused("browser_control_ended") : new ActionFailed("The page did not take the input.");
        }
      });
    } finally {
      this.changed(panelId);
    }
    return this.shown(control);
  }

  handBack(panelId: string): BrowserControl {
    const control = this.controls.get(panelId);
    if (control === undefined) throw new BrowserPanelRefused("browser_control_ended");
    if (control.holder === "person") {
      control.holder = "agent";
      control.personUntil = 0;
      clearTimeout(control.release);
      control.release = undefined;
      control.lastAction = { by: "person", kind: "hand-back", at: this.now() };
      this.changed(panelId);
    }
    return this.shown(control);
  }

  endByAgent(panelId: string, key: string): void {
    this.end(this.keyed(panelId, key));
  }

  /**
   * An agent's own DevTools Protocol connection to the page of the control `key` drives (agent-cdp.ts), refused as an
   * action is for a key that is not the control's or a control that has ended. A command that acts on the page is
   * refused while the person holds it, and what it did shows in the panel as an action does.
   */
  connectCdp(panelId: string, key: string, socket: CdpSocket): CdpConnection {
    const control = this.keyed(panelId, key);
    const page = control.page;
    if (control.ended || page === null) throw new BrowserPanelRefused("browser_control_ended");
    const session = new AgentCdp(page.wire, {
      refusal: () => {
        if (control.ended) return "browser_control_ended";
        this.lapse(control);
        return control.holder === "person" ? "browser_control_paused" : null;
      },
      did: (kind, extra = {}) => {
        // a reload names no address: the page's own is the one it opened
        this.did(control, kind, kind === "navigate" && extra.target === undefined ? { ...extra, target: page.url() } : extra);
        this.changed(panelId);
      },
    }, socket);
    control.cdp.add(socket);
    return {
      handle: (text) => session.handle(text),
      closed: () => {
        control.cdp.delete(socket);
        session.close();
      },
    };
  }

  private end(control: Control): void {
    if (control.ended) return;
    control.ended = true;
    clearTimeout(control.release);
    if (this.controls.get(control.panelId) === control) this.controls.delete(control.panelId);
    for (const socket of [...control.cdp]) socket.close("browser_control_ended");
    // no control is left to name its address: the next start listens again
    if (this.controls.size === 0) this.cdp?.idle();
    control.page?.close();
    const watched = this.watch(control.panelId);
    watched.frame = null;
    this.changed(control.panelId);
  }

  /**
   * The control of the panel as it is now; with `after`, once it differs from the one numbered `after`, or after
   * CONTROL_WAIT_MS. A panel that is closed is refused, so a window stops asking.
   */
  async state(panelId: string, after?: number, signal?: AbortSignal): Promise<ControlState> {
    this.options.panels.get(panelId);
    const watched = this.watch(panelId);
    if (after !== undefined && watched.seq <= after && signal?.aborted !== true) {
      await new Promise<void>((resolve) => {
        const wake = (): void => { clearTimeout(timer); signal?.removeEventListener("abort", wake); watched.waiters.delete(wake); resolve(); };
        const timer = setTimeout(wake, CONTROL_WAIT_MS);
        watched.waiters.add(wake);
        signal?.addEventListener("abort", wake, { once: true });
      });
    }
    const control = this.controls.get(panelId);
    if (control === undefined && watched.waiters.size === 0 && watched.frame === null) this.watched.delete(panelId);
    // shown first: a hold it finds lapsed is a change of its own, counted in the seq answered
    const shown = control === undefined ? null : this.shown(control);
    return { seq: watched.seq, control: shown, frame: control === undefined ? null : watched.frame };
  }

  /** Ends each control whose panel or agent pane is gone. */
  observe(): void {
    for (const control of [...this.controls.values()]) if (this.agentLeft(control)) this.end(control);
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe();
    for (const control of [...this.controls.values()]) this.end(control);
    this.cdp?.stop();
    for (const watched of this.watched.values()) for (const wake of [...watched.waiters]) wake();
  }
}
