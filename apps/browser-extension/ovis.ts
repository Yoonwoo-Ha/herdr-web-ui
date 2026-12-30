/**
 * An Ovis that this Chrome is connected to, and the way there. This goes to it by itself, again and again, for as long as it is
 * connected: that Ovis need not reach this computer, nor know where it is. What its agents ask goes to a visit (visit.ts), which stands
 * through a cut for a while, and so does the line to it.
 */
import { Answer, type ByRelay, type FromChrome, fromOvis, HEARD, type Hello, holds, LATE, proofOf, SPEAKS, written } from "../../packages/browser/bridge.ts";
import { aside, inTime, type Message } from "../../packages/browser/cdp.ts";
import { Line, watches } from "../../packages/browser/line.ts";
import { channelBinding, openClientSecureChannel, type SecureChannel, type Transport } from "../../packages/mux/relay-e2ee.ts";
import { EXTENSION_PATH } from "../../packages/protocol/browser-control.ts";
import { Stalls } from "./stalls.ts";
import type { theirTabs } from "./tabs.ts";
import type { Visit, VisitOptions } from "./visit.ts";

/** What is kept of it: the address at which its settings stand, the key by which it is known, how it calls itself, and how the person calls this computer. */
export interface Known { readonly at: string; readonly key: string; readonly name: string; readonly as: string; /** where it is reached from outside, as it has said itself */ readonly relay?: ByRelay }
type Refused = (Answer & { type: "refused" })["why"];

export interface OvisOptions {
  readonly dials: (address: string) => WebSocket;
  /** the key of this Chrome */
  readonly keys: () => Promise<{ readonly own: CryptoKey; readonly key: string }>;
  readonly about: () => Promise<Pick<Hello, "chrome" | "version" | "mac">>;
  readonly visits: (options: Pick<VisitOptions, "says" | "empties">) => Pick<Visit, "takes" | "stands" | "closes">;
  /** the tabs that the person has open there themselves */
  readonly lists: () => ReturnType<typeof theirTabs>;
  /** told as anything that is shown of it, or kept, is another */
  readonly changed: () => void;
  /** it is connected no more */
  readonly over: () => void;
  readonly waits?: Partial<typeof WAITS>;
  readonly stalls?: Stalls;
}
export const WAITS = {
  /** It has so long to let this one in. After that, and after a cut, it is tried again, the last of these again and again: a laptop may be away from home for days. */
  answers: 10_000, again: [1_000, 2_000, 5_000, 10_000, 15_000, 30_000, 60_000] as readonly number[],
  /** it is asked so often whether it is there, while pages are open and while none is: Chrome ends a worker of which nothing is heard for 30 s */
  asks: 5_000, rarely: 15_000,
  /** it has so long to say so */
  hears: 8_000,
  /** So long it has to answer by itself before the relay is asked, too; the relay is asked so often whether it is there; and so often it is looked whether it answers by itself again. */
  near: 1_500, beats: 20_000, looks: 5 * 60_000,
  /** its pages stay so long for one that is away */
  gives: 15 * 60_000,
  /** it has so long to hear that it is disconnected here */
  leaves: 2_000,
};
/** So long may a message from there be, and so much may wait here to be heard there. */
const LONGEST = 16 * 1024 * 1024, MOST = 64 * 1024 * 1024;

/** One way by which it is reached just now. */
interface Carrier { readonly isFar: boolean; readonly sends: (piece: Uint8Array<ArrayBuffer>) => void; readonly closes: () => void; /** says that it has heard that it is known there no more, and closes */ readonly goes: () => void }
/** One on which nobody has said yet who they are: what comes on it, and its end, are for whoever takes it. */
interface Way { readonly isFar: boolean; hears: (data: string | ArrayBuffer) => void; ends: () => void; readonly closes: () => void }
interface Opening { readonly way: Way; readonly opened: Promise<SecureChannel | undefined> }
/** What a relay is asked, and answers by itself (apps/relay/README.md, Keepalive). */
const PING = '{"type":"ping"}', PONG = '{"type":"pong"}';

