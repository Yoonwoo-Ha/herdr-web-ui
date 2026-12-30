/**
 * Chrome's tabs as the gate (packages/browser/gate.ts) has them: as a browser that speaks the DevTools Protocol, in which nothing stands
 * but what is Ovis's own. That is a window with an empty tab that keeps it, the tabs that are made there, and whatever these open. Of no
 * other tab anything is asked here, or told.
 */
import { aside, Cdp, inTime, type Message, onceDropped } from "../../packages/browser/cdp.ts";
import { isScript } from "../../packages/browser/page-scripts.ts";

type Params = Record<string, unknown>;
/** A tab of Ovis's, for as long as it is that. */
interface Its {
  readonly id: number;
  /** it is the empty one that keeps the window, or one like that, and no page of anybody's */
  readonly keeps: boolean;
  /** it stands in the group of Ovis's */
  inGroup: boolean;
  /** as Chrome calls what stands in it, also while the gate may not ask it anything */
  target?: string | undefined;
  /** as the gate calls it, for as long as it may ask it something */
  name?: string | undefined;
  /** something has come into the empty one that was not asked for here */
  went: boolean;
  /** when Chrome has let go of it for a moment */
  losses: number[];
  /** it stood out of the group a moment ago, and until this is over nobody knows whether it is theirs by that: it is asked nothing until then */
  doubt?: Promise<unknown> | undefined;
}

/** The empty tab, as the gate knows it: it needs no debugger, which Chrome says in a bar for as long as there is one. */
const KEEPER = "keeper", EMPTY = "about:blank", OVER = "the window of Ovis is closed";
/**
 * Where a frame asks for a program of that computer Chrome lets go of a tab that is there still, and where a frame of another
 * extension comes into it, for as long as that is there. Leave the gate time to check the
 * document again. Bound both a single interruption and repeated interruptions.
 */
const AGAIN_MS = [150, 150, 300, 500, 750, 900];
export const REATTACH_MS = 3_200;
/** Where a page says that it opens a window, that comes so soon if it comes at all. Chrome may have kept it from that. */
const OPENS_MS = 2_000;
/** The site has so long to answer, and that is good for as long. Of what Chrome tells of it a part may come a moment after the other. */
const ANSWERS_MS = 4_000, TELLS_MS = 500;

/** Chrome gives an error of the protocol as JSON, in the words of its own. */
function errorOf(error: unknown): NonNullable<Message["error"]> {
  const words = error instanceof Error ? error.message : String(error);
  try {
    const { code, message } = JSON.parse(words) as { code?: number; message?: unknown };
    if (typeof message === "string") return { ...code !== undefined && { code }, message };
  } catch { /* it is no JSON */ }
  return { message: words };
}
/** A script goes to Chrome as its text. */
const written = (params: Params): Params => Object.fromEntries(Object.entries(params).map(([name, value]) => [name, isScript(value) ? String(value) : value]));

/**
 * Closes a tab of which nobody answers what its page asks. That may be whether it is to be left, which comes in front of whatever the
 * person does, and Chrome closes nothing until they have answered. A tab that is out of memory has no page that asks.
 */
async function drops(id: number): Promise<void> {
  const { tabs } = chrome, { id: now = id } = await tabs.discard(id).catch(() => undefined) ?? {};
  await tabs.remove(now);
}
const addressOf = async (tabId: number): Promise<string> => (await chrome.debugger.sendCommand({ tabId }, "Target.getTargetInfo") as { targetInfo: { url: string } }).targetInfo.url;
/** Whether nobody has gone anywhere in an empty tab. Of a page of Chrome's own, or of another extension's, nothing is told here. */
async function isEmpty(tabId: number): Promise<boolean> {
  // an earlier worker may have it still
  await chrome.debugger.attach({ tabId }, "1.3").catch(() => undefined);
  const url = await addressOf(tabId).catch(() => undefined);
  await chrome.debugger.detach({ tabId }).catch(() => undefined);
  return url === EMPTY;
}

