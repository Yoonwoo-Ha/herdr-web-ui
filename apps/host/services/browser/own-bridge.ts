/**
 * Ovis's own extension in a person's Chrome, as this PC has it (packages/browser/bridge.ts). It comes here by itself from wherever that
 * Chrome is, and stays for as long as that is open. The gate to that Chrome stands in the extension: here is no more than the way to it.
 *
 * Whoever comes is nobody until they have shown a key that a person has let in here, or the secret of an offer that one has asked for
 * just now. What they get by that is no right to this PC: agents may open pages there, once their person has said yes to it.
 */
import { timingSafeEqual } from "node:crypto";
import * as z from "zod/mini";
import type { OpenTab } from "../../../../packages/protocol/browser-control.ts";
import type { OwnChrome } from "../../../../packages/wire/v1.ts";
import { agreed, type Answer, type ByRelay, codeOf, fromChrome, type FromOvis, HEARD, Hello, holds, LATE, type Offer, offered, proves, written } from "../../../../packages/browser/bridge.ts";
import { Line, watches } from "../../../../packages/browser/line.ts";
import { toBase64Url } from "../../../../packages/crypto/base64url.ts";
import { channelBinding, importPublicKey, importSecretKey, openDaemonSecureChannel, type SecureChannel, type Transport } from "../../../../packages/mux/relay-e2ee.ts";
import type { RelayIdentity } from "../../relay/identity.ts";
import { pcSuites } from "../../relay/suites.ts";
import { aside, CALL_WAIT_MS, inTime, type Message } from "./chrome-cdp.ts";
import type { OpenPage } from "./controlled-page.ts";
import { type OwnBrowser, ownBrowser } from "./own-browser.ts";
import { type ChromeOptions, NoChrome, WAITS, type Why } from "./own-chrome.ts";

/** One that comes has so long to say who it is, and so many may be about to at a time. */
const PROVES_MS = 10_000, MOST_COMING = 8, MOST_FROM_ONE = 3;
/** An offer is good for so long. */
export const OFFER_MS = 10 * 60_000;
export const BRIDGE_WAITS = {
  ...WAITS,
  /** a page waits so long for a Chrome that has gone just now, as with a laptop that changes its network */
  back: 3_000,
  /** it is asked so often whether it is there while no page is, and has so long to say so */
  rarely: 20_000, hears: 8_000,
};
/** So long may a message from there be, as a picture of a whole page, and so much may wait here to be heard there. */
const LONGEST = 64 * 1024 * 1024, MOST = 16 * 1024 * 1024;

/** What is kept of one, for as long as it is connected. Its key is no secret: nobody can come by that without the other half, which never leaves that Chrome. */
export const KeptBridged = z.object({ id: z.string(), name: z.string(), extension: z.string(), mac: z.boolean() });
export type KeptBridged = z.infer<typeof KeptBridged>;

/** One way by which the extension is here just now. */
interface Carrier {
  readonly sends: (piece: Uint8Array<ArrayBuffer>) => void;
  /** Says that first of all, or at the end that it is not known here any more. */
  readonly answers: (answer: Answer) => Promise<void>;
  readonly closes: () => void;
}

const AWAY = { code: -32_000, message: "the person's own Chrome is not reached just now" };

/** The gate, as whoever drives the pages has it here (own-browser.ts). It stands in that Chrome, and what they ask goes there. */
export class FarGate {
  /** the pages that they know of, by their targets, each with its session */
  private readonly tabs = new Map<string, string>();
  /** What they wait for, by its number on the line. One that opened a page only after they had given it up has nobody. */
  private readonly asked = new Map<number, { readonly id: number; readonly method: string; readonly message: Message; readonly late?: ReturnType<typeof setTimeout> | undefined }>();
  /** what each page was asked to show, by its session: the last picture may be lost on the way */
  private readonly shown = new Map<string, Message>();

  /** `next`: another number for each thing asked there, whichever pages it is of. */
  constructor(private readonly line: Line<FromOvis>, private readonly next: () => number, private readonly says: (message: Message) => void) {}

  private tells(message: Message, holds: boolean): void { this.line.says({ cdp: message }, written({ cdp: message }), holds); }
  /** Nobody waits for that any more: it is not said again where the extension comes to it late. */
  forgets(id: number): void {
    for (const [number, its] of this.asked) if (its.id === id) {
      clearTimeout(its.late);
      this.asked.delete(number);
    }
  }

