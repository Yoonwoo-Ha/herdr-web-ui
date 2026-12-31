import { afterAll, beforeAll, expect, it, type Mock, spyOn } from "bun:test";
import { fc } from "../../protocol/property.test-helpers.ts";
import { names, NotOutside, postOutside } from "./outside.ts";

const numberOf = (address: string): number => address.split(".").reduce((all, part) => all * 256 + Number(part), 0), dotted = (address: number): string => [24, 16, 8, 0].map((by) => (address >>> by) & 255).join(".");
/** Any address in one of these networks, each by its first one and by how many bits of that all in it have. */
const inOne = (networks: readonly (readonly [string, number])[]) => fc.constantFrom(...networks).chain(([first, bits]) => fc.integer({ min: 0, max: 2 ** (32 - bits) - 1 }).map((own) => dotted(numberOf(first) + own)));
const groups = (address: string): string => { const all = numberOf(address); return `${Math.floor(all / 65_536).toString(16)}:${(all % 65_536).toString(16)}`; };
/** The same place by the spellings that IPv6 has for an address of IPv4. */
const carried = fc.constantFrom((address: string) => address, (address: string) => address, (address: string) => `::ffff:${address}`, (address: string) => `::ffff:${groups(address)}`, (address: string) => `64:ff9b::${groups(address)}`, (address: string) => `2002:${groups(address)}::1`);

/** Where a name leads: to this PC or into a private network, or to a place on the internet. */
interface Place { address: string; inside: boolean }
const place: fc.Arbitrary<Place> = fc.oneof(
  { weight: 3, arbitrary: fc.tuple(inOne([["17.0.0.0", 8], ["142.250.0.0", 15], ["100.128.0.0", 9], ["172.32.0.0", 11], ["192.169.0.0", 16]]), carried).map(([address, as]) => ({ address: as(address), inside: false })) },
  { weight: 1, arbitrary: fc.constantFrom("2606:4700::1111", "2a00:1450:4001:81b::200a", "2620:149:a44::1").map((address) => ({ address, inside: false })) },
  { weight: 1, arbitrary: fc.tuple(inOne([["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 4]]), carried).map(([address, as]) => ({ address: as(address), inside: true })) },
  { weight: 1, arbitrary: fc.constantFrom("::", "::1", "fd7a:115c:a1e0::1", "fc00::5", "fe80::1", "fe80::1%eth0", "ff02::1").map((address) => ({ address, inside: true })) },
);
/** What a device says of itself where its alerts go. `named`: that may be a push service at all. */
interface Said { host: string; port: string; rest: string; user: string; scheme: string; named: boolean }
const word = fc.stringMatching(/^[a-z][a-z\d-]{0,6}[a-z\d]$/), said: fc.Arbitrary<Said> = fc.record({
  host: fc.oneof({ weight: 4, arbitrary: fc.tuple(word, fc.constantFrom("example", "com", "test")).map((all) => all.join(".")) }, { weight: 1, arbitrary: fc.constantFrom("localhost", "a.localhost", "router", "nas.local", "metadata.google.internal", "127.0.0.1", "2130706433", "0x7f.1", "[::1]", "142.250.1.1") }),
  port: fc.constantFrom("", ":8443"), rest: fc.constantFrom("/", "/send/x", "/router-admin/reboot?now=1"), user: fc.constantFrom("", "", "", "me@", "me:pw@"), scheme: fc.constantFrom("https", "https", "https", "http"),
}).map((one) => ({ ...one, named: one.scheme === "https" && one.user === "" && /\.(?:example|com|test)$/.test(one.host) }));
const EXAMPLE: Said = { host: "push.example", port: "", rest: "/router-admin/reboot", user: "", scheme: "https", named: true };

let resolve: Mock<typeof names.resolve>, service: Mock<typeof fetch>;
beforeAll(() => { resolve = spyOn(names, "resolve"); service = spyOn(globalThis, "fetch"); });
afterAll(() => { resolve.mockRestore(); service.mockRestore(); });

it("sends to the address that a device named nowhere but to where its name leads on the internet, and nothing at all where any of that is in the PC's own network (#8987)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(place, { maxLength: 4 }), fc.nat(4), said, async (places, away, { scheme, user, host, port, rest, named }) => {
    const went: { at: string; init: BunFetchRequestInit }[] = [];
    let asked = 0;
    // whoever has the name may say something else as soon as it was looked at
    resolve.mockImplementation(async () => (asked++ > 0 ? ["127.0.0.1"] : places.map(({ address }) => address)).map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
    service.mockImplementation((async (at: string, init: BunFetchRequestInit) => { if (went.push({ at, init }) <= away) throw Object.assign(new Error("Nobody is there"), { code: "ECONNREFUSED" }); return new Response(null, { status: 201 }); }) as unknown as typeof fetch);
    const answer: unknown = await postOutside(`${scheme}://${user}${host}${port}${rest}`, { headers: { ttl: "1" }, body: new Uint8Array(3), signal: AbortSignal.timeout(30_000) }).catch((error: unknown) => error);
    expect(asked).toBe(named ? 1 : 0);
    if (!named || places.length === 0 || places.some(({ inside }) => inside)) return expect([went, answer instanceof NotOutside]).toEqual([[], true]);
    const hosts = new Set(places.map(({ address }) => new URL(`https://${address.includes(":") ? `[${address}]` : address}`).hostname)), all = went.map(({ at }) => new URL(at));
    // each of them once, until somebody is there
    expect([went.length, all.filter(({ hostname }) => !hosts.has(hostname))]).toEqual([Math.min(away + 1, places.length), []]);
    for (const [n, { init }] of went.entries()) {
      expect([all[n]!.protocol, all[n]!.port, all[n]!.pathname + all[n]!.search]).toEqual(["https:", port.slice(1), rest]);
      // the certificate has to be that of the name, and whoever answers sends it nowhere else
      expect(init).toMatchObject({ method: "POST", redirect: "error", keepalive: false, headers: { host: host + port, ttl: "1" }, tls: { serverName: host } });
    }
    expect(away < places.length ? (answer as Response).status : (answer as { code: string }).code).toBe(away < places.length ? 201 : "ECONNREFUSED");
  }), { examples: [
    // by its number, by a name of this PC's, and by one that somebody lets lead there, alone or beside a place outside
    [[], 0, { ...EXAMPLE, host: "127.0.0.1", port: ":8443", named: false }], [[{ address: "127.0.0.1", inside: true }], 0, { ...EXAMPLE, host: "localhost", named: false }],
    [[{ address: "127.0.0.1", inside: true }], 0, EXAMPLE], [[{ address: "142.250.1.1", inside: false }, { address: "192.168.0.1", inside: true }], 0, EXAMPLE], [[{ address: "::ffff:7f00:1", inside: true }], 0, EXAMPLE],
    // and one that is outside as long as somebody looks
    [[{ address: "142.250.1.1", inside: false }], 1, EXAMPLE],
  ] });
});