/** A tab of Ovis's, as it is kept for the next one of these: the group that it stands in, if it stands in one. Out of that it is the person's. */
export interface Standing { readonly id: number; readonly group?: number | undefined; readonly keeps?: true | undefined }
/** Closes the tabs that an earlier one of these has left: Chrome had ended this extension's worker, and nobody drives them any more. That takes as long as somebody drags a tab. */
export async function clears(left: readonly Standing[]): Promise<void> {
  const { tabs } = chrome;
  const closes = async ({ id, group, keeps }: Standing): Promise<void> => {
    let isOut = false;
    // each time anew: they may be dragging just this one, to have it for themselves
    await onceDropped(async () => {
      // nobody has heard of it here as they have taken it out of the group, or put it into one of their own
      if (!isOut && (await tabs.get(id)).groupId !== (group ?? -1)) return;
      // Chrome would keep their group, for whoever wants it back
      if (!isOut && group !== undefined) await tabs.ungroup(id);
      isOut = true;
      if (!keeps || await isEmpty(id)) await drops(id);
    }, Infinity);
  };
  await Promise.all(left.map((one) => closes(one).catch(() => undefined)));
}

export class Tabs {
  /** what the gate asks, and hears of */
  readonly cdp: Cdp = new Cdp((message) => {
    void this.does(message).then((result) => ({ result }), (error: unknown) => ({ error: errorOf(error) })).then((reply) => { aside(() => { this.cdp.takes({ ...message.id !== undefined && { id: message.id }, ...reply }); }); });
  });
  /** where the group stands by now: they may take all of it to another one */
  private window = -1;
  private group = -1;
  /** All of Ovis's. What does not stand here is the person's: nothing here asks it anything, nor closes it. */
  private readonly all = new Map<number, Its>();
  /** the frames of other sites in those, by the names that Chrome gives them */
  private readonly frames = new Map<string, Its>();
  /** the targets of those, also once they are closed, and when each has said that it opens a window which is not there yet */
  private readonly ours = new Set<string>();
  private readonly opening: number[] = [];
  private serial = 0;
  /** nothing more is opened here: whatever comes still, closes */
  private over = false;
  private readonly holding = new Set<Promise<Its>>();
  /** the groups are changed one after the other */
  private changing: Promise<unknown> = Promise.resolve();

  /** `has`: told which tabs are Ovis's by now, so that the next one closes them where this one could not. */
  constructor(private readonly has: (tabs: readonly Standing[]) => void) {}

  private get empty(): Its | undefined { return [...this.all.values()].find(({ keeps }) => keeps); }
  /** The window is there, with the empty tab in it that the gate knows. */
  get stands(): boolean { return !this.over && this.empty?.name === KEEPER; }

  /** Opens the window, behind what they look at. */
  async opens(): Promise<void> {
    const { tabs, windows } = chrome, one = await windows.create({ url: EMPTY, focused: false }), id = one?.tabs?.[0]?.id;
    if (one?.id === undefined || id === undefined) throw new Error("Chrome opens no window");
    this.window = one.id;
    tabs.onCreated.addListener(this.comes);
    tabs.onRemoved.addListener(this.goes);
    tabs.onUpdated.addListener(this.moves);
    chrome.debugger.onEvent.addListener(this.hears);
    chrome.debugger.onDetach.addListener(this.loses);
    this.adds(id, { keeps: true, target: KEEPER, name: KEEPER });
    await this.changing;
  }
  /** It is over: what is left of it closes, and nothing more is heard of any tab. */
  async ends(): Promise<void> {
    const { tabs } = chrome;
    this.over = true;
    tabs.onCreated.removeListener(this.comes);
    chrome.debugger.onEvent.removeListener(this.hears);
    chrome.debugger.onDetach.removeListener(this.loses);
    // a window that a page has just opened may be on its way here
    await Promise.allSettled(this.holding);
    // no gate answers any more what their pages ask
    for (const its of this.all.values()) its.name = undefined;
    await Promise.all([...this.all.values()].map((its) => this.closes(its).catch(() => undefined)));
    tabs.onRemoved.removeListener(this.goes);
    tabs.onUpdated.removeListener(this.moves);
    this.tells();
  }
  private tells(): void { this.has([...this.all.values()].map(({ id, inGroup, keeps }) => ({ id, ...inGroup && { group: this.group }, ...keeps && { keeps } }))); }

