import { afterEach, expect, it, jest, spyOn } from "bun:test";
import type { networkInterfaces } from "node:os";
import { isOutside, names, namesOutside, NotOutside, pastProxy, postOutside } from "./outside.ts";

const none = (() => ({})) as typeof networkInterfaces;
const spies: { mockRestore(): void }[] = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });
const leads = (...addresses: string[]): void => { spies.push(spyOn(names, "resolve").mockImplementation(async () => addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })))); };
const post = (address: string, signal = AbortSignal.timeout(5_000)): Promise<Response> => postOutside(address, { headers: { ttl: "1" }, body: new Uint8Array(3), signal });

it("knows this PC and any private network by each spelling of an address", () => {
  for (const address of ["127.0.0.1", "0.0.0.0", "10.1.2.3", "172.31.0.1", "192.168.0.1", "169.254.169.254", "100.100.1.1", "224.0.0.1", "192.0.2.1", "198.51.100.1", "203.0.113.1", "2001:db8::1", "255.255.255.255", "::", "::1", "::ffff:192.168.0.1", "::ffff:7f00:1", "::7f00:1", "fd7a:115c:a1e0::1", "fe80::1%eth0", "fec0::1", "ff02::1", "64:ff9b::a9fe:a9fe", "64:ff9b::192.168.0.1", "64:ff9b:1::1", "2002:c0a8:1::1", "router", ""])
    expect([address, isOutside(address, none)]).toEqual([address, false]);
  for (const address of ["142.250.1.1", "172.32.0.1", "100.128.0.1", "2606:4700::1111", "64:ff9b::8efa:101", "2002:8efa:101::1"]) expect([address, isOutside(address, none)]).toEqual([address, true]);
});

it("takes the neighbors of this PC for inside where they have public addresses, but not what a VPN answers for every name", () => {
  const own = (() => ({ eth0: [{ address: "2606:4700:5::2", cidr: "2606:4700:5::2/64", family: "IPv6" }, { address: "142.250.9.9", cidr: "142.250.9.9/24", family: "IPv4" }], tun: [{ address: "198.18.0.1", cidr: "198.18.0.1/15", family: "IPv4" }, { address: "10.9.0.2", cidr: "10.9.0.2/0", family: "IPv4" }] })) as unknown as typeof networkInterfaces;
  expect(["2606:4700:5::99", "142.250.9.1", "2002:8efa:901::1", "64:ff9b::8efa:901", "2606:4700:6::1", "142.250.1.1", "198.18.3.4"].map((address) => isOutside(address, own))).toEqual([false, false, false, false, true, true, true]);
});

it("takes this PC's own address in what a VPN answers with for this PC", () => {
  const own = (() => ({ tun: [{ address: "198.18.0.1", cidr: "198.18.0.1/30", family: "IPv4" }] })) as unknown as typeof networkInterfaces;
  expect(["198.18.0.1", "::ffff:198.18.0.1", "::ffff:c612:1", "198.18.0.2", "::ffff:198.18.0.2", "198.19.3.4"].map((address) => isOutside(address, own))).toEqual([false, false, false, true, true, true]);
});

it("takes only https and a name for the address of a push service", () => {
  expect(["https://fcm.googleapis.com/fcm/send/x", "https://web.push.apple.com/x", "https://push.example:8443/x"].map(namesOutside)).toEqual([true, true, true]);
  for (const address of ["http://push.example/", "https://127.0.0.1/", "https://[::1]/", "https://0x7f.1/", "https://localhost/", "https://a.localhost/", "https://router/", "https://nas.local/", "https://metadata.google.internal/", "https://me:pw@push.example/", "push"]) expect([address, namesOutside(address)]).toEqual([address, false]);
});

