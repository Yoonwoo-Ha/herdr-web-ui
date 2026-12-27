import type { OpenOtherPc, OtherPcCandidate, OtherPcTransport } from "../../apps/web/src/lib/relay/otherPc.ts";
import type { Way } from "../protocol/v1.ts";
import { appShell } from "../../apps/web/src/lib/appShell.ts";
import { callNative, hasNativePlugin } from "../../apps/web/src/lib/nativeApp.ts";
import { directPageAllowed } from "../../apps/web/src/lib/relay/directSocket.ts";
import { isEventStream, RelayEventSource } from "../../apps/web/src/lib/relay/relayStreams.ts";
import { compareVersions, parseVersion } from "../../apps/web/src/lib/relay/skew.ts";
import type { RelayTransport } from "../../apps/web/src/lib/relay/transport.ts";
import { CarrierDownError } from "../../apps/web/src/lib/transport.ts";
import { sleep } from "./ready.ts";
import { looks } from "./shown.ts";

/** Opens a PC. `away` hears what is known of it long before the wait for it is over. */
export type Opens = (away: (yes: boolean) => void) => OpenOtherPc;

/** The last release without the new screens. What is built from main says it is this one too, so it is asked. */
const WITHOUT = parseVersion("0.5.19")!;
/** Whether the PC's Ovis is from before them: the oldest of those would end the connection over a header it does not know. */
export function isBefore(pc: OtherPcTransport): boolean {
  const version = parseVersion((pc as Partial<RelayTransport>).server?.version ?? "");
  return version !== null && compareVersions(version, WITHOUT) < 0;
}

const PLUGIN = "OvisWay";
/** So long the tunnel is waited for, at the start or while it is down, before the PC is opened as before beside it. */
const HEAD_MS = 2_500;
/** A PC that has just started does not know yet where it is to be found: it is asked again, and so often. */
const LATER_MS = 10_000, ASKS = 6;

/** What the phone's end says of a line (next/connection/phone/line.go). `door`: where the page asks the PC. */
interface State { readonly phase: "off" | "connecting" | "connected"; readonly door: string; readonly path?: "relay" | "lan" | "tailscale" | "internet"; readonly ms?: number; readonly problem?: string }

/** Whether the phone's end answers this page: the app names it to a page that a PC serves too, and on an iPhone leaves that one without any answer. */
const answers = (): boolean => hasNativePlugin(PLUGIN) && directPageAllowed(globalThis.location.origin, appShell());
async function native<T = null>(method: string, options: object): Promise<T> { return (await callNative<{ is: T }>(PLUGIN, method, { ...options })).is; }

/** The PC is reached by another way from now on, which is not waited for. */
export class OtherWay extends CarrierDownError {}

const tunnels = new Map<string, Tunnel>();
/** The PCs whose tunnel went down while somebody looked: until it stands again nothing waits for it. */
const down = new Set<string>();
let listens = false;
function listen(): void {
  if (listens) return;
  listens = true;
  (globalThis as { Capacitor?: { addListener?: (plugin: string, event: string, hears: (event: { pc: string; state: string }) => void) => unknown } }).Capacitor?.addListener?.(PLUGIN, "changed", ({ pc, state }) => { tunnels.get(pc)?.is(JSON.parse(state) as State); });
}

/** One PC through the tunnel. The app itself makes its line anew, whatever happens to it: here a request finds it up or not. */
class Tunnel implements OtherPcTransport {
  readonly kind = "relay";
  readonly #changed = new Set<() => void>();
  readonly #gone = new AbortController();

  private constructor(private readonly id: string, private state: State) {}

  /** Null where this phone does not know yet where the PC is to be found, or this page may not ask there. */
  static async open(id: string): Promise<Tunnel | null> {
    listen();
    const said = await native<string>("open", { pc: id }).catch(() => null);
    if (said === null) return null;
    const state = JSON.parse(said) as State;
    // which the app answers itself, unless the browser keeps the question back
    if (!await fetch(state.door, { method: "OPTIONS", signal: AbortSignal.timeout(HEAD_MS) }).then(({ ok }) => ok, () => false)) { void native("close", { pc: id }); return null; }
    const tunnel = new Tunnel(id, state);
    tunnels.set(id, tunnel);
    // it may have changed before anybody here listened to it
    tunnel.is(JSON.parse(await native<string>("open", { pc: id })) as State);
    return tunnel;
  }