  takes(message: Message): void {
    const { id, method = "", params = {}, sessionId } = message, isHeld = holds(method), { carried } = this.line, number = this.next();
    if (method === "Page.startScreencast") this.shown.set(sessionId ?? "", message);
    if (id !== undefined) this.asked.set(number, { id, method, message, late: method === "Target.createTarget" ? setTimeout(() => { this.answers(number, { error: AWAY }); }, CALL_WAIT_MS) : undefined });
    if (!carried && !isHeld) return this.answers(number, { error: AWAY });
    this.tells({ ...message, id: number }, isHeld);
    if (carried) return;
    this.answers(number, { result: {} });
    if (method === "Target.closeTarget") this.ends(params["targetId"] as string);
  }
  private answers(number: number, reply: Pick<Message, "result" | "error">): void {
    const its = this.asked.get(number);
    if (!its) return;
    this.asked.delete(number);
    clearTimeout(its.late);
    this.says({ id: its.id, ...reply });
  }
  /** That was never heard there, and nobody does it any more. */
  lost({ id = -1, sure }: Message): void {
    this.answers(id, { error: AWAY });
    if (sure !== undefined) this.unwanted(id);
  }
  /** What comes after a late one waits there until that is known. */
  private unwanted(id: number): void { this.tells({ id, sure: false }, true); }

  /** The gate says something there. */
  hears({ id, method, params = {}, result, error, sessionId }: Message): void {
    if (id !== undefined) {
      if (error?.code === LATE) {
        const late = this.asked.get(id);
        return late ? this.tells({ ...late.message, id, sure: error.data as number }, false) : this.unwanted(id);
      }
      const { targetId, sessionId: its } = result ?? {};
      if (typeof targetId === "string" && typeof its === "string") {
        if (!this.asked.has(id)) return this.tells({ method: "Target.closeTarget", params: { targetId } }, true);
        this.tabs.set(targetId, its);
      }
      return this.answers(id, error ? { error } : { result: result ?? {} });
    }
    if (method === "Target.targetDestroyed" && sessionId === undefined) return this.ends(params["targetId"] as string, params);
    if (method === "Target.attachedToTarget" && sessionId === undefined) this.tabs.set((params["targetInfo"] as { targetId: string }).targetId, params["sessionId"] as string);
    this.says({ ...method !== undefined && { method }, params, ...sessionId !== undefined && { sessionId } });
  }
  private ends(targetId: string, params: Record<string, unknown> = { targetId }): void {
    const session = this.tabs.get(targetId);
    if (session === undefined) return;
    this.tabs.delete(targetId);
    this.shown.delete(session);
    this.says({ method: "Target.targetDestroyed", params });
  }

  /** The line goes on: pictures of before may be lost, and no new one comes where nothing changes. */
  goesOn(): void { for (const message of this.shown.values()) this.tells({ ...message, id: this.next() }, false); }
  /** A page is open there, or on its way. */
  has(): boolean { return this.tabs.size > 0 || [...this.asked.values()].some(({ method }) => method === "Target.createTarget"); }
  /** Its pages are over, for all that anybody here hears of them. */
  gives(): void {
    for (const number of [...this.asked.keys()]) this.answers(number, { error: AWAY });
    for (const targetId of [...this.tabs.keys()]) this.ends(targetId);
  }
}

export interface BridgedOptions extends Pick<ChromeOptions, "changed" | "ended" | "awaited"> {
  readonly waits?: Partial<typeof BRIDGE_WAITS> | undefined;
  /** they have disconnected it there */
  readonly leaves: () => void;
}

