/**
 * The person's own Chrome as the pages of the agents need it (controlled-page.ts). They ask the gate (own-gate.ts) for all of it, and
 * have a connection that ends there.
 */
import { Cdp } from "./chrome-cdp.ts";
import { type Browser, comes, openTab, type OpenPage, type Screen, type Tab } from "./controlled-page.ts";
import { Gate, type Standing } from "./own-gate.ts";
import type { Sites } from "./own-sites.ts";
import type { Saves } from "./page-downloads.ts";

export interface OwnBrowserOptions {
  readonly chrome: Cdp;
  readonly sites: Sites;
  /** it runs on a Mac */
  readonly mac: boolean;
  readonly standing: Standing;
  /** told once no page is open there any more (Gate) */
  readonly empties: (byPerson: boolean) => void;
}

export interface OwnBrowser {
  readonly gate: Gate;
  readonly openPage: OpenPage;
}

export function ownBrowser({ chrome, sites, mac, standing, empties }: OwnBrowserOptions): OwnBrowser {
  const tabs = new Set<Tab>(), saving = new Map<unknown, { readonly page: Saves; readonly name: string }>();
  /** That computer has a clock of its own: so far ours is ahead of it, by the frame that was on its way for the least time. */
  let ahead = Infinity;
  const cdp = new Cdp((message) => gate.takes(message)), gate = new Gate(chrome, sites, (message) => {
    const { metadata } = message.params ?? {};
    if (message.method === "Page.screencastFrame") {
      const its = metadata as { timestamp: number };
      ahead = Math.min(ahead, Date.now() / 1_000 - its.timestamp);
      its.timestamp += ahead;
    }
    cdp.takes(message);
  }, empties, standing);
  /** The screen that the window of all these pages is on: a Mac's own has two dots to a pixel, others have one. */
  let ratio = 1;
  const screen = (): Screen => ({ sharp: true, get ratio() { return ratio; }, shows() { /* it draws as sharp as it is asked */ }, is: (now) => { ratio = now; } });
  cdp.on("Target.attachedToTarget", ({ sessionId, targetInfo }) => {
    const { targetId, openerId } = targetInfo as { targetId: string; openerId: string };
    comes({ cdp, tabs }, { targetId, sessionId: sessionId as string, openerId });
  });
  // what a page saves goes where that Chrome puts it, as for whoever sits there
  cdp.tap(({ method, params: { guid, state } }) => {
    const one = method === "Page.downloadProgress" && state !== "inProgress" ? saving.get(guid) : undefined;
    if (one && saving.delete(guid)) one.page.notes({ kind: state === "completed" ? "saved" : "unsaved", name: one.name });
  });
  const browser: Browser = {
    cdp, mac, tabs, exits: new Set(),
    downloads: {
      begins({ guid, suggestedFilename }, page) {
        if (!page) return;
        const name = suggestedFilename as string;
        saving.set(guid, { page, name });
        page.notes({ kind: "saving", name });
      },
      saves: (page) => [...saving.values()].some((one) => one.page === page),
    },
    async makes(fresh) {
      if (fresh) throw new Error("the person's own Chrome has no empty profile for an agent");
      const { targetId, sessionId } = await cdp.call("Target.createTarget", { url: "about:blank" });
      return { page: { targetId: targetId as string, sessionId: sessionId as string }, screen: screen(), context: undefined, leaves() { /* it has nothing else of its own */ } };
    },
  };
  return { gate, openPage: (events, options) => openTab(browser, events, options?.fresh === true, () => undefined) };
}