  is(state: State): void {
    this.state = state;
    for (const changed of [...this.#changed]) changed();
  }

  get route(): "relay" | "direct" | undefined { return this.state.phase !== "connected" ? undefined : this.state.path === "relay" ? "relay" : "direct"; }
  get answeredRoute(): "relay" | "lan" | "tailscale" | undefined { return this.state.path === "internet" ? undefined : this.state.path; }
  get rttMs(): number | undefined { return this.state.ms; }
  get problem(): string | undefined { return this.state.problem; }
  onRouteChange(listener: () => void): () => void { this.#changed.add(listener); return () => { this.#changed.delete(listener); }; }
  onLatencyChange(listener: () => void): () => void { return this.onRouteChange(listener); }

  /** Once `is` holds of it. */
  until(is: () => boolean): Promise<void> {
    return new Promise((resolve) => {
      const look = (): void => { if (is()) { stop(); resolve(); } }, stop = this.onRouteChange(look);
      look();
    });
  }

  /** It goes to the PC once or not at all, and what was not sent is told as such: to read something may wait for the line. */
  async fetch(target: string, init?: RequestInit): Promise<Response> {
    const headers = new Headers(init?.headers);
    // what somebody asked for is not done much later
    if (init && !looks(init)) headers.set("x-ovis-way-asked", String(Date.now()));
    // the news waits at this door for the line, and no longer than this way is the one it comes by
    const signal = isEventStream(init) ? AbortSignal.any([this.#gone.signal, ...init?.signal ? [init.signal] : []]) : init?.signal;
    const answer = await fetch(this.state.door + target, { ...init, headers, ...signal && { signal } }), down = answer.headers.get("x-ovis-way-down");
    if (down === "unsent") throw new CarrierDownError();
    if (down !== null) throw new TypeError("The line broke before the PC had answered");
    return answer;
  }
  openSocket(target: string): WebSocket { return new WebSocket(this.state.door.replace("http", "ws") + target); }
  openEventSource(target: string): RelayEventSource { return new RelayEventSource(this, target); }
  resourceUrl(path: string): Promise<string> { return native<string>("file", { pc: this.id, path }); }
  reconnectNow(): void { void native("again", { pc: this.id }); }
  /** `leave`, once, as soon as it has been down for that long while somebody looks: it may have gone while nobody did. */
  whenDown(leave: () => void): void {
    let late: ReturnType<typeof setTimeout> | undefined;
    const look = (): void => {
      if (this.route === undefined && !document.hidden) { late ??= setTimeout(() => { if (this.#gone.signal.aborted) return; this.#gone.abort(); leave(); }, HEAD_MS); return; }
      clearTimeout(late);
      late = undefined;
    };
    this.onRouteChange(look);
    document.addEventListener("visibilitychange", look, { signal: this.#gone.signal });
    look();
  }
  close(): void {
    this.#gone.abort();
    if (tunnels.get(this.id) !== this) return;
    tunnels.delete(this.id);
    void native("close", { pc: this.id });
  }
}

/** A key belongs to one pairing, or to one sign-in: with another one the PC takes this phone for another device. */
const idOf = ({ server_id, browser, saved }: OtherPcCandidate): string => `${server_id}.${browser?.signInId ?? saved?.deviceId ?? ""}`;

/** Drops the keys to all other PCs than these. */
export function onlyTunnels(pcs: readonly OtherPcCandidate[]): void {
  if (answers()) void native("only", { pcs: JSON.stringify(pcs.map(idOf)) }).catch((error: unknown) => { console.warn("Ovis: the keys of PCs that are gone were not dropped", error); });
}

/** Tells the PC, over the way it was reached by, the key it is to know this phone by in the tunnel, and keeps where it is to be found then: nowhere where it has no such way, or none any more. */
async function introduce(pc: OtherPcTransport, id: string): Promise<Tunnel | null> {
  const nowhere = async (): Promise<null> => { await native("keep", { pc: id, addresses: "[]" }); tunnels.get(id)?.close(); return null; };
  if (isBefore(pc)) return nowhere();
  let key = await native<string>("key", { pc: id }), anew = false;
  for (let left = ASKS; left > 0; left--) {
    const answer = await pc.fetch("/v1/way", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) });
    // what was a device's that is gone is nobody's any more: this phone's own, before it was removed there
    if (answer.status === 410 && !anew) {
      anew = true;
      await native("drop", { pc: id });
      key = await native<string>("key", { pc: id });
      continue;
    }
    if (answer.status === 404 || (answer.ok && !answer.headers.get("content-type")?.startsWith("application/json"))) return nowhere();
    if (!answer.ok) return null;
    // the app takes nothing but a list of words for it
    const { addresses } = await answer.json() as Way;
    if (addresses.length) {
      await native("keep", { pc: id, addresses: JSON.stringify(addresses) });
      return Tunnel.open(id);
    }
    await sleep(LATER_MS);
  }
  return null;
}

/** `answer`, and `over` once it was read to its end or nobody wants the rest. What is short is read also where nobody does. */
function untilRead(answer: Response, over: () => void): Response {
  const reader = answer.body?.getReader();
  if (!reader) { over(); return answer; }
  return new Response(new ReadableStream<Uint8Array>({
    async pull(to) {
      try {
        const { done, value } = await reader.read();
        if (!done) { to.enqueue(value); return; }
        to.close();
      } catch (error) { to.error(error); }
      over();
    },
    async cancel(why) { over(); await reader.cancel(why); },
  }, new ByteLengthQueuingStrategy({ highWaterMark: 65_536 })), answer);
}

/** From `pc` over to the tunnel, once that stands, nobody looks and nothing is on its way: `leave` makes who holds `pc` open it anew. */
async function goOver(pc: OtherPcTransport, id: string, signal: AbortSignal, leave: () => void): Promise<void> {
  let busy = 0, look = (): void => {};
  const before = pc.fetch.bind(pc);
  pc.fetch = async (target, init) => {
    if (isEventStream(init)) return before(target, init);
    busy++;
    let open = true;
    const over = (): void => { if (!open) return; open = false; busy--; look(); };
    init?.signal?.addEventListener("abort", over, { once: true });
    // what is still being read when the connection ends is lost
    return before(target, init).then((answer) => untilRead(answer, over), (error: unknown) => { over(); throw error; });
  };
  const tunnel = await introduce(pc, id);
  if (!tunnel) return;
  if (signal.aborted) { tunnel.close(); return; }
  const over = new AbortController();
  // the page has a last word for the PC as it goes
  look = (): void => {
    if (over.signal.aborted || !document.hidden || busy || tunnel.route === undefined) return;
    over.abort();
    down.delete(id);
    pc.close();
    leave();
  };
  signal.addEventListener("abort", () => { over.abort(); tunnel.close(); }, { once: true, signal: over.signal });
  document.addEventListener("visibilitychange", look, { signal: over.signal });
  tunnel.onRouteChange(look);
  look();
}

/** `opens`, and in an app that has it the tunnel: a PC that this phone was told the way to is opened by that, and as before only where it takes long. One that was not told of this phone yet hears of it on the way it is opened by. */
export function withTunnel(opens: Opens): Opens {
  if (!answers()) return opens;
  return (away) => {
    const open = opens(away);
    return async (serverId, signal, fatal, candidate) => {
      const id = idOf(candidate), tunnel = await Tunnel.open(id), beside = new AbortController(), ended = new AbortController();
      const lost = (error: Error): void => { ended.abort(); fatal(error); }, leave = (): void => { lost(new OtherWay()); };
      signal.addEventListener("abort", () => { beside.abort(signal.reason); ended.abort(); tunnel?.close(); }, { once: true });
      const before = (async () => {
        if (tunnel && !down.has(id)) await Promise.race([tunnel.until(() => tunnel.problem !== undefined), sleep(HEAD_MS)]);
        beside.signal.throwIfAborted();
        return open(serverId, beside.signal, lost, candidate);
      })();
      const stands = tunnel?.until(() => tunnel.route !== undefined).then(() => tunnel);
      const first = stands ? await Promise.race([stands, before]).catch((error: unknown) => {
        // that one may still come: then nobody waits until it is tried again
        void stands.then(leave);
        throw error;
      }) : await before;
      if (first !== tunnel) {
        void goOver(first, id, ended.signal, leave).catch((error: unknown) => { console.warn("Ovis: this phone is not reached from any network yet", error); });
        return first;
      }
      beside.abort();
      before.then((late) => { late.close(); }, () => {});
      down.delete(id);
      tunnel!.whenDown(() => { down.add(id); leave(); });
      return first;
    };
  };
}