export class Ovis {
  is: "reaching" | "here" | "away" = "reaching";
  /** it does not let this one in, for as long as one of the two is too old for the other */
  why: Refused | undefined;
  private readonly waits: typeof WAITS;
  private line: { readonly id: string; readonly line: Line<FromChrome> } | undefined;
  private carrier: Carrier | undefined;
  private watched: () => void = () => { /* it is not reached */ };
  private visit: ReturnType<OvisOptions["visits"]> | undefined;
  private gone: ReturnType<typeof setTimeout> | undefined;
  private trying = false;
  private ended = false;
  /** has the next try begin now */
  private wakes: () => void = () => { /* nothing waits */ };

  /** It is reached over the relay just now. */
  get isFar(): boolean { return this.carrier?.isFar ?? false; }

  /** looked at while a page is open here */
  private readonly stalls: Stalls;

  constructor(public known: Known, private readonly options: OvisOptions) {
    this.waits = { ...WAITS, ...options.waits };
    this.stalls = options.stalls ?? new Stalls();
  }

  private tells(is: Ovis["is"], why?: Refused): void {
    if (is === this.is && why === this.why) return;
    Object.assign(this, { is, why });
    this.options.changed();
  }

  /** Something may be otherwise than it was: it is tried now, and not a while later. */
  goes(): void {
    this.wakes();
    if (!this.trying && !this.carrier && !this.ended) aside(() => this.tries(0));
  }
  /** This computer is in another network by now. */
  moves(): void {
    if (this.carrier?.isFar) aside(() => this.nears());
    else this.goes();
  }
  private async tries(first = this.waits.again[0]!): Promise<void> {
    if (this.trying) return;
    this.trying = true;
    try {
      for (let nth = 0, ms = first; ; ms = this.waits.again[nth += 1] ?? this.waits.again.at(-1)!) {
        if (ms > 0) await inTime(new Promise<void>((wakes) => { this.wakes = wakes; }), ms).catch(() => undefined);
        if (this.ended || this.carrier) return;
        const said = await this.comes();
        // where one of the two has to be another one first it is asked again as this worker is woken
        if (said === "welcome" ? this.carrier : said !== "silent") return;
      }
    } finally { this.trying = false; }
  }

