/**
 * The front of the Chrome DevTools Protocol endpoint an agent's own browser tool (Playwright MCP, Puppeteer-based
 * servers, omowright) reaches the Ovis browser by, shared by the desktop app's built-in browser
 * (app/electron/src/browserCdp.ts) and the browser a server runs itself (server/browser-host/): the address, the token,
 * the refusals and the CDP wire. What a connection may do there is the back's (`CdpBack`).
 *
 * Bound to 127.0.0.1, it refuses any request that carries an Origin (a web page) or another Host (DNS rebinding). A
 * connection names a launch's token (in its path or as a Bearer header), read again on every message, so a token taken
 * back stops it at once. Its port is kept across starts in its file, so an agent started before the app or server
 * restarts keeps the endpoint it was given (shared/browser-tools.ts BROWSER_CDP_ENV).
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { BROWSER_OWNER_FILE, BROWSER_PANE_ID, BROWSER_TOKEN_FILE } from "./browser-tools.ts";

/** browser-level methods answered as done without doing anything: they only tune a browser Ovis keeps to its own rules */
export const CDP_NOOP = new Set(["Browser.setDownloadBehavior", "Browser.grantPermissions", "Browser.resetPermissions", "Target.activateTarget", "Target.setRemoteLocations", "Browser.setWindowBounds", "Target.exposeDevToolsProtocol", "Storage.getCookies"]);

/** a launch given the Ovis browser: its token's key and the pane its agent runs in now */
export interface AgentGrant {
  grant: string;
  pane: string;
}

export interface CdpCommand {
  id: number;
  method: string;
  params?: Record<string, unknown>;
  sessionId?: string;
}

/** what a back tells a client: a CDP event or a message of its own sessions */
export type CdpSend = (message: object) => void;

/** one connection's view of the browser: the tabs of its launch */
export interface CdpSession {
  /** the result of one command, or a throw whose message (and `code`) is the CDP error */
  handle(command: CdpCommand): Promise<object>;
  dispose(): void;
}

export interface CdpVersion {
  product: string;
  userAgent: string;
  jsVersion: string;
}

/** a page of a launch as CDP's /json/list tells it */
export interface CdpPage {
  id: string;
  title: string;
  url: string;
}

/** the browser behind the endpoint */
export interface CdpBack {
  version(): Promise<CdpVersion>;
  /** a connection of `grant`'s launch, told events through `send` */
  open(grant: AgentGrant, send: CdpSend): CdpSession;
  pages(grant: AgentGrant): Promise<CdpPage[]>;
  /** a request of `grant` came in: a pane moved since, its tabs follow its token */
  seen?(grant: AgentGrant): void;
  /** a token was taken back: the tabs of every launch `alive` says no longer holds one close */
  revoked?(alive: (grant: string) => boolean): void;
}

