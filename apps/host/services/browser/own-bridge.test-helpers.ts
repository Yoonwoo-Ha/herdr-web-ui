/**
 * Ovis's own extension in a Chrome of somebody's, for tests of what this PC does with one (own-bridge.ts). The extension's way to Ovis and
 * its gate are the real ones; what stands for something else is the network between the two, and Chrome.
 */
import { type Answer, type Hello, proofOf } from "../../../../packages/browser/bridge.ts";
import { Gate, NO_TAB } from "../../../../packages/browser/gate.ts";
import { toBase64Url } from "../../../../packages/crypto/base64url.ts";
import { channelBinding, exportPublicKey, exportSecretKey, generateKeyPair, openClientSecureChannel, type SecureChannel, type Transport } from "../../../../packages/mux/relay-e2ee.ts";
import { EXTENSION_PATH } from "../../../../packages/protocol/browser-control.ts";
import { Ovis, type OvisOptions, type WAITS } from "../../../browser-extension/ovis.ts";
import { Stalls } from "../../../browser-extension/stalls.ts";
import type { RelayIdentity } from "../../relay/identity.ts";
import { Cdp, type Message } from "./chrome-cdp.ts";
import type { Comer } from "./own-bridge.ts";

export const SITE = "https://shop.test/", AT = "http://home-pc:7317", VERSION = { chrome: "159.0.1.2", version: "0.1.0", mac: true };
const THERE: Partial<typeof WAITS> = { answers: 2_000, again: [5, 10], asks: 20, rarely: 40, hears: 60, gives: 60_000, leaves: 100 };

