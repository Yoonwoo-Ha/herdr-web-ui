/**
 * An Ovis that this Chrome is connected to, and the way there. This goes to it by itself, again and again, for as long as it is
 * connected: that Ovis need not reach this computer, nor know where it is. What its agents ask goes to a visit (visit.ts), which stands
 * through a cut for a while, and so does the line to it.
 */
import { Answer, type FromChrome, fromOvis, HEARD, type Hello, proofOf, SPEAKS, written } from "../../packages/browser/bridge.ts";
import { aside, inTime } from "../../packages/browser/cdp.ts";
import { Line, watches } from "../../packages/browser/line.ts";
import { channelBinding, openClientSecureChannel, type SecureChannel, type Transport } from "../../packages/mux/relay-e2ee.ts";
import { EXTENSION_PATH } from "../../packages/protocol/browser-control.ts";
import type { Visit, VisitOptions } from "./visit.ts";

/** What is kept of it: the address at which its settings stand, the key by which it is known, how it calls itself, and how the person calls this computer. */
export interface Known { readonly at: string; readonly key: string; readonly name: string; readonly as: string }
type Refused = (Answer & { type: "refused" })["why"];

export interface OvisOptions {
  readonly dials: (address: string) => WebSocket;
  /** the key of this Chrome */
  readonly keys: () => Promise<{ readonly own: CryptoKey; readonly key: string }>;
  readonly about: () => Promise<Pick<Hello, "chrome" | "version" | "mac">>;
  readonly visits: (options: Pick<VisitOptions, "says" | "empties">) => Pick<Visit, "takes" | "stands" | "closes">;
  /** told as anything that is shown of it, or kept, is another */
  readonly changed: () => void;
  /** it is connected no more */
  readonly over: () => void;
  readonly waits?: Partial<typeof WAITS>;
}
export const WAITS = {
  /** It has so long to let this one in. After that, and after a cut, it is tried again, the last of these again and again: a laptop may be away from home for days. */
  answers: 10_000, again: [1_000, 2_000, 5_000, 10_000, 15_000, 30_000, 60_000] as readonly number[],
  /** it is asked so often whether it is there, while pages are open and while none is: Chrome ends a worker of which nothing is heard for 30 s */
  asks: 5_000, rarely: 15_000,
  /** it has so long to say so */
  hears: 8_000,
  /** its pages stay so long for one that is away */
  gives: 15 * 60_000,
  /** it has so long to hear that it is disconnected here */
  leaves: 2_000,
};
/** So long may a message from there be, and so much may wait here to be heard there. */
const LONGEST = 16 * 1024 * 1024, MOST = 64 * 1024 * 1024;

/** One way by which it is reached just now. */
interface Carrier { readonly sends: (piece: Uint8Array<ArrayBuffer>) => void; readonly closes: () => void; /** says that it has heard that it is known there no more, and closes */ readonly goes: () => void }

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

  constructor(public known: Known, private readonly options: OvisOptions) { this.waits = { ...WAITS, ...options.waits }; }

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
  /** Goes there once. */
  private async comes(secret?: string): Promise<"welcome" | "silent" | Refused> {
    const { at, key: daemonPublicKeyB64, as: name } = this.known, { dials, keys, about } = this.options, url = new URL(EXTENSION_PATH, at);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const said = Promise.withResolvers<"welcome" | "silent" | Refused>();
    let channel: SecureChannel | undefined, socket: WebSocket | undefined;
    const carrier: Carrier = {
      sends: (piece) => { channel!.send(piece.buffer).catch(carrier.closes); },
      closes: () => { if (channel) channel.close(); else socket?.close(); this.cut(carrier); said.resolve("silent"); },
      goes: () => { void channel!.send(HEARD).catch(() => undefined).then(carrier.closes); },
    };
    const late = setTimeout(carrier.closes, this.waits.answers);
    try {
      socket = dials(String(url));
      const transport: Transport = {
        onmessage: null, onclose: null, onerror: null, send(data) { socket!.send(data); },
        // a page may say no others
        close(code = 1000, reason) { socket!.close(code === 1000 || code >= 3_000 ? code : 4_000, reason); },
      };
      socket.binaryType = "arraybuffer";
      socket.onclose = ({ code, reason }) => { transport.onclose?.(code, reason); carrier.closes(); };
      socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => { transport.onmessage?.({ data, isBinary: typeof data !== "string" }); };
      await Promise.race([new Promise((opens) => { socket!.onopen = opens; }), said.promise]);
      const ready = Promise.withResolvers<void>();
      channel = await openClientSecureChannel(transport, {
        daemonPublicKeyB64, hybrid: true,
        events: {
          onopen: ready.resolve, onclose: carrier.closes,
          onmessage: (data) => {
            if (typeof data !== "string") return this.line?.line.takes(new Uint8Array(data));
            const answer = Answer.safeParse(JSON.parse(data)).data;
            // a version that says something else by now is not spoken here. This goes first: one that is not let in closes the way with that
            said.resolve(answer?.type === "refused" ? answer.why : answer ? "welcome" : "extension");
            if (answer?.type === "welcome") this.welcome(carrier, answer);
            else if (answer) this.refused(carrier, answer.why);
          },
        },
      });
      await Promise.race([ready.promise, said.promise]);
      const channelled = channelBinding(channel);
      if (channelled) {
        const known = await Promise.race([Promise.all([keys(), about()]), said.promise]), { line } = this;
        // or its time was up before that
        if (typeof known !== "string") {
          const [{ own, key }, its] = known;
          await channel.send(JSON.stringify({ type: "hello", speaks: [...SPEAKS], key, proof: await proofOf(own, channelled), ...secret !== undefined && { secret }, name, ...its, ...line && { line: { id: line.id, heard: line.line.heard } } } satisfies Hello));
        }
      }
    } catch { carrier.closes(); }
    return said.promise.finally(() => { clearTimeout(late); });
  }

  /** It has let this one in. */
  private welcome(carrier: Carrier, { name, line: { id, heard } }: Answer & { type: "welcome" }): void {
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
    this.watched = watches(line, () => this.visit ? this.waits.asks : this.waits.rarely, carrier.closes, this.waits.hears);
    if (name !== this.known.name) this.known = { ...this.known, name };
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
    this.carrier = undefined;
    this.watched();
    this.line?.line.cut();
    if (this.ended) return;
    this.tells("away");
    if (this.visit) this.gone = setTimeout(() => { aside(() => this.closes()); }, this.waits.gives);
    aside(() => this.tries());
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
    this.options.changed();
    return visit;
  }
  /** Closes all that stands open there for it. Over once all of it is closed, whoever has asked for that. */
  private closes(): Promise<void> {
    const { visit } = this;
    clearTimeout(this.gone);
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
    this.wakes();
    this.carrier?.closes();
    this.options.over();
    this.left();
  }
}