/** the launch whose token file holds `token` and the pane beside it, read now */
export function tokenOwner(tokensDir: string, token: string): AgentGrant | null {
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) return null;
  const given = Buffer.from(token);
  let names: string[];
  try {
    names = readdirSync(tokensDir);
  } catch {
    return null;
  }
  for (const name of names) {
    const key = BROWSER_TOKEN_FILE.exec(name)?.[1];
    if (key === undefined) continue;
    let held: Buffer;
    try {
      held = Buffer.from(readFileSync(join(tokensDir, name), "utf8").trim());
    } catch {
      continue;
    }
    if (held.length !== given.length || !timingSafeEqual(held, given)) continue;
    // its pane is beside it; a token without one is no launch's
    try {
      const pane = readFileSync(join(tokensDir, `${key}.pane`), "utf8").trim();
      return BROWSER_PANE_ID.test(pane) ? { grant: key, pane } : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * The panes whose agents hold a token now, with the agent the token was issued for (its key's `<kind>-` prefix,
 * server/agent-launch.ts; empty for a key issued without one): the right panel and Settings tell by them whether a
 * running agent got this browser.
 */
export function grantedPanes(tokensDir: string): { pane: string; kind: string }[] {
  let names: string[];
  try {
    names = readdirSync(tokensDir);
  } catch {
    return [];
  }
  const granted = new Map<string, { pane: string; kind: string }>();
  for (const name of names) {
    const key = BROWSER_OWNER_FILE.exec(name)?.[1];
    if (key === undefined || !names.includes(`${key}.token`)) continue;
    const kind = /^([a-z0-9-]+)-[0-9a-f]{32}$/.exec(key)?.[1] ?? "";
    try {
      const pane = readFileSync(join(tokensDir, name), "utf8").trim();
      if (BROWSER_PANE_ID.test(pane)) granted.set(pane, { pane, kind });
    } catch {}
  }
  return [...granted.values()];
}

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MESSAGE = 16 * 1024 * 1024;

/** a minimal RFC 6455 server side: text frames in and out, ping, close */
class WsConnection {
  private buffer = Buffer.alloc(0);
  private parts: Buffer[] = [];
  closed = false;
  constructor(private socket: Duplex, private onText: (text: string) => void, private onClose: () => void) {
    socket.on("data", (chunk: Buffer) => this.read(chunk));
    socket.on("close", () => this.end());
    socket.on("error", () => this.end());
  }

  send(text: string): void {
    if (this.closed) return;
    const body = Buffer.from(text, "utf8");
    const head = body.length < 126 ? Buffer.from([0x81, body.length]) : body.length < 65_536 ? Buffer.from([0x81, 126, body.length >> 8, body.length & 255]) : (() => {
      const big = Buffer.alloc(10);
      big[0] = 0x81;
      big[1] = 127;
      big.writeBigUInt64BE(BigInt(body.length), 2);
      return big;
    })();
    this.socket.write(Buffer.concat([head, body]));
  }

  close(): void {
    if (!this.closed) this.socket.end(Buffer.from([0x88, 0]));
    this.end();
  }

  private end(): void {
    if (this.closed) return;
    this.closed = true;
    this.socket.destroy();
    this.onClose();
  }

  private read(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 2) return;
      const first = this.buffer[0]!, second = this.buffer[1]!;
      let length = second & 127, at = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        at = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        length = Number(this.buffer.readBigUInt64BE(2));
        at = 10;
      }
      // a client's frame is always masked
      if ((second & 128) === 0 || length > MAX_MESSAGE) return this.close();
      if (this.buffer.length < at + 4 + length) return;
      const mask = this.buffer.subarray(at, at + 4);
      const body = Buffer.from(this.buffer.subarray(at + 4, at + 4 + length));
      for (let i = 0; i < body.length; i++) body[i]! ^= mask[i % 4]!;
      this.buffer = this.buffer.subarray(at + 4 + length);
      const opcode = first & 15;
      if (opcode === 8) return this.close();
      if (opcode === 9) {
        // a control frame carries at most 125 bytes
        if (body.length > 125) return this.close();
        this.socket.write(Buffer.concat([Buffer.from([0x8a, body.length]), body.subarray(0, 125)]));
        continue;
      }
      if (opcode === 1 || opcode === 0) {
        this.parts.push(body);
        if (this.parts.reduce((sum, part) => sum + part.length, 0) > MAX_MESSAGE) return this.close();
        if ((first & 128) !== 0) {
          const text = Buffer.concat(this.parts).toString("utf8");
          this.parts = [];
          this.onText(text);
        }
      }
    }
  }
}

const TAKEN_BACK = "This agent's token for the Ovis browser was taken back.";

export class CdpDoor {
  private server: Server | null = null;
  private port = 0;
  private clients = new Set<{ ws: WsConnection; session: CdpSession; still: () => boolean }>();
  /** the token folder watched while the endpoint is open: a token taken back ends its connections at once */
  private tokensWatch: FSWatcher | null = null;

  /** `back` is null while the browser is off: the endpoint answers nothing then */
  constructor(private back: () => CdpBack | null, private tokensDir: string, private portFile: string) {}

  get address(): number | null {
    return this.server ? this.port : null;
  }

