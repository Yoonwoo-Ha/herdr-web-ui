/**
 * What agents have open in this Chrome, from its first page to its last: a window of Ovis's, and the gate before it. Both are here, in the
 * person's own browser. The server that asks for a page has no more of it than the gate lets through, also where somebody has broken into
 * that server.
 */
import { aside, type Message } from "../../packages/browser/cdp.ts";
import { Gate } from "../../packages/browser/gate.ts";
import { sites, type SitesOptions } from "../../packages/browser/sites.ts";
import { REATTACH_MS, type Standing, Tabs } from "./tabs.ts";

export interface VisitOptions extends SitesOptions {
  /** has a message go to whoever drives the pages */
  readonly says: (message: Message) => void;
  /** told once no page is left, and as the window goes without one. `byPerson`: whoever sits here has ended it all */
  readonly empties: (byPerson: boolean) => void;
  /** told which tabs are of it by now */
  readonly has: (tabs: readonly Standing[]) => void;
}

export class Visit {
  private readonly tabs: Tabs;
  private readonly gate: Gate;
  private readonly begun: Promise<unknown>;

  constructor({ says, empties, has, ...options }: VisitOptions) {
    const tabs = this.tabs = new Tabs(has);
    this.gate = new Gate(tabs.cdp, sites({ answers: (origin) => tabs.answers(origin) }, options), says, empties, { made: new Map(), changed() { /* what stands is known by its tabs */ } }, REATTACH_MS);
    this.begun = tabs.opens().then(() => this.gate.begins());
    // each call says so itself
    this.begun.catch(() => undefined);
    this.fails = ({ id }, error) => { if (id !== undefined) says({ id, error: { message: error instanceof Error ? error.message : String(error) } }); };
  }
  private readonly fails: (message: Message, error: unknown) => void;

  /** Whoever drives the pages asks something. */
  takes(message: Message): void { this.begun.then(() => { aside(() => { this.gate.takes(message); }); }, (error: unknown) => { this.fails(message, error); }); }
  /** Its window is there still: without it no other page is opened. */
  stands(): boolean { return this.tabs.stands; }
  /** Closes all of it. */
  async closes(): Promise<void> {
    await this.begun.then(() => this.gate.closes()).catch(() => undefined);
    await this.tabs.ends();
  }
}