  private async does({ method = "", params = {}, sessionId }: Message): Promise<Params> {
    if (sessionId !== undefined) {
      const named = (): Its | undefined => [...this.all.values()].find(({ name, keeps }) => name === sessionId && !keeps);
      await (named() ?? this.frames.get(sessionId))?.doubt;
      const own = named(), its = own ?? this.frames.get(sessionId);
      if (!its) throw new Error("No tab found with that name");
      return await chrome.debugger.sendCommand({ tabId: its.id, ...!own && { sessionId } }, method, written(params)) ?? {};
    }
    switch (method) {
      case "Target.setAutoAttach":
        if (this.stands) this.cdp.takes({ method: "Target.attachedToTarget", params: { sessionId: KEEPER, targetInfo: { targetId: KEEPER, type: "page", url: EMPTY } } });
        return {};
      case "Target.createTarget": return { targetId: (await this.makes()).target };
      case "Target.closeTarget": {
        const its = [...this.all.values()].find(({ target }) => target === params["targetId"]);
        if (its) await this.closes(its);
        return {};
      }
      default: throw new Error(`${method} is asked of no tab`);
    }
  }

  /** An empty tab in the window of Ovis's, which nobody sees come. */
  private async made(): Promise<number> {
    const { id } = await onceDropped(async () => {
      // they may be taking all of it to another one just now
      for (const { doubt } of this.all.values()) await doubt;
      return chrome.tabs.create({ windowId: this.window, url: EMPTY, active: false });
    });
    if (id === undefined) throw new Error("Chrome opens no tab");
    return id;
  }
  private async makes(): Promise<Its> {
    if (this.over) throw new Error(OVER);
    const its = this.adds(await this.made());
    try {
      // they have ended all of it meanwhile
      if (this.over) throw new Error(OVER);
      aside(() => this.shows(its));
      return await this.holds(its.id, its);
    } catch (error) {
      await this.closes(its).catch(() => undefined);
      throw error;
    }
  }
  /** Whoever looks at that window sees what is done there, unless they have another page of it in front. One that is made in front would bring its window there, too, before what they work in. */
  private shows({ id }: Its): Promise<void> {
    const { tabs } = chrome;
    return onceDropped(async () => { if (this.empty && (await tabs.get(this.empty.id)).active) await tabs.update(id, { active: true }); });
  }
  private adds(id: number, more: Partial<Its> = {}): Its {
    const its: Its = { id, keeps: false, inGroup: false, went: false, losses: [], ...more };
    this.all.set(id, its);
    this.tells();
    // one that comes too late is there only to be closed
    if (!this.over) aside(() => this.groups(its));
    return its;
  }
  /** Has Chrome let the gate at that tab, which hears of it with that. `its`: it is one of Ovis's already. */
  private holds(id: number, its?: Its, deadline = Infinity): Promise<Its> {
    const holds = this.takes(id, its, deadline).finally(() => { this.holding.delete(holds); });
    this.holding.add(holds);
    return holds;
  }
  private async takes(tabId: number, known: Its | undefined, deadline: number): Promise<Its> {
    const lets = async (): Promise<never> => {
      await chrome.debugger.detach({ tabId }).catch(() => undefined);
      throw new Error("that tab is no page of Ovis's");
    };
    await chrome.debugger.attach({ tabId }, "1.3");
    // they have taken it as Chrome let the gate at it: it is asked nothing
    if (Date.now() >= deadline || (known && (this.over || this.all.get(tabId) !== known))) return lets();
    const { targetInfo } = await chrome.debugger.sendCommand({ tabId }, "Target.getTargetInfo").catch(lets) as { targetInfo: { targetId: string; openerId?: string } };
    const its = known ?? (this.ours.has(targetInfo.openerId ?? "") ? this.adds(tabId) : undefined);
    if (Date.now() >= deadline || !its || this.all.get(tabId) !== its || (known?.target && known.target !== targetInfo.targetId)) return lets();
    if (this.over) throw new Error(OVER);
    Object.assign(its, { target: targetInfo.targetId, name: `tab ${this.serial += 1}` });
    this.ours.add(targetInfo.targetId);
    this.cdp.takes({ method: "Target.attachedToTarget", params: { sessionId: its.name, targetInfo, waitingForDebugger: false } });
    return its;
  }
  /** Whose it is by now, which Chrome may not have told yet: they may have made it their own, or closed it. */
  private async whose({ id, inGroup, went }: Its): Promise<"ovis's" | "theirs" | "nobody's"> {
    const now = await chrome.tabs.get(id).catch(() => undefined);
    if (!now) return "nobody's";
    // out of the group, or in one of their own
    const isOut = now.groupId !== this.group && (inGroup || now.groupId !== -1);
    return isOut || (went && !await isEmpty(id)) ? "theirs" : "ovis's";
  }
  /** Closes one, if it is Ovis's still. It leaves the group first: Chrome keeps one whose last tab closes, in the bar of their bookmarks and on whatever else they sync with. */
  private closes(its: Its): Promise<void> {
    const { tabs } = chrome, { id } = its;
    // each time anew: they may be dragging just this one, to have it for themselves
    return onceDropped(async () => {
      await Promise.all([this.changing, its.keeps && this.asking]);
      if (this.all.get(id) !== its) return;
      const whose = await this.whose(its);
      if (whose === "nobody's") return this.goes(id);
      if (this.all.get(id) !== its) return;
      if (whose === "theirs") return this.frees(its);
      const { inGroup } = its;
      // it is not theirs by that
      its.inGroup = false;
      try {
        if (inGroup) await tabs.ungroup(id);
      } catch (error) {
        its.inGroup = inGroup;
        throw error;
      }
      // what a page asks that the gate has open, the gate answers
      await (its.name === undefined ? drops(id) : tabs.remove(id));
      this.goes(id);
    }, Infinity);
  }
  /** All of them stand in a group, so that whoever looks there sees whose they are. A window without tabs in a bar has none. */
  private groups(its: Its): Promise<unknown> {
    const { tabs, tabGroups } = chrome, { id } = its;
    return this.changing = this.changing.then(async () => {
      // one without tabs is none any more
      const isThere = [...this.all.values()].some(({ inGroup }) => inGroup);
      this.group = await onceDropped(async () => {
        if (this.all.get(id) !== its) throw new Error("that tab is no page of Ovis's");
        return tabs.group({ tabIds: [id], ...isThere ? { groupId: this.group } : { createProperties: { windowId: this.window } } });
      });
      its.inGroup = true;
      this.tells();
      if (!isThere) await onceDropped(() => tabGroups.update(this.group, { title: "Ovis", color: "blue" }));
    }).catch(() => undefined);
  }

