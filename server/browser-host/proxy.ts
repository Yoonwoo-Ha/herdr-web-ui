/**
 * The one door every request of a server's own browser leaves the PC by (server/browser-host/chrome.ts starts it with
 * this as its proxy, loopback included): each page, frame, worker and socket of every tab, whoever opened it, is decided
 * here by shared/browser-policy.ts, as the desktop app's built-in browser decides its own. A name is resolved here, its
 * addresses checked, and the connection made to the addresses that were checked, so a name that resolves anew in between
 * (DNS rebinding) never reaches an address that was not. Each is tried in turn as the system's own connections do (happy
 * eyeballs): a PC with no IPv6 route still reaches a site whose IPv6 address its resolver gives first.
 */
import { lookup } from "node:dns/promises";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, isIP, type LookupFunction, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { NamedOvis } from "../../shared/browser-named-ovis.ts";
import { canonicalHost, decide, hostForm, machineHost, ovisAt, urlPort, type BrowserPolicy, type BrowserRefusal } from "../../shared/browser-policy.ts";

export interface ProxyRules {
  policy(): BrowserPolicy;
  /** this PC's own addresses outside loopback (shared/browser-policy.ts ownAddresses): refused at every port */
  ownAddresses(): readonly string[];
  /** every address a name resolves to */
  resolve?(host: string): Promise<string[]>;
  /** the Ovis servers saved by their name, where they last resolved: kept here across requests */
  named?: NamedOvis;
}

const resolveAll = async (host: string): Promise<string[]> => (await lookup(host, { all: true, verbatim: true })).map(({ address }) => address);

/** where a request may connect: its host, the addresses checked for it (one, for an address), and its port */
export interface Reached { host: string; addresses: string[]; port: number }

/** where a request for `address` may connect, or why it may not */
export async function reach(address: string, rules: ProxyRules): Promise<Reached | BrowserRefusal> {
  const decision = decide(address, rules.policy());
  if (!decision.allowed) return decision.reason;
  const url = new URL(address);
  const host = canonicalHost(url.hostname), port = urlPort(url);
  if (rules.ownAddresses().includes(host)) return "ovis";
  const bare = host.replace(/^\[|\]$/g, "");
  const resolve = rules.resolve ?? resolveAll;
  const named = (addresses: string[]) => (rules.named ??= new NamedOvis(() => rules.policy(), true)).at(addresses.map(hostForm), port, async (name) => (await resolve(name)).map(hostForm));
  if (isIP(bare) !== 0) return await named([bare]) ? "ovis" : { host: bare, addresses: [bare], port };
  // a loopback name is decided by the policy (a dev server is reached under it), and is this PC's alone
  if (machineHost(host) === "localhost") return { host: "127.0.0.1", addresses: ["127.0.0.1"], port };
  let resolved: string[];
  try {
    resolved = await resolve(bare);
  } catch {
    return "invalid";
  }
  // read once the answer is in: the policy or an interface may have changed while the name resolved
  const own = new Set(rules.ownAddresses());
  const policy = rules.policy();
  if (resolved.length === 0) return "invalid";
  if (resolved.some((each) => own.has(hostForm(each)) || ovisAt(hostForm(each), port, policy)) || await named(resolved)) return "ovis";
  if (!decide(address, policy).allowed) return "blocked";
  return { host: bare, addresses: resolved, port };
}

/** a connection's lookup of its host that answers only the addresses checked, which it tries in turn (an http request's agent does by itself) */
function pinned(checked: readonly string[]): LookupFunction {
  const addresses = checked.map((address) => ({ address, family: isIP(address) }));
  return (_host, options, done) => {
    if (options.all) done(null, addresses);
    else done(null, addresses[0]!.address, addresses[0]!.family);
  };
}

/** request headers that are the proxy's own, not the site's */
const HOP = new Set(["proxy-connection", "proxy-authorization", "connection", "keep-alive", "te", "trailer", "upgrade"]);

export class PolicyProxy {
  private server: Server | null = null;
  private sockets = new Set<Socket | Duplex>();
  port = 0;

  constructor(private rules: ProxyRules) {}

  async start(): Promise<number> {
    const server = createServer((request, response) => void this.forward(request, response));
    server.on("connect", (request: IncomingMessage, socket: Duplex, head: Buffer) => void this.tunnel(request, socket, head));
    await new Promise<void>((listening, failed) => {
      server.once("error", failed);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", failed);
        listening();
      });
    });
    this.server = server;
    this.port = (server.address() as { port: number }).port;
    return this.port;
  }

  stop(): void {
    this.server?.close();
    this.server = null;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
  }

  private hold(socket: Socket | Duplex): void {
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
  }

  /** https and every socket: `CONNECT host:port`, decided as a web address on that host and port */
  private async tunnel(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    this.hold(socket);
    socket.on("error", () => socket.destroy());
    const target = /^([^\s/]+):(\d{1,5})$/.exec(request.url ?? "");
    const reached = target === null ? "invalid" : await reach(`https://${target[1]}:${target[2]}/`, this.rules);
    if (typeof reached === "string") {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const upstream = connect({ host: reached.host, port: reached.port, lookup: pinned(reached.addresses), autoSelectFamily: true }, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    this.hold(upstream);
    upstream.on("error", () => { socket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n"); });
    socket.once("close", () => upstream.destroy());
    upstream.once("close", () => socket.destroy());
  }

  /** plain http: one request, decided on its own (a kept-alive connection to the proxy may carry another site's next) */
  private async forward(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const address = request.url ?? "";
    const reached = /^http:\/\//i.test(address) ? await reach(address, this.rules) : "invalid";
    if (typeof reached === "string") {
      response.writeHead(403, { "content-type": "text/plain" }).end(`Ovis does not load this address (${reached}).`);
      return;
    }
    // the browser gave up on it while its address was looked up
    if (response.destroyed) return;
    const url = new URL(address);
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(request.headers)) if (value !== undefined && !HOP.has(name)) headers[name] = value;
    const upstream = httpRequest({ host: reached.host, port: reached.port, lookup: pinned(reached.addresses), method: request.method, path: `${url.pathname}${url.search}`, headers, agent: false }, (answer) => {
      const kept: Record<string, string | string[]> = {};
      for (const [name, value] of Object.entries(answer.headers)) if (value !== undefined && !HOP.has(name)) kept[name] = value;
      response.writeHead(answer.statusCode ?? 502, kept);
      answer.pipe(response);
    });
    upstream.on("error", () => { if (!response.headersSent) response.writeHead(502).end(); else response.destroy(); });
    // ended with the proxy, and when the browser gives up on it before it is answered whole (a site that never answers)
    upstream.on("socket", (socket) => this.hold(socket));
    response.once("close", () => { if (!response.writableFinished) upstream.destroy(); });
    request.pipe(upstream);
  }
}
