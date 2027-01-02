/** What the pages beside the panes (browser-control.ts) need of this server, and of this PC. */
import type { ControlHolder } from "../../../../packages/protocol/browser-control.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import type { BrowserPanels } from "./browser-panels.ts";
import type { OpenPage } from "./controlled-page.ts";
import type { OwnChromes } from "./own-chromes.ts";

export interface BrowserControlsOptions {
  /** where the pages are written down for the next server; without it none is */
  stateDir?: string | undefined;
  panels: BrowserPanels;
  machines(): readonly Machine[];
  /** this PC's roster read now, for an agent that starts a control, and for a pane the kept one does not show yet */
  localSnapshot?: (() => Promise<SessionSnapshot>) | undefined;
  /** the conversation that is in a pane of that roster at this moment, null where this server cannot confirm one itself */
  conversation?: ((roster: SessionSnapshot, paneId: string) => Promise<string | null>) | undefined;
  openPage: OpenPage;
  /** the person's own Chromes */
  own?: Pick<OwnChromes, "lets" | "stays" | "openPage" | "of" | "whyEnded" | "tabs"> | undefined;
  now?: (() => number) | undefined;
  newKey?: (() => string) | undefined;
  /** agents' own DevTools Protocol connections to their pages, on a loopback listener that runs while a control is left */
  cdp?: boolean | undefined;
  /** a tool connected to a page */
  toolConnected?: (() => void) | undefined;
  /** who does the last press, as the person has set it by now */
  lastPress?: (() => ControlHolder) | undefined;
  /** where the file at a path of this PC stands that an agent gives a page. It fails, in words for that agent, where no page may have it; without it none is given */
  hands?: ((path: string) => Promise<string>) | undefined;
  /** What an agent is to press has so long to be there and of use, where that is not as long as by itself (agent-does.ts). */
  comesMs?: number | undefined;
  /** told as an agent in the pane begins to wait for its person in a page that it handed over, and as such a wait ends (`askedBy`) */
  asks?: ((paneId: string, waiting: boolean) => void) | undefined;
}