  /**
   * What a page opens is of the one who has that page. The tab does not say whose it is: the one that Chrome calls its opener is that
   * which was in front in the window, also where the person has pressed a link in another program, and it came here. Of the page itself
   * Chrome says right before that it opens one, and of the tab, once it is held, which page has.
   */
  private readonly comes = ({ id, windowId, openerTabId }: chrome.tabs.Tab): void => {
    const { opening } = this;
    // one that has come from another window of theirs is not even looked at
    if (windowId !== this.window && !this.all.has(openerTabId ?? -1)) return;
    while (opening.length > 0 && Date.now() - opening[0]! > OPENS_MS) opening.shift();
    // those that are made here have none in front of them
    if (id !== undefined && openerTabId !== undefined && opening.length > 0) void this.holds(id).then(() => { opening.shift(); }, () => undefined);
  };
  /** It is closed. */
  private readonly goes = (id: number): void => {
    const its = this.all.get(id);
    if (!its) return;
    this.all.delete(id);
    this.lets(its);
    this.tells();
  };
  /** Nobody can ask that tab any more. */
  private lets(its: Its): void {
    const { name: sessionId, target: targetId } = its;
    if (sessionId === undefined) return;
    its.name = undefined;
    for (const [name, one] of this.frames) if (one === its) this.frames.delete(name);
    this.cdp.takes({ method: "Target.detachedFromTarget", params: { sessionId, targetId } });
  }