/** A Chrome of the person's own that Ovis's extension brings here. It has the face of one that this PC goes to (PersonsChrome). */
export class BridgedChrome {
  readonly id: string;
  /** by its key it is known, wherever it comes from */
  readonly key: string;
  /** nobody goes there */
  readonly at = "";
  readonly browser = "chrome";
  readonly called = undefined;
  readonly connected = true;
  name: string;
  onMac: boolean;
  is: OwnChrome["is"] = "away";
  why: Why | undefined;
  private readonly waits: typeof BRIDGE_WAITS;
  private line: { readonly id: string; readonly line: Line<FromOvis> } | undefined;
  private carrier: Carrier | undefined;
  private watched: () => void = () => { /* it is not here */ };
  private serial = 0;
  /** the pages that are open there, and those of before that are being closed */
  private own: OwnBrowser<FarGate> | undefined;
  private leaving: { readonly own: OwnBrowser<FarGate>; /** the number by which that was asked */ readonly nth: number; readonly done: () => void; readonly over: Promise<void> } | undefined;
  private rest: ReturnType<typeof setTimeout> | undefined;
  private gone: ReturnType<typeof setTimeout> | undefined;
  /** pages that are to be opened wait for it */
  private awaited: ReturnType<typeof Promise.withResolvers<void>> | undefined;

  constructor({ id, name, extension, mac }: KeptBridged, private readonly options: BridgedOptions) {
    this.id = id;
    this.key = extension;
    this.name = name;
    this.onMac = mac;
    this.waits = { ...BRIDGE_WAITS, ...options.waits };
  }
  kept(): KeptBridged { return { id: this.id, name: this.name, extension: this.key, mac: this.onMac }; }

  private tells(is: OwnChrome["is"]): void {
    this.why = undefined;
    if (is === this.is) return;
    this.is = is;
    this.options.changed();
  }

  /** The extension is here, by that carrier alone from now on. */
  comes({ name, mac, line: had }: Hello, carrier: Carrier, speaks: number, pc: { readonly name: string; readonly relay?: ByRelay | undefined }): void {
    const before = this.carrier;
    this.carrier = undefined;
    before?.closes();
    this.watched();
    clearTimeout(this.gone);
    const goesOn = this.line !== undefined && had?.id === this.line.id && this.line.line.fits(had.heard);
    if (!goesOn) this.over();
    const { id, line } = this.line ??= { id: crypto.randomUUID(), line: this.lines() };
    this.carrier = carrier;
    void carrier.answers({ type: "welcome", speaks, name: pc.name, line: { id, heard: line.heard }, ...pc.relay && { relay: pc.relay } });
    line.goes(carrier.sends, goesOn ? had!.heard : 0);
    this.watched = watches(line, () => this.own ? this.waits.asks : this.waits.rarely, carrier.closes, this.waits.hears);
    this.own?.gate.goesOn();
    if (this.name !== name || this.onMac !== mac) {
      Object.assign(this, { name, onMac: mac });
      this.options.changed();
    }
    this.tells("ready");
    this.awaited?.resolve();
    this.awaited = undefined;
  }
  /** Something has come by that carrier. */
  hears(carrier: Carrier, piece: Uint8Array): void { if (carrier === this.carrier) this.line?.line.takes(piece); }
  /** It has heard by that carrier that it is connected no more. */
  knows(carrier: Carrier): void { if (carrier === this.carrier) this.heardThat?.(true); }
  /** That carrier is gone. The pages stand as they stood there, and wait for the next one. */
  cut(carrier: Carrier): void {
    if (carrier !== this.carrier) return;
    this.carrier = undefined;
    this.watched();
    this.line?.line.cut();
    this.tells("away");
    this.gone = setTimeout(() => { aside(() => this.lets()); }, this.waits.gives);
    this.gone.unref();
  }

  private lines(): Line<FromOvis> {
    const line = new Line<FromOvis>({
      longest: LONGEST, most: MOST, hears: (text) => { this.heard(text); },
      lost: (said) => { if ("cdp" in said) for (const its of [this.leaving?.own, this.own]) its?.gate.lost(said.cdp); },
      fails: (why) => {
        if (this.line?.line !== line) return;
        console.warn(`The line to the person's own Chrome is over: ${why}`);
        this.over();
        this.carrier?.closes();
      },
    });
    return line;
  }
  private heard(text: string): void {
    const said = fromChrome(text);
    // one that is newer may say more
    if (!said) return;
    if ("cdp" in said) (this.leaving?.own ?? this.own)?.gate.hears(said.cdp);
    else if ("closed" in said) { if (said.closed === this.leaving?.nth) this.leaving.done(); }
    else if ("leaves" in said) this.options.leaves();
    else this.rests(said.empties);
  }
  /** That line is over, and its pages with it. Nobody could hear why: whoever sits there may have closed them. */
  private over(): void {
    const { own, leaving, line } = this, had = own?.gate.has() ?? false;
    this.line = undefined;
    this.own = undefined;
    this.why = "closed";
    line?.line.cut();
    leaving?.done();
    own?.gate.gives();
    if (had) this.options.ended(line?.line.last);
  }

