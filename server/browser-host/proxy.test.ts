import { describe, expect, it } from "bun:test";
import { createServer, type IncomingMessage } from "node:http";
import { connect } from "node:net";
import { PolicyProxy, reach, type ProxyRules } from "./proxy.ts";

const rules = (resolved: Record<string, string[]>): ProxyRules => ({
  policy: () => ({ blocked: ["bank.example"], ovis: [{ host: "localhost", port: 7420 }, { host: "100.64.0.9", port: 443 }, { host: "mypc.tailnet.ts.net", port: 7777 }] }),
  ownAddresses: () => ["192.168.1.20"],
  resolve: async (host) => resolved[host] ?? [],
});

describe("where the server browser's proxy connects", () => {
  it("connects to the addresses it checked, never ones resolved again", async () => {
    expect(await reach("https://site.example/", rules({ "site.example": ["93.184.216.34", "10.0.0.1"] }))).toEqual({ host: "site.example", addresses: ["93.184.216.34", "10.0.0.1"], port: 443 });
    expect(await reach("http://localhost:5173/", rules({}))).toEqual({ host: "127.0.0.1", addresses: ["127.0.0.1"], port: 5173 });
    // a link-local answer keeps its zone to be dialed, and is checked without it
    expect(await reach("https://printer.example/", rules({ "printer.example": ["fe80::1%en0", "192.0.2.30"] }))).toEqual({ host: "printer.example", addresses: ["fe80::1%en0", "192.0.2.30"], port: 443 });
  });

  it("refuses a name that resolves to this PC's own address or to an Ovis server, whatever the name", async () => {
    expect(await reach("https://rebind.example/", rules({ "rebind.example": ["192.168.1.20"] }))).toBe("ovis");
    expect(await reach("https://rebind.example/", rules({ "rebind.example": ["8.8.8.8", "100.64.0.9"] }))).toBe("ovis");
    expect(await reach("http://rebind.example:7420/", rules({ "rebind.example": ["127.0.0.1"] }))).toBe("ovis");
    // an IPv4-mapped answer in its dotted form, behind one that cannot be reached: the next tried is checked as the IPv4 it is
    expect(await reach("https://rebind.example/", rules({ "rebind.example": ["203.0.113.1", "::ffff:192.168.1.20"] }))).toBe("ovis");
    expect(await reach("http://rebind.example:7420/", rules({ "rebind.example": ["203.0.113.1", "::ffff:127.0.0.1"] }))).toBe("ovis");
    expect(await reach("http://192.168.1.20:3000/", rules({}))).toBe("ovis");
    expect(await reach("http://localhost:7420/", rules({}))).toBe("ovis");
  });

  it("refuses a PC saved by its name at any address it has, as an address or under another name", async () => {
    const named = { "mypc.tailnet.ts.net": ["100.64.0.5", "fd7a:115c:a1e0::5"] };
    expect(await reach("http://100.64.0.5:7777/", rules(named))).toBe("ovis");
    expect(await reach("http://[::ffff:6440:5]:7777/", rules(named))).toBe("ovis");
    expect(await reach("http://[fd7a:115c:a1e0::5]:7777/", rules(named))).toBe("ovis");
    expect(await reach("http://other.example:7777/", rules({ ...named, "other.example": ["100.64.0.5"] }))).toBe("ovis");
    // its other ports, and other addresses at that port, are sites
    expect(await reach("http://100.64.0.5:3000/", rules(named))).toEqual({ host: "100.64.0.5", addresses: ["100.64.0.5"], port: 3000 });
    expect(await reach("http://100.64.0.6:7777/", rules(named))).toEqual({ host: "100.64.0.6", addresses: ["100.64.0.6"], port: 7777 });
    // a PC saved by name at a public address is refused there too, as an address or under another name
    const open = { "mypc.tailnet.ts.net": ["203.0.113.5"], "alias.example": ["203.0.113.5"] };
    expect(await reach("http://203.0.113.5:7777/", rules(open))).toBe("ovis");
    expect(await reach("http://alias.example:7777/", rules(open))).toBe("ovis");
  });

  it("refuses blocked sites and what is no web address", async () => {
    expect(await reach("https://login.bank.example/", rules({ "login.bank.example": ["93.184.216.34"] }))).toBe("blocked");
    expect(await reach("file:///etc/passwd", rules({}))).toBe("scheme");
    expect(await reach("https://nowhere.example/", rules({}))).toBe("invalid");
  });
});

describe("the server browser's proxy reaching a site", () => {
  it("tries the next address checked when the first cannot be reached, as a PC with no IPv6 route needs (https and http)", async () => {
    const site = createServer((_request, response) => response.end("the site"));
    await new Promise<void>((listening) => site.listen(0, "127.0.0.1", listening));
    const sitePort = (site.address() as { port: number }).port;
    // the site's IPv6 address first, as a Mac's resolver gives it: nothing answers there
    const proxy = new PolicyProxy(rules({ "site.example": ["::1", "127.0.0.1"] }));
    const port = await proxy.start();
    const request = `GET / HTTP/1.1\r\nHost: site.example:${sitePort}\r\nConnection: close\r\n\r\n`;
    /** all a browser hears for `said` until the proxy closes, `then` sent once its first answer came (a tunnel's request) */
    const exchange = (said: string, then?: string) => new Promise<string>((done, failed) => {
      const browser = connect(port, "127.0.0.1");
      let heard = "";
      browser.on("data", (chunk) => {
        if (heard === "" && then !== undefined) browser.write(then);
        heard += chunk.toString();
      });
      browser.on("error", failed);
      browser.on("close", () => done(heard));
      browser.write(said);
    });
    try {
      const tunnelled = await exchange(`CONNECT site.example:${sitePort} HTTP/1.1\r\nHost: site.example:${sitePort}\r\n\r\n`, request);
      expect(tunnelled).toStartWith("HTTP/1.1 200 Connection Established\r\n\r\nHTTP/1.1 200 OK");
      expect(tunnelled).toEndWith("the site");
      const forwarded = await exchange(request.replace("GET /", `GET http://site.example:${sitePort}/`));
      expect(forwarded).toStartWith("HTTP/1.1 200 OK");
      expect(forwarded).toEndWith("the site");
    } finally {
      proxy.stop();
      site.closeAllConnections();
      site.close();
    }
  });
});

describe("the server browser's proxy on plain http", () => {
  it("lets go of a site that never answers once the browser gives up on it", async () => {
    // a site that takes the request and never answers
    const asked = Promise.withResolvers<IncomingMessage>();
    const site = createServer((request) => asked.resolve(request));
    await new Promise<void>((listening) => site.listen(0, "127.0.0.1", listening));
    const proxy = new PolicyProxy(rules({}));
    const port = await proxy.start();
    try {
      const sitePort = (site.address() as { port: number }).port;
      const browser = connect(port, "127.0.0.1");
      browser.write(`GET http://127.0.0.1:${sitePort}/slow HTTP/1.1\r\nHost: 127.0.0.1:${sitePort}\r\n\r\n`);
      const request = await asked.promise;
      const released = new Promise<void>((done) => request.socket.once("close", () => done()));
      browser.destroy();
      await Promise.race([released, new Promise((_, failed) => setTimeout(() => failed(new Error("the site's connection stayed open")), 5000))]);
    } finally {
      proxy.stop();
      site.closeAllConnections();
      site.close();
    }
  });
});
