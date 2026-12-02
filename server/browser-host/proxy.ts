/**
 * The one door every request of a server's own browser leaves the PC by (server/browser-host/chrome.ts starts it with
 * this as its proxy, loopback included): each page, frame, worker and socket of every tab, whoever opened it, is decided
 * here by shared/browser-policy.ts, as the desktop app's built-in browser decides its own. A name is resolved here, its
 * addresses checked, and the connection made to the address that was checked, so a name that resolves anew in between
 * (DNS rebinding) never reaches an address that was not.
 */
import { lookup } from "node:dns/promises";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { canonicalHost, decide, hostForm, machineHost, ovisAt, urlPort, type BrowserPolicy, type BrowserRefusal } from "../../shared/browser-policy.ts";

export interface ProxyRules {
  policy(): BrowserPolicy;
  /** this PC's own addresses outside loopback (shared/browser-policy.ts ownAddresses): refused at every port */
  ownAddresses(): readonly string[];
  /** every address a name resolves to */
  resolve?(host: string): Promise<string[]>;
}

const resolveAll = async (host: string): Promise<string[]> => (await lookup(host, { all: true, verbatim: true })).map(({ address }) => address);

/** whether one of `addresses` at `port` is an Ovis server saved by its name (a PC added by its tailnet name), as that name resolves now */
async function namedOvis(addresses: readonly string[], port: number, policy: BrowserPolicy, resolve: (host: string) => Promise<string[]>): Promise<boolean> {
  const wanted = new Set(addresses.map(hostForm));
  for (const server of policy.ovis) {
    const name = canonicalHost(server.host);
    if (server.port !== port || machineHost(name) === "localhost" || isIP(name.replace(/^\[|\]$/g, "")) !== 0) continue;
    // a name that does not resolve now is reached by no address
    const at = await resolve(name).catch(() => []);
    if (at.some((each) => wanted.has(hostForm(each)))) return true;
  }
  return false;
}

/** where a request for `address` may connect: the address checked and its port, or why it may not */
export async function reach(address: string, rules: ProxyRules): Promise<{ host: string; port: number } | BrowserRefusal> {
  const decision = decide(address, rules.policy());
  if (!decision.allowed) return decision.reason;
  const url = new URL(address);
  const host = canonicalHost(url.hostname), port = urlPort(url);
  if (rules.ownAddresses().includes(host)) return "ovis";
  const bare = host.replace(/^\[|\]$/g, "");
  const resolve = rules.resolve ?? resolveAll;
  if (isIP(bare) !== 0) return await namedOvis([bare], port, rules.policy(), resolve) ? "ovis" : { host: bare, port };
  // a loopback name is decided by the policy (a dev server is reached under it), and is this PC's alone
  if (machineHost(host) === "localhost") return { host: "127.0.0.1", port };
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
  if (resolved.some((each) => own.has(hostForm(each)) || ovisAt(hostForm(each), port, policy)) || await namedOvis(resolved, port, policy, resolve)) return "ovis";
  if (!decide(address, policy).allowed) return "blocked";
  return { host: resolved[0]!, port };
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
    const upstream = connect(reached.port, reached.host, () => {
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
    const upstream = httpRequest({ host: reached.host, port: reached.port, method: request.method, path: `${url.pathname}${url.search}`, headers, agent: false }, (answer) => {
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