  /** Has that asked of it, once it is here. */
  private async reaches<T>(asks: (own: OwnBrowser<FarGate>) => Promise<T>): Promise<T> {
    await this.leaving?.over;
    if (!this.carrier) await inTime((this.awaited ??= Promise.withResolvers<void>()).promise, this.waits.back).catch(() => { throw new NoChrome("closed"); });
    const { line } = this;
    if (!line) throw new NoChrome("closed");
    clearTimeout(this.rest);
    this.own ??= ownBrowser({ mac: this.onMac, gate: (says) => new FarGate(line.line, () => this.serial += 1, says) });
    try { return await asks(this.own); } finally { this.rests(); }
  }
  readonly openPage: OpenPage = (events, options) => this.reaches((own) => own.openPage(events, options));
  /** The tabs that its person has open there themselves. */
  tabs(): Promise<OpenTab[]> { return this.reaches((own) => own.tabs()); }

  /** No page may be open there any more: its window goes too then, in a while where an agent may want another one. `byPerson`: whoever sits there has ended it. */
  rests(byPerson = false): void {
    clearTimeout(this.rest);
    if (byPerson) this.options.ended();
    // what is just being opened there comes to nothing with that, too
    if (!this.own || (this.own.gate.has() && !byPerson)) return;
    const lets = (): void => { aside(() => this.lets()); };
    if (byPerson || !this.options.awaited()) lets();
    else this.rest = setTimeout(lets, this.waits.rests);
    this.rest?.unref();
  }
  /** Closes all of Ovis's there. It stays connected. */
  lets(): Promise<void> {
    clearTimeout(this.rest);
    const { own, line, carrier } = this;
    this.own = undefined;
    if (!own || !line) return this.leaving?.over ?? Promise.resolve();
    const nth = this.serial += 1;
    line.line.says({ closes: nth }, written({ closes: nth }), true);
    if (!carrier) {
      own.gate.gives();
      return Promise.resolve();
    }
    const { promise, resolve: done } = Promise.withResolvers<void>();
    const leaving = this.leaving = {
      own, nth, done,
      over: inTime(promise, this.waits.closes).catch(() => undefined).then(() => {
        own.gate.gives();
        if (this.leaving === leaving) this.leaving = undefined;
      }),
    };
    return leaving.over;
  }
  /** The person ends it: it hears that now, or as it comes the next time. Says whether it has. */
  async forgets(): Promise<boolean> {
    await this.lets();
    const { carrier } = this;
    if (!carrier) return false;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    this.heardThat = resolve;
    void carrier.answers({ type: "refused", why: "unknown" });
    const heard = await inTime(promise, this.waits.closes).catch(() => false);
    carrier.closes();
    return heard;
  }
  private heardThat: ((is: true) => void) | undefined;

  /** It comes by itself. */
  async connects(): Promise<void> { /* nobody goes there */ }
  async looks(): Promise<void> { /* nor looks whether it is there */ }
}

export interface BridgeOptions {
  /** this Ovis, as its relay and each of its devices know it, and how its PC is called */
  readonly identity: () => RelayIdentity;
  readonly name: () => string;
  /** where this PC is reached from outside, if it is */
  readonly relay?: (() => ByRelay | undefined) | undefined;
  /** the one that is connected by that key */
  readonly knows: (key: string) => BridgedChrome | undefined;
  /** the one with that key is told that it is not known here: what this answers is called once it has heard that */
  readonly tells: (key: string) => () => void;
  /** connects another one, which has come by the offer of that `id`, in place of the one that was by that key */
  readonly adds: (kept: KeptBridged) => BridgedChrome;
}

/** Whoever has come: what the server's socket is to go to, as the core has it (core/connections.ts, SocketOwner). */
export interface Comer {
  readonly stranger: true;
  bind(client: { send(raw: string | Uint8Array): number; close(code?: number, reason?: string): void }): void;
  message(raw: string | Buffer): void;
  close(code?: number, reason?: string): void;
}

/** Whoever has an open channel here: what they say in it, and that it is over. */
export interface Talk { hears(data: string | ArrayBuffer): void; ends(): void }