/** The identity of an Ovis: whoever comes to one of another key opens nothing there. */
export function identity(): RelayIdentity {
  const { publicKey, secretKey } = generateKeyPair();
  return { v: 1, server_id: "home", public_key: exportPublicKey(publicKey), secret_key: exportSecretKey(secretKey) } as RelayIdentity;
}
export async function keys() {
  const { privateKey: own, publicKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { own, key: toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", publicKey))) };
}

/** One connection between the two, as whoever is on the way there has it. */
interface Wire { /** both ends hear that it is over */ cuts(): void; /** nothing comes through any more, and nobody hears of that */ hangs(): void; readonly address: string; /** Ovis has heard that it is over */ readonly over: Promise<void> }

/** A way to a server: what one end says comes to the other a moment later, in its order. Each end hears once that it is over, and one that hangs never does. */
export function wayTo(door: () => Comer | undefined) {
  const wires: Wire[] = [], is: { reached: boolean; /** is called as each thing comes through */ moment?: () => void } = { reached: true };
  const dials = (address: string): WebSocket => {
    const socket = { binaryType: "blob", onopen: null, onmessage: null, onclose: null } as unknown as WebSocket, owner = is.reached ? door() : undefined;
    let hung = false, here = true, there = owner !== undefined;
    const over = Promise.withResolvers<void>(), soon = (does: () => void): void => {
      setImmediate(() => {
        if (hung) return;
        does();
        is.moment?.();
      });
    };
    const ends = (code = 1_000, reason = ""): void => {
      soon(() => { if (here) { here = false; socket.onclose?.({ code, reason } as CloseEvent); } });
      soon(() => { if (there) { there = false; owner!.close(code, reason); over.resolve(); } });
    };
    Object.assign(socket, {
      send: (data: string | ArrayBuffer) => { const said = typeof data === "string" ? data : Buffer.from(data.slice(0)); soon(() => { if (there) owner!.message(said); }); },
      close: ends,
    });
    if (!owner) {
      ends(1_006);
      return socket;
    }
    owner.bind({
      send: (raw) => { const said = typeof raw === "string" ? raw : raw.slice().buffer; soon(() => { if (here) socket.onmessage?.({ data: said } as MessageEvent); }); return 1; },
      close: ends,
    });
    soon(() => { if (here) socket.onopen?.({} as Event); });
    wires.push({ address, over: over.promise, cuts: () => { ends(1_006); }, hangs: () => { hung = true; } });
    return socket;
  };
  return { dials, wires, is };
}

type Listed = { targetId: string; title: string; url: string; active: boolean }[];
/** A Chrome, as the extension has it: the windows of Ovis's in it, and what their pages were asked. */
export function theirs() {
  const asked: Message[] = [], tabs = new Set<string>(), windows = new Set<{ readonly closes: () => void; readonly draws: () => void }>(), held: (() => void)[] = [];
  /** those pages that are copies of a tab of theirs */
  const copies = new Set<string>();
  let made = 0, holds = false;
  return {
    /** the pages that are open, and in how many windows */
    tabs, windows,
    /** what its pages were asked by that name */
    heard: (method: string): Message[] => asked.filter((one) => one.method === method),
    /** so many things wait for their time */
    waits: (): number => held.length,
    /** the tabs that its person has open themselves */
    lists: (): Listed | Promise<Listed> => [{ targetId: "their-shop", title: "A shop", url: `${SITE}cart`, active: true }, { targetId: "their-mail", title: "Inbox", url: "https://mail.test/", active: false }],
    /** its pages draw */
    draws: () => { for (const { draws } of windows) draws(); },
    /** what makes a tab or closes one takes its time from now on, until it `does` it */
    slow: () => { holds = true; },
    does: () => { holds = false; for (const does of held.splice(0)) does(); },
    /** Opens one, with its first tab. */
    opens() {
      const its = new Set<string>(), keeper = `keeper-${made += 1}`;
      const goes = (targetId: string): void => {
        if (!its.delete(targetId)) return;
        tabs.delete(targetId);
        if (its.size === 0) windows.delete(window);
        chrome.takes({ method: "Target.detachedFromTarget", params: { sessionId: `on ${targetId}`, targetId } });
      };
      const window = {
        closes: () => { for (const targetId of [...its]) goes(targetId); },
        draws: () => { for (const targetId of its) if (targetId !== keeper) chrome.takes({ method: "Page.screencastFrame", params: { data: "", sessionId: 1, metadata: {} }, sessionId: `on ${targetId}` }); },
      }, comes = (targetId: string): void => {
        its.add(targetId);
        chrome.takes({ method: "Target.attachedToTarget", params: { sessionId: `on ${targetId}`, targetInfo: { targetId, type: "page", url: "about:blank" } } });
      };
      const chrome: Cdp = new Cdp((message) => {
        asked.push(message);
        const { id, method, params = {}, sessionId } = message, answers = (result: Record<string, unknown> = {}): void => { queueMicrotask(() => { chrome.takes({ id: id!, result }); }); };
        if (method === "Target.setAutoAttach" && sessionId === undefined) comes(keeper);
        if (method === "Target.closeTarget") {
          const closes = (): void => { goes(params["targetId"] as string); answers(); };
          return holds ? void held.push(closes) : closes();
        }
        if (method === "Target.createTarget") {
          if (params["of"] === "gone") return queueMicrotask(() => { chrome.takes({ id: id!, error: { message: NO_TAB } }); });
          const makes = (): void => {
            const targetId = `page-${made += 1}`;
            tabs.add(targetId);
            if (params["of"] !== undefined) copies.add(targetId);
            comes(targetId);
            answers({ targetId });
          };
          return holds ? void held.push(makes) : makes();
        }
        if (method === "Target.getTargetInfo") return answers({ targetInfo: { type: "page", title: "Shop", url: SITE } });
        if (method === "Page.getNavigationHistory") return answers({ currentIndex: 0, entries: [{ id: 1, url: SITE }] });
        if (method === "Page.getFrameTree") return answers({ frameTree: { frame: { id: sessionId!.slice(3), loaderId: "first", url: copies.has(sessionId!.slice(3)) ? `${SITE}cart` : "about:blank" } } });
        if (method === "Runtime.evaluate") return answers({ result: { value: copies.has(sessionId!.slice(3)) ? [`${SITE}cart`, "A shop"] : "it did" } });
        answers();
      });
      windows.add(window);
      return { chrome, window, stands: () => its.has(keeper) };
    },
  };
}

/** The extension in a Chrome, connected to that Ovis or about to be. */
export async function extension({ way, its: { public_key: key } }: { readonly way: Pick<ReturnType<typeof wayTo>, "dials">; readonly its: RelayIdentity }, own = theirs(), mine = keys(), waits: Partial<typeof WAITS> = {}) {
  const pair = await mine, is = { over: false, /** it has stood still for so long, all in all */ stood: 0, dials: way.dials, /** this computer takes until then to find its key */ finds: Promise.resolve() };
  const ovis = new Ovis({ at: AT, key, name: "?", as: "Mina's MacBook" }, {
    dials: (address) => is.dials(address), keys: async () => { await is.finds; return pair; }, about: async () => VERSION, stalls: new Stalls(() => Date.now() + is.stood), changed: () => undefined, over: () => { is.over = true; }, waits: { ...THERE, ...waits }, lists: async () => own.lists(),
    visits: ({ says, empties }) => {
      const { chrome, window, stands } = own.opens(), gate = new Gate(chrome, { named: () => true, near: () => false }, says, empties, { made: new Map(), changed: () => undefined }), begun = gate.begins();
      return { takes: (message) => { void begun.then(() => { gate.takes(message); }); }, stands, closes: async () => { await gate.closes(); window.closes(); } };
    },
  } satisfies OvisOptions);
  return { ovis, own, pair, is };
}

/** Somebody who comes with a channel of their own, and says what they like. */
export async function stranger({ way, its }: { readonly way: Pick<ReturnType<typeof wayTo>, "dials">; readonly its: Pick<RelayIdentity, "public_key"> }, given: { key?: string; hello?: (channel: Uint8Array) => Promise<string | ArrayBuffer>; } = {}) {
  const socket = way.dials(`ws://home-pc:7317${EXTENSION_PATH}`), heard: (string | ArrayBuffer)[] = [], over = Promise.withResolvers<number>(), open = Promise.withResolvers<void>();
  const transport: Transport = { onmessage: null, onclose: null, onerror: null, send: (data) => { socket.send(data); }, close: (code, reason) => { socket.close(code, reason); } };
  socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => { transport.onmessage?.({ data, isBinary: typeof data !== "string" }); };
  socket.onclose = ({ code, reason }) => { transport.onclose?.(code, reason); over.resolve(code); };
  await new Promise((opens) => { socket.onopen = opens; });
  const channel: SecureChannel = await openClientSecureChannel(transport, { daemonPublicKeyB64: given.key ?? its.public_key, hybrid: true, events: { onopen: open.resolve, onmessage: (data) => { heard.push(data); }, onclose: (code) => { over.resolve(code ?? 0); } } });
  await Promise.race([open.promise, over.promise]);
  const says = async (what: string | ArrayBuffer): Promise<void> => { await channel.send(what).catch(() => undefined); };
  if (given.hello) await says(await given.hello(channelBinding(channel)!));
  return { channel, says, heard, over: over.promise, answers: () => heard.map((one) => typeof one === "string" ? JSON.parse(one) as Answer : one) };
}
/** What an extension with that key says first of all. */
export const hello = (pair: Awaited<ReturnType<typeof keys>>, more: Partial<Hello> = {}) => async (channel: Uint8Array): Promise<string> => JSON.stringify({ type: "hello", speaks: [1], key: pair.key, proof: await proofOf(pair.own, channel), name: "Chrome", ...VERSION, ...more });
