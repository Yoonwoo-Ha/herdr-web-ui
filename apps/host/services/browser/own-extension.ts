/**
 * Microsoft's extension for Chrome, by which a page of the person's own browser is reached: "Playwright Extension" from Chrome's
 * store. All that Ovis knows of it stands here. It is asked by an address of its own, which their Chrome opens, and then calls a
 * WebSocket of ours on that very computer, on which it speaks the DevTools Protocol. Somebody has to say yes to that once, in its
 * page. The key that it has for whoever they said yes to has the next one come without them.
 */
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aside, Cdp } from "./chrome-cdp.ts";

export const EXTENSION = "mmlmfjhmonkocbjadbfplnigmagldckm";
/** Where a person gets it. */
export const STORE = `https://chromewebstore.google.com/detail/${EXTENSION}`;
/** The first one with groups of its own and without another tab in front, and the first that this Ovis does not know. */
export const LEAST = "0.7.0", TOO_NEW = "0.8";
/** What it calls its way of speaking: it says which it does not know, in its page. */
const PROTOCOL = "3";
/** One that only asks for their yes, or is about to go, stands in no group. */
const NO_GROUP = { tabGroup: "false" };
/**
 * The group that all of ours stand in, as somebody sees it in their tabs. The extension takes one up again by its name, and does so
 * only where it is the one group of that name that nobody has: a link that they open while Ovis's window is in front comes into the
 * group too, and keeps it there once we have gone. So each has a number of its own in its name, in signs that have no width.
 */
const groupOf = (number: number) => ({ tabGroupTitle: `Ovis${Array.from(number.toString(4), (one) => String.fromCharCode(0x2060 + Number(one))).join("")}`, tabGroupColor: "blue" });
const MOST_BYTES = 64 * 1024 * 1024, KEY_MS = 5_000;
/** What Chrome says of a call where it has let go of the tab for a moment: as it was at it, and before that, in which case nobody was asked. */
export const LET_GO = /^Detached while/, LET_GO_BEFORE = /^(?:Debugger is not attached|No tab found)/;
/** Or where it shows a warning of its own in place of the page, as of a wrong certificate: only whoever sits there gets past that. */
export const WARNS = /^Cannot attach to this target/;
/** And why it closes no tab just then: somebody moves one. */
export const MOVES = /^Tabs cannot be edited right now/;

/** The end of one connection: why the extension let go of it, in its own words, "" where it did not say. */
export interface Left { readonly code: number; readonly reason: string }

/** The way out for a tab of ours: it is led to that address, and closes there. */
export interface Out { readonly url: string; readonly over: Promise<void> }

/** Where the extension comes to, for one connection: a socket that this user alone can open, and behind it a path that nobody can guess. */
export interface Door {
  readonly socket: string;
  /** The page of the extension that has it come here by that port of its own computer. With its `key` nobody is asked, and its tabs stand in the `group` of that number. `resume`: those that stand there still from the connection before go on. */
  readonly address: (port: number, more?: { readonly key: string; readonly group: number; readonly resume?: boolean | undefined }) => string;
  /**
   * For the last tab of the group. Chrome keeps a group whose last tab closes with its window: it stays in the bar of their bookmarks,
   * and on whatever else they sync with. So that tab leaves the group first: it goes by the page of a second connection, which has
   * none, and closes with that.
   */
  readonly out: (port: number, key: string) => Out;
  /** it is there */
  readonly came: Promise<Cdp>;
  /** it is gone */
  readonly left: Promise<Left>;
  readonly close: () => void;
}

interface Visit { readonly came: (cdp: Cdp, close: () => void) => void; readonly left: (left: Left) => void; cdp?: Cdp }