/** Whoever comes, and what is offered to them. */
export class Bridge {
  private offer: { readonly id: string; readonly secret: string; readonly over: ReturnType<typeof setTimeout> } | undefined;
  /** those that have not said yet who they are, the first one first, each with the address that it comes from at home: one from outside has none */
  private readonly coming = new Map<() => void, string | undefined>();
  private stopped = false;

  constructor(private readonly options: BridgeOptions) {}
  /** This PC's, as long as one may be there (bridge.ts). */
  private name(): string { return this.options.name().slice(0, 60); }

  /** Offers this Ovis to a Chrome that its person connects now, for a while. Another one before this is over with that. */
  async offers(): Promise<{ readonly id: string; readonly hash: string; readonly code: string }> {
    const id = crypto.randomUUID(), secret = toBase64Url(crypto.getRandomValues(new Uint8Array(16))), offer: Offer = { v: 1, key: this.options.identity().public_key, secret, name: this.name() };
    this.withdraws();
    this.offer = { id, secret, over: setTimeout(() => { this.withdraws(id); }, OFFER_MS) };
    this.offer.over.unref();
    return { id, hash: offered(offer), code: await codeOf(offer) };
  }
  /** That offer is over, or whichever there is. */
  withdraws(id = this.offer?.id): boolean {
    if (!this.offer || this.offer.id !== id) return false;
    clearTimeout(this.offer.over);
    this.offer = undefined;
    return true;
  }
  /** This server stops: nobody is let in any more. */
  stops(): void {
    this.stopped = true;
    this.withdraws();
    for (const leaves of [...this.coming.keys()]) leaves();
  }

  /** Whether anybody may come now at all. `known`: one that is connected may. */
  private isOpen(known: boolean): boolean { return !this.stopped && (known || this.offer !== undefined); }
  /** One more has come, and has not said who it is: `leaves` ends that where it takes too long, or as too many wait. The function returned is told once it is let in, or gone. */
  private waits(leaves: () => void, from: string | undefined): () => void {
    // whoever has waited for longest gives way: of one address, so that nobody takes the place of the others, and of all. Those from outside take none of those at home
    const all = [...this.coming].flatMap(([goes, one]) => (one === undefined) === (from === undefined) ? [goes] : []), same = from === undefined ? [] : all.filter((goes) => this.coming.get(goes) === from);
    const [first] = same.length >= MOST_FROM_ONE ? same : all.length >= MOST_COMING ? all : [];
    first?.();
    const over = (): void => {
      this.coming.delete(goes);
      clearTimeout(late);
    }, goes = (): void => {
      over();
      leaves();
    }, late = setTimeout(goes, PROVES_MS);
    this.coming.set(goes, from);
    return over;
  }

  /**
   * Somebody has an open channel with this PC, wherever that goes, and is nobody still. `known`: one may come that is connected already;
   * `isIn` is told once it is let in. `from`: the address at home that they come from. Without one they come from outside, where an offer
   * is not for anybody: a Chrome is connected in the person's own network, and comes back from wherever it is.
   */
  talks(channel: Pick<SecureChannel, "send" | "close" | "isOpen">, known: boolean, from?: string, isIn: () => void = () => undefined): Talk | undefined {
    const isFar = from === undefined;
    if (!(isFar ? known && !this.stopped : this.isOpen(known))) return undefined;
    let chrome: BridgedChrome | undefined, /** it is told that it is not known, and says that it has heard so */ hasHeard: (() => void) | undefined, greeted = false, gone = false;
    const leaves = (): void => {
      over();
      gone = true;
      if (channel.isOpen()) channel.close(1008, "not let in");
    }, over = this.waits(leaves, from), carrier: Carrier = {
      sends: (piece) => { channel.send(piece.buffer).catch(carrier.closes); },
      answers: (answer) => channel.send(JSON.stringify(answer)).catch(carrier.closes),
      // one that says nothing any more does not say either that it is gone
      closes: () => { channel.close(1000, "over"); chrome?.cut(carrier); },
    };
    return {
      hears: (data) => {
        if (data === HEARD && hasHeard) {
          hasHeard();
          return leaves();
        }
        if (chrome) return typeof data !== "string" ? chrome.hears(carrier, new Uint8Array(data)) : data === HEARD ? chrome.knows(carrier) : undefined;
        // it says who it is, once, and waits for the answer
        if (greeted || typeof data !== "string") return leaves();
        greeted = true;
        aside(async () => {
          const its = await this.lets(channel as SecureChannel, data, () => !gone, isFar).catch(() => undefined);
          if (gone) return;
          if (!its) return leaves();
          if ("why" in its) {
            // it is waited for until it has heard that, as long as for one that says nothing
            if (its.why === "unknown") hasHeard = this.options.tells(its.key);
            return void carrier.answers({ type: "refused", why: its.why }).then(() => { if (!hasHeard) leaves(); });
          }
          over();
          chrome = its.chrome;
          isIn();
          chrome.comes(its.hello, carrier, its.speaks, { name: this.name(), relay: this.options.relay?.() });
        });
      },
      ends: () => {
        over();
        gone = true;
        chrome?.cut(carrier);
      },
    };
  }