  private readonly hears = ({ tabId = -1, sessionId }: chrome.debugger.DebuggerSession, method: string, params: Params = {}): void => {
    const its = this.all.get(tabId), frame = params["sessionId"] as string;
    if (its?.keeps) return this.said(method, params);
    if (its?.name === undefined) return;
    if (method === "Page.windowOpen") this.opening.push(Date.now());
    if (method === "Target.attachedToTarget") this.frames.set(frame, its);
    this.cdp.takes({ method, params, sessionId: sessionId ?? its.name });
    if (method === "Target.detachedFromTarget") this.frames.delete(frame);
  };
  private readonly loses = ({ tabId: id = -1 }: chrome.debugger.Debuggee, reason: string): void => {
    if (reason === "canceled_by_user") return this.canceled();
    const its = this.all.get(id);
    if (its?.name === undefined || its.keeps) return;
    this.lets(its);
    const now = Date.now();
    its.losses = its.losses.filter((at) => now - at < REATTACH_MS);
    if (its.losses.length >= 2) return;
    its.losses.push(now);
    aside(async () => {
      for (const ms of AGAIN_MS) {
        await new Promise((goes) => { setTimeout(goes, ms); });
        if (this.over || this.all.get(id) !== its) return;
        await its.doubt;
        if (await this.whose(its) !== "ovis's" || this.over || this.all.get(id) !== its || Date.now() - now >= REATTACH_MS) return;
        if (await this.holds(id, its, now + REATTACH_MS).then(() => true, () => false)) return;
      }
    });
  };
  /** They have pressed "Cancel" in Chrome's own bar, which ends all of it: what stands open is theirs from now on, but for the empty tab. Chrome says so of each tab that is asked something. */
  private canceled(): void {
    if (this.over) return;
    // each goes beside the group, so that they stand as they stood
    const all = [...this.all.values()].reverse(), pages = all.filter(({ keeps }) => !keeps), empty = all.filter(({ keeps }) => keeps);
    this.over = true;
    for (const its of [...empty, ...pages]) this.lets(its);
    const theirs = pages.map((its) => this.gives(its));
    aside(async () => {
      for (const goes of theirs) await goes();
      for (const its of empty) await this.closes(its);
    });
  }
  private readonly moves = (id: number, { groupId, status }: { readonly groupId?: number; readonly status?: string }): void => {
    const its = this.all.get(id);
    if (!its) return;
    if (its.keeps && status === "loading" && its !== this.askedIn) its.went = true;
    if (groupId === undefined || !its.inGroup) return;
    // Chrome takes each tab of a group that moves to another window out of it, and puts it back there. Or they have taken it out
    its.doubt = chrome.tabs.get(id).then((now) => {
      if (!its.inGroup) return;
      if (now.groupId === this.group) this.window = now.windowId;
      else aside(() => this.frees(its));
    }, () => undefined);
  };
  /** That one is theirs from now on, and nothing of it is Ovis's any more, nor is what it opens. What is left to do for that is to let go of it. */
  private gives(its: Its): () => Promise<void> {
    const { tabs } = chrome, { id, keeps } = its;
    if (this.all.get(id) === its) this.all.delete(id);
    this.lets(its);
    this.ours.delete(its.target ?? "");
    this.tells();
    return async () => {
      // also of one that is only on its way here: it finds that it is theirs
      if (!keeps) await chrome.debugger.detach({ tabId: id }).catch(() => undefined);
      await this.changing;
      // they may have put it into one of their own
      await onceDropped(async () => { if ((await tabs.get(id)).groupId === this.group) await tabs.ungroup(id); }).catch(() => undefined);
    };
  }
  private frees(its: Its): Promise<void> { return this.gives(its)(); }

