/**
 * The person's own Chrome as the pages of the agents need it (controlled-page.ts). They ask the gate (gate.ts) for all of it, and
 * have a connection that ends there.
 */
import { MOST_OPEN_TABS, type OpenTab } from "../../../../packages/protocol/browser-control.ts";
import { Cdp, type Message } from "./chrome-cdp.ts";
import { type Browser, comes, openTab, type OpenPage, type Screen, type Tab } from "./controlled-page.ts";
import type { Saves } from "./page-downloads.ts";

export interface OwnBrowserOptions<Gate> {
  /** it runs on a Mac */
  readonly mac: boolean;
  /** Makes the gate, or the way to it. What Chrome says to the pages comes by `says`. */
  readonly gate: (says: (message: Message) => void) => Gate;
}

export interface OwnBrowser<Gate> {
  readonly gate: Gate;
  readonly openPage: OpenPage;
  /** The tabs that the person has open there themselves, those first that they looked at last. Only Ovis's own extension says which. */
  tabs(): Promise<OpenTab[]>;
}

export function ownBrowser<Gate extends { takes(message: Message): void; /** nobody waits for the answer to that any more */ forgets?(id: number): void }>({ mac, gate: makes }: OwnBrowserOptions<Gate>): OwnBrowser<Gate> {
  const tabs = new Set<Tab>(), saving = new Map<unknown, { readonly page: Saves; readonly name: string }>();
  /** That computer has a clock of its own: so far ours is ahead of it, by the frame that was on its way for the least time. */
  let ahead = Infinity;
  const cdp: Cdp = new Cdp((message) => gate.takes(message), (id) => gate.forgets?.(id)), gate = makes((message) => {
    const { metadata } = message.params ?? {};
    if (message.method === "Page.screencastFrame") {
      const its = metadata as { timestamp: number };
      ahead = Math.min(ahead, Date.now() / 1_000 - its.timestamp);
      its.timestamp += ahead;
    }
    cdp.takes(message);
  });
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
    cdp, mac, tabs, exits: new Set(), far: true,
    downloads: {
      begins({ guid, suggestedFilename }, page) {
        if (!page) return;
        const name = suggestedFilename as string;
        saving.set(guid, { page, name });
        page.notes({ kind: "saving", name });
      },
      saves: (page) => [...saving.values()].some((one) => one.page === page),
    },
    async makes(fresh, of) {
      if (fresh) throw new Error("the person's own Chrome has no empty profile for an agent");
      const { targetId, sessionId } = await cdp.call("Target.createTarget", { url: "about:blank", ...of !== undefined && { of } });
      return { page: { targetId: targetId as string, sessionId: sessionId as string }, screen: screen(), context: undefined, leaves() { /* it has nothing else of its own */ } };
    },
  };
  return {
    gate, openPage: (events, options) => openTab(browser, events, options?.fresh === true, () => undefined, options?.of),
    async tabs() {
      const { targetInfos } = await cdp.call("Target.getTargets");
      return (targetInfos as { targetId: string; title: string; url: string; active: boolean }[]).slice(0, MOST_OPEN_TABS).map(({ targetId: id, title, url, active }) => ({ id, title, url, ...active && { active: true as const } }));
    },
  };
}