  /** Whoever has just come to the door, from that address: what the server's socket is to go to. `known`: somebody may be about to come at all. */
  comes(known: boolean, from: string): Comer | undefined {
    if (!this.isOpen(known)) return undefined;
    let talk: Talk | undefined, isOver = false, ends: (code?: number, reason?: string) => void = () => { /* it is not there yet */ };
    const early: (string | ArrayBuffer)[] = [], transport: Transport = { onmessage: null, onclose: null, onerror: null, send() { /* it is not there yet */ }, close: (code, reason) => { ends(code, reason); } };
    const leaves = (): void => {
      isOver = true;
      ends(1008, "not let in");
    }, opened = this.waits(leaves, from);
    return {
      stranger: true,
      bind: (client) => {
        ends = (code, reason) => { client.close(code, reason); };
        // it had to give way before it was here
        if (isOver) return ends(1008, "not let in");
        transport.send = (data) => { if (client.send(typeof data === "string" ? data : new Uint8Array(data)) === 0) ends(1011, "it does not go through"); };
        // a key that cannot be read lets nobody in, and is no end of this server
        const opens = async (): Promise<void> => {
          const { public_key, secret_key } = this.options.identity(), channel = await openDaemonSecureChannel(transport, {
            daemonKeyPair: { publicKey: importPublicKey(public_key), secretKey: importSecretKey(secret_key) }, suites: () => pcSuites(),
            events: { onmessage: (data) => { if (talk) talk.hears(data); else early.push(data); }, onclose: () => { talk?.ends(); } },
          });
          opened();
          // it had to give way, or has gone, as that was opened
          if (isOver) return channel.close(1008, "not let in");
          talk = this.talks(channel, known, from);
          if (!talk) return leaves();
          for (const data of early.splice(0)) talk.hears(data);
        };
        opens().catch(() => { opened(); leaves(); });
      },
      message: (raw) => { transport.onmessage?.({ data: typeof raw === "string" ? raw : new Uint8Array(raw).buffer, isBinary: typeof raw !== "string" }); },
      close: (code = 1006, reason = "") => {
        ends = () => { /* it is gone */ };
        isOver = true;
        opened();
        talk?.ends();
        transport.onclose?.(code, reason);
      },
    };
  }

  /** Who that is, or why it is not let in. Nothing is said to one that does not prove its key, and nothing is changed for one that is gone by then. */
  private async lets(channel: SecureChannel, text: string, isHere: () => boolean, isFar: boolean): Promise<{ readonly chrome: BridgedChrome; readonly hello: Hello; readonly speaks: number } | { readonly why: (Answer & { type: "refused" })["why"]; readonly key: string } | undefined> {
    const said = Hello.safeParse(JSON.parse(text)).data, at = channelBinding(channel);
    if (!said || !at || !await proves(said, at) || !isHere()) return undefined;
    const speaks = agreed(said.speaks), hello = { ...said, name: said.name.trim() || "Chrome" }, { key, secret, name, mac } = hello;
    if (typeof speaks === "string") return { why: speaks, key };
    const known = this.options.knows(key), { offer } = this;
    if (secret !== undefined && offer && !isFar && timingSafeEqual(Buffer.from(secret), Buffer.from(offer.secret))) {
      this.withdraws();
      return { chrome: this.options.adds({ id: offer.id, name, extension: key, mac }), hello, speaks };
    }
    return known ? { chrome: known, hello, speaks } : { why: secret === undefined ? "unknown" : "late", key };
  }
}