it("sends nothing to a name that leads inside, also where another of its addresses is outside", async () => {
  const sent = spyOn(globalThis, "fetch");
  spies.push(sent);
  for (const addresses of [["127.0.0.1"], ["142.250.1.1", "192.168.0.1"], ["::1"], []]) {
    leads(...addresses);
    expect(await post("https://push.example/admin").catch((error: unknown) => error)).toBeInstanceOf(NotOutside);
  }
  expect(sent).not.toHaveBeenCalled();
});

it("goes to the very address that was looked at, by the name for the certificate, and to the next one where nobody is", async () => {
  const tried: unknown[] = [];
  leads("2606:4700::1111", "142.250.1.1");
  spies.push(spyOn(globalThis, "fetch").mockImplementation((async (to: string, init: RequestInit & { tls: object }) => {
    tried.push([to, (init.headers as Record<string, string>)["host"], init.tls, init.redirect, init.keepalive]);
    if (tried.length === 1) throw Object.assign(new Error("refused"), { code: "ConnectionRefused" });
    return new Response(null, { status: 201 });
  }) as unknown as typeof fetch));
  expect((await post("https://push.example:8443/send/x?y=1")).status).toBe(201);
  expect(tried).toEqual(["142.250.1.1", "[2606:4700::1111]"].map((at) => [`https://${at}:8443/send/x?y=1`, "push.example:8443", { serverName: "push.example" }, "error", false]));
  expect(names.resolve).toHaveBeenCalledTimes(1);
});

it("goes on to the other kind of address where the first one is silent, and gives up with the whole request", async () => {
  jest.useFakeTimers();
  try {
    const tried: string[] = [];
    leads("142.250.1.1", "142.250.1.2", "2606:4700::1111");
    spies.push(spyOn(globalThis, "fetch").mockImplementation(((to: string, init: RequestInit) => {
      tried.push(new URL(to).hostname);
      return tried.length === 2 ? Promise.resolve(new Response(null, { status: 201 })) : new Promise((_, no) => { init.signal!.addEventListener("abort", () => { no(init.signal!.reason); }); });
    }) as unknown as typeof fetch));
    const answer = post("https://push.example/", new AbortController().signal);
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    jest.advanceTimersByTime(4_000);
    expect((await answer).status).toBe(201);
    expect(tried).toEqual(["142.250.1.1", "[2606:4700::1111]"]);
    const given = new AbortController();
    tried.push("");
    const ended = post("https://push.example/", given.signal).catch((error: unknown) => error);
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    given.abort(new Error("enough"));
    expect([(await ended as Error).message, tried.length]).toEqual(["enough", 4]);
  } finally { jest.useRealTimers(); }
});

it("goes past the proxy for the names that the person says", () => {
  for (const list of ["*", "push.example", ".push.example", "localhost, *.example", "example:443", "PUSH.example"]) expect([list, pastProxy("push.example", "", list)]).toEqual([list, true]);
  for (const list of ["", "ush.example", "example:8443", "a.push.example", "10.0.0.0/8"]) expect([list, pastProxy("push.example", "", list)]).toEqual([list, false]);
});

it("tells the request itself to go past the proxy, and only for such a name", async () => {
  const before = process.env["no_proxy"], given: unknown[] = [];
  leads("142.250.1.1");
  spies.push(spyOn(globalThis, "fetch").mockImplementation((async (_to: string, init: { proxy?: unknown }) => { given.push(init.proxy); return new Response(null, { status: 201 }); }) as unknown as typeof fetch));
  try {
    process.env["no_proxy"] = ".example";
    for (const address of ["https://push.example/", "https://push.test/"]) await post(address);
  } finally { if (before === undefined) delete process.env["no_proxy"]; else process.env["no_proxy"] = before; }
  expect(given).toEqual([false, undefined]);
});

it("does not wait for a name longer than for an answer", async () => {
  spies.push(spyOn(names, "resolve").mockImplementation(() => new Promise(() => {})));
  expect(await post("https://push.example/", AbortSignal.timeout(20)).catch(({ name }: Error) => name)).toBe("TimeoutError");
});