  /** opens on the port it had before (kept in its file), or on any free one when that is taken */
  async start(): Promise<void> {
    if (this.server) return;
    mkdirSync(dirname(this.portFile), { recursive: true, mode: 0o700 });
    chmodSync(dirname(this.portFile), 0o700);
    let before = 0;
    try {
      const port = (JSON.parse(readFileSync(this.portFile, "utf8")) as { port?: unknown }).port;
      if (typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65_536) before = port;
    } catch {}
    const listen = (port: number) => new Promise<Server>((listening, failed) => {
      const server = createServer((request, response) => void this.answerHttp(request, response));
      server.on("upgrade", (request, socket) => this.upgrade(request, socket));
      server.once("error", failed);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", failed);
        listening(server);
      });
    });
    const server = before === 0 ? await listen(0) : await listen(before).catch(() => listen(0));
    this.server = server;
    mkdirSync(this.tokensDir, { recursive: true, mode: 0o700 });
    this.tokensWatch = watch(this.tokensDir, () => this.dropRevoked());
    this.tokensWatch.on("error", () => {});
    this.port = (server.address() as { port: number }).port;
    writeFileSync(this.portFile, `${JSON.stringify({ port: this.port })}\n`, { mode: 0o600 });
    chmodSync(this.portFile, 0o600);
  }

  /**
   * Closes the endpoint and every connection, and, unless `keep`, its port file and every launch's token: the app or
   * server quitting leaves its agents running in the core, and their tokens and endpoint serve again once it is back.
   */
  stop(keep = false): void {
    this.server?.close();
    this.server = null;
    this.tokensWatch?.close();
    this.tokensWatch = null;
    for (const { ws } of this.clients) ws.close();
    this.clients.clear();
    if (keep) return;
    rmSync(this.portFile, { force: true });
    try {
      for (const name of readdirSync(this.tokensDir)) if (BROWSER_TOKEN_FILE.test(name) || BROWSER_OWNER_FILE.test(name)) rmSync(join(this.tokensDir, name), { force: true });
    } catch {}
  }

  /**
   * CDP's discovery: /json/version and /json/list, under the token's path or with the token as a Bearer header. A client
   * that names its token in a header is given an address without it, so it is never in a URL the client may print
   * (Playwright puts the address in its errors, which an agent reads into its transcript).
   */
  private async answerHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const found = this.check(request);
    const json = /^(?:\/[A-Za-z0-9_-]{32,256})?\/json(\/version|\/list)?\/?$/.exec(request.url ?? "");
    const back = this.back();
    if (found === null || json === null || back === null) {
      response.writeHead(404).end();
      return;
    }
    const { owner, token, inPath } = found;
    try {
      let body: object;
      if (json[1] === "/version") {
        const { product, userAgent, jsVersion } = await back.version();
        body = { Browser: product, "Protocol-Version": "1.3", "User-Agent": userAgent, "V8-Version": jsVersion, webSocketDebuggerUrl: `ws://127.0.0.1:${this.port}/devtools/browser${inPath ? `/${token}` : ""}` };
      } else {
        body = (await back.pages(owner)).map((page) => ({ ...page, type: "page" }));
      }
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    } catch (error) {
      response.writeHead(503, { "content-type": "text/plain" }).end(error instanceof Error ? error.message : String(error));
    }
  }

  /** the launch a request is for: no Origin (no web page), our own Host, and a launch's token in its path or as a Bearer header */
  private check(request: IncomingMessage): { owner: AgentGrant; token: string; inPath: boolean } | null {
    if (request.headers.origin !== undefined) return null;
    if (request.headers.host !== `127.0.0.1:${this.port}` && request.headers.host !== `localhost:${this.port}`) return null;
    const inPath = /^\/(?:devtools\/browser\/)?([A-Za-z0-9_-]{32,256})(?:\/|$)/.exec(request.url ?? "")?.[1];
    const token = inPath ?? /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(request.headers.authorization ?? "")?.[1];
    const owner = token === undefined ? null : tokenOwner(this.tokensDir, token);
    if (owner === null) return null;
    this.back()?.seen?.(owner);
    return { owner, token: token!, inPath: inPath !== undefined };
  }

  private upgrade(request: IncomingMessage, socket: Duplex): void {
    const found = this.check(request);
    const key = request.headers["sec-websocket-key"];
    const back = this.back();
    if (found === null || !/^\/devtools\/browser(\/[A-Za-z0-9_-]{32,256})?$/.test(request.url ?? "") || typeof key !== "string" || back === null) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const { owner, token } = found;
    const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    // read again on every message: its own file only, as a token taken back is its file removed
    const still = () => {
      try {
        const held = Buffer.from(readFileSync(join(this.tokensDir, `${owner.grant}.token`), "utf8").trim()), given = Buffer.from(token);
        return held.length === given.length && timingSafeEqual(held, given) && existsSync(join(this.tokensDir, `${owner.grant}.pane`));
      } catch {
        return false;
      }
    };
    const entry = {
      ws: new WsConnection(socket, (text) => void this.message(entry, text, still), () => { entry.session.dispose(); this.clients.delete(entry); }),
      session: undefined as unknown as CdpSession,
      still,
    };
    entry.session = back.open(owner, (message) => entry.ws.send(JSON.stringify(message)));
    this.clients.add(entry);
  }

  /** a token taken back ends its connections, and its launch's tabs close, making room for the next agent's */
  private dropRevoked(): void {
    for (const entry of [...this.clients]) if (!entry.still()) entry.ws.close();
    this.back()?.revoked?.((grant) => existsSync(join(this.tokensDir, `${grant}.token`)));
  }

  private async message(entry: { ws: WsConnection; session: CdpSession }, text: string, still: () => boolean): Promise<void> {
    let command: CdpCommand | null;
    try {
      command = JSON.parse(text) as CdpCommand | null;
    } catch {
      return;
    }
    // any JSON value parses: `null` or a number is no command
    if (typeof command !== "object" || command === null || typeof command.id !== "number" || typeof command.method !== "string"
      || (command.params !== undefined && (typeof command.params !== "object" || command.params === null)) || (command.sessionId !== undefined && typeof command.sessionId !== "string")) return;
    const reply = (body: object) => entry.ws.send(JSON.stringify({ id: command.id, ...(command.sessionId ? { sessionId: command.sessionId } : {}), ...body }));
    if (!still()) {
      reply({ error: { code: -32000, message: TAKEN_BACK } });
      entry.ws.close();
      return;
    }
    try {
      reply({ result: await entry.session.handle(command) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // every dialog of an agent's tab is answered as it opens (server/browser-host/host.ts answerDialog, the desktop
      // app's disableDialogs): a client answering it after is told it did, never an error its tool may not catch
      if (command.method === "Page.handleJavaScriptDialog" && /no dialog is showing/i.test(message)) reply({ result: {} });
      else reply({ error: { code: (error as { code?: number }).code ?? -32000, message } });
    }
  }
}