export function door(): Door {
  const folder = mkdtempSync(join(tmpdir(), "ovis-")), socket = join(folder, "own"), came = Promise.withResolvers<Cdp>(), left = Promise.withResolvers<Left>();
  /** who may come still, each once by a path of its own */
  const awaited = new Map<string, Visit>(), open = new Set<{ close(code?: number, reason?: string): void }>();
  const server = Bun.serve<Visit, never>({
    unix: socket,
    fetch(request, its) {
      const { pathname } = new URL(request.url), data = awaited.get(pathname);
      // one of a site has the site's name with it
      if (!data || request.headers.get("origin") !== `chrome-extension://${EXTENSION}` || !its.upgrade(request, { data })) return new Response(null, { status: 404 });
      awaited.delete(pathname);
      return undefined;
    },
    websocket: {
      idleTimeout: 0, maxPayloadLength: MOST_BYTES,
      open(ws) {
        open.add(ws);
        ws.data.cdp = new Cdp((message) => { ws.send(JSON.stringify(message)); });
        ws.data.came(ws.data.cdp, () => { ws.close(1000, "over"); });
      },
      message(ws, text) {
        // Chrome is trusted, but nothing that it says takes this server down
        try { ws.data.cdp?.hears(String(text)); } catch { ws.close(1011, "that was not understood"); }
      },
      close(ws, code, reason) {
        open.delete(ws);
        aside(() => ws.data.cdp?.end(new Error("Chrome has let go of its pages")));
        ws.data.left({ code, reason });
      },
    },
  });
  chmodSync(socket, 0o600);
  const visit = (its: Visit): string => {
    const path = `/${crypto.randomUUID()}`;
    awaited.set(path, its);
    return path;
  };
  const address = (port: number, path: string, more: Record<string, string>): string => `chrome-extension://${EXTENSION}/connect.html?${new URLSearchParams({
    // none of its tabs comes in front
    mcpRelayUrl: `ws://127.0.0.1:${port}${path}`, client: JSON.stringify({ name: "Ovis" }), protocolVersion: PROTOCOL, background: "true", ...more,
  })}`;
  const close = (): void => {
    for (const one of open) one.close(1000, "over");
    aside(() => server.stop(true));
    aside(() => { rmSync(folder, { recursive: true, force: true }); });
    left.resolve({ code: 1000, reason: "" });
  };
  const first = visit({ came: came.resolve, left(why) { left.resolve(why); close(); } });
  return {
    socket, came: came.promise, left: left.promise, close,
    address: (port, more) => address(port, first, more ? { ...groupOf(more.group), ...more.resume && { resumeSession: "true" }, token: more.key } : NO_GROUP),
    out(port, key) {
      const over = Promise.withResolvers<void>();
      return {
        over: over.promise,
        // it answers as soon as it has that tab
        url: address(port, visit({ came(cdp, close) { aside(() => cdp.call("Browser.getVersion").catch(() => undefined).then(close)); }, left() { over.resolve(); } }), { ...NO_GROUP, closeTabsOnDisconnect: "true", token: key }),
      };
    },
  };
}

/** The key stands in a page of the extension's own, which makes it as it is first shown. */
const KEY = `new Promise((says) => {
  const looks = () => {
    const key = location.protocol === "chrome-extension:" && localStorage.getItem("auth-token");
    if (key) says(key); else setTimeout(looks, 20);
  };
  looks();
})`;

/** The extension's key, once somebody has said yes: with it the next connection asks nobody. Its page is there for that moment alone, behind what they look at. */
export async function keyOf(chrome: Cdp): Promise<string> {
  const sessions = new Map<string, string>(), off = chrome.on("Target.attachedToTarget", ({ sessionId, targetInfo }) => { sessions.set((targetInfo as { targetId: string }).targetId, sessionId as string); });
  const targetId = (await chrome.call("Target.createTarget", { url: `chrome-extension://${EXTENSION}/manage.html`, background: true }).finally(off))["targetId"] as string;
  // the empty page before it is asked too, and goes without an answer
  const asks = async (tries = 3): Promise<unknown> => chrome.call("Runtime.evaluate", { expression: KEY, awaitPromise: true, returnByValue: true }, sessions.get(targetId), KEY_MS)
    .catch((error: unknown) => { if (tries === 0) throw error; return asks(tries - 1); });
  try {
    const key = ((await asks()) as { result?: { value?: unknown } }).result?.value;
    if (typeof key !== "string" || !/^[\w-]{20,200}$/.test(key)) throw new Error("the extension has no key");
    return key;
  } finally { void chrome.call("Target.closeTarget", { targetId }).catch(() => undefined); }
}