  /** the sites that were asked by which address they answer, and what is heard of the one that is asked now */
  private readonly asked = new Map<string, { readonly at: number; readonly from: Promise<string | undefined> }>();
  private asking: Promise<unknown> = Promise.resolve();
  /** the empty tab in which that is asked just now */
  private askedIn: Its | undefined;
  private said: (method: string, params: Params) => void = () => { /* nothing is asked */ };
  /**
   * By which address a site answers by now, as Chrome alone knows: it is asked for its icon, as Chrome does itself for each, in an empty
   * tab. What it says is thrown away before that tab has any of it.
   */
  answers(origin: string): Promise<string | undefined> {
    const before = this.asked.get(origin);
    if (before && Date.now() - before.at < ANSWERS_MS) return before.from;
    const from = this.asking.then(() => this.looks(`${origin}/favicon.ico`)).catch(() => undefined);
    this.asking = from;
    this.asked.set(origin, { at: Date.now(), from });
    return from;
  }
  /** An empty tab, in which nobody is: the one that keeps the window, or a new one where they have closed that, or gone somewhere in it. */
  private async blank(): Promise<Its> {
    const { empty: before } = this, whose = before && await this.whose(before);
    if (before && whose === "ovis's") {
      before.went = false;
      return before;
    }
    if (before && whose === "nobody's") this.goes(before.id);
    const its = this.adds(await this.made(), { keeps: true });
    if (before && whose === "theirs") {
      // the gate has it for the one that it knows
      Object.assign(its, { target: before.target, name: before.name });
      Object.assign(before, { target: undefined, name: undefined });
      await this.frees(before);
    }
    if (!this.over) return its;
    aside(() => this.closes(its));
    throw new Error(OVER);
  }
  private async looks(icon: string): Promise<string | undefined> {
    const its = await this.blank(), { id: tabId } = its, said = Promise.withResolvers<string>();
    const asks = (method: string, params: Params = {}): Promise<Params | undefined> => chrome.debugger.sendCommand({ tabId }, method, params);
    /** what goes out for that, and nothing else that may go out there */
    let own: unknown;
    this.said = (method, { requestId, request, networkId, response, redirectResponse, responseStatusCode: status }) => {
      // of an answer that leads on it is told with what goes out next
      const from = (method === "Network.requestWillBeSent" ? redirectResponse : method === "Network.responseReceived" ? response : undefined) as { url: string; remoteIPAddress?: string } | undefined;
      if (from?.url === icon && from.remoteIPAddress) said.resolve(from.remoteIPAddress);
      if (method !== "Fetch.requestPaused") return;
      const isFirst = own === undefined && (request as { url: string }).url === icon, leadsOn = Number(status) >= 300 && Number(status) < 400;
      if (isFirst) own = networkId;
      if (isFirst || leadsOn || networkId !== own) void asks("Fetch.continueRequest", { requestId }).catch(() => undefined);
      // nothing goes on from there, and what has come is made to be nothing
      else void (status === undefined ? asks("Fetch.failRequest", { requestId, errorReason: "Aborted" }) : asks("Fetch.continueResponse", { requestId, responseCode: 204, responseHeaders: [] })).catch(() => undefined);
    };
    await chrome.debugger.attach({ tabId }, "1.3");
    this.askedIn = its;
    const goes = async (): Promise<string | undefined> => {
      await Promise.all([
        asks("Network.enable"), asks("Network.setCacheDisabled", { cacheDisabled: true }), asks("Network.setBypassServiceWorker", { bypass: true }),
        asks("Fetch.enable", { patterns: ["Request", "Response"].map((requestStage) => ({ urlPattern: "*", requestStage })) }),
      ]);
      // they may have gone somewhere in it by now
      if (await addressOf(tabId) !== EMPTY) return undefined;
      await asks("Page.navigate", { url: icon });
      return inTime(said.promise, TELLS_MS);
    };
    try { return await inTime(goes(), ANSWERS_MS); } finally {
      this.said = () => { /* nothing is asked */ };
      // one that has not answered yet would come into it once nobody holds that any more
      await asks("Page.stopLoading").catch(() => undefined);
      // or in that time
      its.went ||= await addressOf(tabId).catch(() => undefined) !== EMPTY;
      this.askedIn = undefined;
      await chrome.debugger.detach({ tabId }).catch(() => undefined);
    }
  }
}