  /** The person connects it, by that secret of its offer. Over as it has let this one in, or why it has not: `silent` where nothing is heard of it. */
  async begins(secret: string): Promise<"welcome" | "silent" | Refused> {
    // whoever has it tried again meanwhile knows nothing of the secret
    this.trying = true;
    const said = await this.comes(secret);
    this.trying = false;
    if (said === "welcome") this.goes();
    return said;
  }
  /** Opens a channel to it by that address, over a relay (`isFar`) or not: none where nobody answers there who has its key. */
  private opens(address: string, isFar: boolean): Opening {
    const opened = Promise.withResolvers<SecureChannel | undefined>(), way: Way = { isFar, hears: () => undefined, ends: () => undefined, closes: () => { if (channel) channel.close(); else socket?.close(); ends(); } };
    let channel: SecureChannel | undefined, socket: WebSocket | undefined, beats: ReturnType<typeof setTimeout> | undefined;
    const ends = (): void => {
      clearTimeout(late);
      clearTimeout(beats);
      opened.resolve(undefined);
      way.ends();
    }, late = setTimeout(way.closes, this.waits.answers);
    /** The relay answers by itself, and wakes nobody for that. Chrome ends a worker that hears of nothing for 30 s. */
    let heard = true;
    const beat = (): void => {
      if (!heard) return way.closes();
      heard = false;
      socket!.send(PING);
      beats = setTimeout(beat, this.waits.beats);
    };
    const transport: Transport = {
      onmessage: null, onclose: null, onerror: null, send(data) { socket!.send(data); },
      // a page may say no others
      close(code = 1000, reason) { socket!.close(code === 1000 || code >= 3_000 ? code : 4_000, reason); },
    };
    const speaks = async (): Promise<void> => {
      const ready = Promise.withResolvers<void>();
      channel = await openClientSecureChannel(transport, { daemonPublicKeyB64: this.known.key, hybrid: true, events: { onopen: ready.resolve, onclose: () => { way.closes(); }, onmessage: (data) => { way.hears(data); } } });
      await ready.promise;
      clearTimeout(late);
      opened.resolve(channel);
    };
    try {
      socket = this.options.dials(address);
      socket.binaryType = "arraybuffer";
      socket.onclose = ({ code, reason }) => { transport.onclose?.(code, reason); way.closes(); };
      // the relay says first of all that it has taken this one in
      let isTaken = !isFar;
      socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
        heard = true;
        if (isTaken) {
          if (data !== PONG) transport.onmessage?.({ data, isBinary: typeof data !== "string" });
          return;
        }
        isTaken = true;
        // it knows whether the PC is there at all
        if (typeof data === "string" && (JSON.parse(data) as { pc_online?: boolean }).pc_online === false) return way.closes();
        beat();
        speaks().catch(way.closes);
      };
      if (!isFar) socket.onopen = () => { speaks().catch(way.closes); };
    } catch { way.closes(); }
    return { way, opened: opened.promise };
  }
  /** The first way there on which somebody answers who has its key: the one over the relay has to wait a moment for the other. */
  private async first(): Promise<{ readonly way: Way; readonly channel: SecureChannel } | undefined> {
    const { at, relay } = this.known, url = new URL(EXTENSION_PATH, at);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const near = this.opens(String(url), false);
    if (!relay) return near.opened.then((channel) => channel && { way: near.way, channel });
    if (await inTime(near.opened, this.waits.near).catch(() => undefined) === undefined) {
      const far = this.opens(`${relay.at}/v1/ws?server_id=${relay.id}&role=client&v=1`, true);
      const won = await new Promise<Opening | undefined>((is) => {
        void Promise.all([near, far].map((one) => one.opened.then((channel) => { if (channel) is(one); }))).then(() => { is(undefined); });
      });
      for (const one of [near, far]) if (one !== won) one.way.closes();
      const channel = await won?.opened;
      return won && channel && { way: won.way, channel };
    }
    const channel = await near.opened;
    return channel && { way: near.way, channel };
  }

  /** Goes there once. */
  private async comes(secret?: string): Promise<"welcome" | "silent" | Refused> {
    const found = await this.first();
    return found ? this.greets(found, secret) : "silent";
  }
  /** Says who this is, in a channel that is open, and waits for the answer. */
  private async greets({ way, channel }: { readonly way: Way; readonly channel: SecureChannel }, secret?: string): Promise<"welcome" | "silent" | Refused> {
    const { keys, about } = this.options, said = Promise.withResolvers<"welcome" | "silent" | Refused>();
    const carrier: Carrier = { isFar: way.isFar, sends: (piece) => { channel.send(piece.buffer).catch(way.closes); }, closes: way.closes, goes: () => { void channel.send(HEARD).catch(() => undefined).then(way.closes); } };
    way.ends = () => { this.cut(carrier); said.resolve("silent"); };
    way.hears = (data) => {
      if (typeof data !== "string") return this.line?.line.takes(new Uint8Array(data));
      const answer = Answer.safeParse(JSON.parse(data)).data;
      // a version that says something else by now is not spoken here. This goes first: one that is not let in closes the way with that
      said.resolve(answer?.type === "refused" ? answer.why : answer ? "welcome" : "extension");
      if (answer?.type === "welcome") this.welcome(carrier, answer);
      else if (answer) this.refused(carrier, answer.why);
    };
    const late = setTimeout(way.closes, this.waits.answers);
    try {
      const channelled = channelBinding(channel);
      if (!channelled || this.ended) way.closes();
      else {
        const makes = async () => {
          const [{ own, key }, its] = await Promise.all([keys(), about()]);
          return { key, its, proof: await proofOf(own, channelled) };
        }, made = await Promise.race([makes(), said.promise]);
        // or its time was up before that: another way that it has goes on
        if (typeof made !== "string") {
          const { key, its, proof } = made, { carrier: before, line } = this;
          // where it had another way that one is over with this, as how much was heard on it is said now
          if (before) {
            this.loses();
            before.closes();
          }
          await channel.send(JSON.stringify({ type: "hello", speaks: [...SPEAKS], key, proof, ...secret !== undefined && { secret }, name: this.known.as, ...its, ...line && { line: { id: line.id, heard: line.line.heard } } } satisfies Hello));
        }
      }
    } catch { way.closes(); }
    return said.promise.finally(() => { clearTimeout(late); });
  }
  /** It is reached over the relay: whether it is by itself again, as this computer is home again, is looked at now and then, and as the network is another one. */
  private async nears(): Promise<void> {
    clearTimeout(this.looks);
    if (!this.carrier?.isFar || this.trying) return;
    this.trying = true;
    try {
      const { at } = this.known, url = new URL(EXTENSION_PATH, at);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const { way, opened } = this.opens(String(url), false), channel = await opened;
      if (channel && this.carrier?.isFar) await this.greets({ way, channel });
      else way.closes();
    } finally {
      this.trying = false;
      if (this.carrier?.isFar) this.looks = setTimeout(() => { aside(() => this.nears()); }, this.waits.looks);
      // it may have had neither for a moment
      else this.goes();
    }
  }
  private looks: ReturnType<typeof setTimeout> | undefined;

  /** It has let this one in. */
  private welcome(carrier: Carrier, { name, line: { id, heard }, relay = this.known.relay }: Answer & { type: "welcome" }): void {
    if (this.ended) return carrier.closes();
    clearTimeout(this.gone);
    if (this.line?.id !== id || !this.line.line.fits(heard)) {
      // it knows nothing of those pages any more
      aside(() => this.closes());
      this.line = { id, line: this.lines() };
    }
    const { line } = this.line;
    this.carrier = carrier;
    if (!line.goes(carrier.sends, heard)) return this.fails(line);
    // the relay is asked by itself (`beat`), and the PC only for the sake of a page
    this.watched = watches(line, () => this.visit ? this.waits.asks : carrier.isFar ? this.waits.looks : this.waits.rarely, carrier.closes, this.waits.hears);
    clearTimeout(this.looks);
    if (carrier.isFar) this.looks = setTimeout(() => { aside(() => this.nears()); }, this.waits.looks);
    if (name !== this.known.name || relay?.at !== this.known.relay?.at || relay?.id !== this.known.relay?.id) this.known = { ...this.known, name, ...relay && { relay } };
    this.tells("here");
    this.options.changed();
  }
  private refused(carrier: Carrier, why: Refused): void {
    if (why !== "unknown") {
      this.tells("away", why);
      return carrier.closes();
    }
    // it is no way to it from now on, and closes by itself
    if (carrier === this.carrier) {
      this.carrier = undefined;
      this.watched();
      this.line?.line.cut();
    }
    this.ends();
    carrier.goes();
  }
  private cut(carrier: Carrier): void {
    if (carrier !== this.carrier) return;
    this.loses();
    if (!this.ended) aside(() => this.tries());
  }
  /** It is not reached any more. The pages stand as they stood, for a while. */
  private loses(): void {
    this.carrier = undefined;
    this.watched();
    this.line?.line.cut();
    if (this.ended) return;
    this.tells("away");
    clearTimeout(this.gone);
    if (this.visit) this.gone = setTimeout(() => { aside(() => this.closes()); }, this.waits.gives);
  }

  private lines(): Line<FromChrome> {
    const line = new Line<FromChrome>({
      longest: LONGEST, most: MOST, hears: (text) => { this.heard(text); }, fails: (why) => { console.warn(`The line to Ovis is over: ${why}`); this.fails(line); },
      // pictures alone: it asks for another one
      lost: () => undefined,
    });
    return line;
  }
  private fails(line: Line<FromChrome>): void {
    if (this.line?.line !== line) return;
    aside(() => this.closes());
    this.line = undefined;
    this.carrier?.closes();
  }
  private says(said: FromChrome): void {
    const line = this.line?.line, isPicture = "cdp" in said && said.cdp.method === "Page.screencastFrame";
    if (line && (line.carried || !isPicture)) line.says(said, written(said), !isPicture);
  }
  private heard(text: string): void {
    const said = fromOvis(text);
    if (!said) return;
    if ("closes" in said) return aside(() => this.closes().then(() => { this.says({ closed: said.closes }); }));
    const { cdp } = said;
    // for that no window is opened here
    if (cdp.method === "Target.getTargets" && cdp.sessionId === undefined && cdp.id !== undefined) return this.lists(cdp.id);
    if (cdp.id !== undefined && !holds(cdp.method) && this.stalls.doubts(cdp.id, cdp.sure)) return this.says({ cdp: { id: cdp.id, error: { code: LATE, message: "this extension has stood still since", data: this.stalls.nth } } });
    if (cdp.sure === false) return;
    // nothing but a page that is wanted opens a window here
    if (!this.visit && cdp.method !== "Target.createTarget") return cdp.id === undefined ? undefined : this.says({ cdp: { id: cdp.id, error: { message: "no page is open there" } } });
    (this.visit ??= this.visits()).takes(cdp);
  }
  private visits(): NonNullable<Ovis["visit"]> {
    // what Ovis has asked is known by numbers of that line alone
    const { line } = this, visit = this.options.visits({
      says: (message) => { if (this.line === line) this.says({ cdp: message }); },
      empties: (byPerson) => {
        // that is told of one that is closed as `closed`
        if (this.visit !== visit) return;
        this.says({ empties: byPerson });
        if (!visit.stands()) aside(() => this.closes());
      },
    });
    this.stalls.begins();
    this.options.changed();
    return visit;
  }
  /** Says which tabs they have open, to whoever they have let in there: that Ovis keeps to itself who that is. */
  private lists(id: number): void {
    // one that has started anew has asked for nothing yet
    const { line } = this, says = (reply: Pick<Message, "result" | "error">): void => { if (this.line === line) this.says({ cdp: { id, ...reply } }); };
    aside(() => this.options.lists().then((targetInfos) => { says({ result: { targetInfos } }); }, (error: unknown) => { says({ error: { message: error instanceof Error ? error.message : String(error) } }); }));
  }
  /** Closes all that stands open there for it. Over once all of it is closed, whoever has asked for that. */
  private closes(): Promise<void> {
    const { visit } = this;
    clearTimeout(this.gone);
    this.stalls.ends();
    this.visit = undefined;
    if (visit) this.closing = Promise.all([this.closing, visit.closes()]).then(() => undefined);
    return this.closing;
  }
  private closing: Promise<void> = Promise.resolve();

  /** The person ends what its agents do here. */
  async stops(): Promise<void> {
    if (!this.visit) return;
    this.says({ empties: true });
    await this.closes();
  }
  /** The person disconnects it here. It hears that, if it is reached. */
  async leaves(): Promise<void> {
    if (this.carrier) {
      this.says({ leaves: true });
      const over = Promise.withResolvers<void>(), { closes } = this.carrier;
      this.left = over.resolve;
      await inTime(over.promise, this.waits.leaves).catch(closes);
    }
    this.ends();
  }
  private left: () => void = () => { /* nobody waits for that */ };
  /** It is connected no more, or another one has taken its place here. */
  ends(): void {
    if (this.ended) return;
    this.ended = true;
    aside(() => this.closes());
    clearTimeout(this.looks);
    this.wakes();
    this.carrier?.closes();
    this.options.over();
    this.left();
  }
}
