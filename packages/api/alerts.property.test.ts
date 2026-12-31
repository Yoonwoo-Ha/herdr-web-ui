import { afterEach, beforeEach, expect, it, jest, type Mock, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import webpush from "web-push";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Alert, AlertDevice } from "../wire/v1.ts";
import { Disk, type Refusal } from "./disk.fixture.ts";
import type { Next } from "./index.ts";
import { leadsOut, meant } from "./lib/outside.fixture.ts";
import { type Agent, asks, played } from "./played.fixture.ts";

const DEVICES = ["phone", "laptop"] as const;
type Device = (typeof DEVICES)[number];
/** What happens next. `ends`: the device wants no alerts any more; `leaves`: its browser has given the address up. */
type Step = { does: "asks" | "answered" | "anew" } | { does: "waits"; seconds: number } | { does: "opens" | "ends" | "leaves"; device: Device }
  | { does: "disk"; refuses: Refusal | null } | { does: "service"; says: number | null };

/** Any key of that curve will do, as nobody reads here what is sent. */
const KEYS = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
const deviceAt = (endpoint: string): AlertDevice => ({ endpoint, keys: KEYS, language: "en", wishes: { questions: true, finished: "always", failed: true }, over: true });
const addressOf = (device: Device): string => `https://push.example/${device}`;

let folder: string, service: Mock<typeof fetch>, resolves: ReturnType<typeof leadsOut>, sealed: Mock<typeof webpush.generateRequestDetails>, warned: Mock<typeof console.warn>;
beforeEach(() => {
  jest.useFakeTimers();
  service = spyOn(globalThis, "fetch");
  resolves = leadsOut();
  // what only the device can read is told as it is
  sealed = spyOn(webpush, "generateRequestDetails").mockImplementation(((_: unknown, text: string) => ({ body: Buffer.from(text), headers: {} })) as never);
  warned = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { for (const spy of [service, resolves, sealed, warned]) spy.mockRestore(); jest.useRealTimers(); });

const pass = async (seconds: number): Promise<void> => {
  for (let i = 0; i <= seconds; i++) { if (i > 0) jest.advanceTimersByTime(1_000); for (let turn = 0; turn < 60; turn++) await Promise.resolve(); }
};

const device = fc.constantFrom(...DEVICES);
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.constant<Step>({ does: "asks" }) }, { weight: 2, arbitrary: fc.constant<Step>({ does: "answered" }) }, { weight: 1, arbitrary: fc.constant<Step>({ does: "anew" }) },
  { weight: 4, arbitrary: fc.integer({ min: 1, max: 40 }).map((seconds): Step => ({ does: "waits", seconds })) },
  { weight: 4, arbitrary: fc.record({ does: fc.constantFrom("opens", "opens", "ends", "leaves"), device }) as fc.Arbitrary<Step> },
  { weight: 3, arbitrary: fc.constantFrom<Refusal | null>("open", "write", "flush", "rename", null).map((refuses): Step => ({ does: "disk", refuses })) },
  { weight: 3, arbitrary: fc.constantFrom(201, 400, 429, 500, null).map((says): Step => ({ does: "service", says })) },
);

// bun's runner fails a test for a promise that breaks and that nobody waits for, which ends Ovis
it("goes on whatever cannot be written or sent: each question calls a device once, and no address that is gone is asked again (#2140)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(step, { maxLength: 10 }), async (steps) => {
    jest.clearAllTimers();
    folder = mkdtempSync(join(tmpdir(), "alerts-"));
    using disk = new Disk(folder);
    const now: Agent = { status: "working", since: Date.now(), asks: null, opens: null };
    let next: Next = played(folder, now), questions = 0, says: number | null = 201, wasFull = false;
    /** The addresses their browsers have given up, those of which this Ovis has heard so, and the devices that it told that they get no more. */
    const left = new Set<Device>(), heard = new Set<Device>(), ended = new Set<Device>();
    const called: string[] = [], wrongly: string[] = [];
    service.mockImplementation((async (at: string, { body, ...init }: { body: Uint8Array; headers: Record<string, string> }) => {
      const to = meant(at, init), device = DEVICES.find((one) => addressOf(one) === to)!, alert = JSON.parse(Buffer.from(body).toString()) as Alert;
      if (heard.has(device) || ended.has(device)) wrongly.push(`${device}: ${alert.kind}`);
      if (left.has(device)) { heard.add(device); return new Response(null, { status: 410 }); }
      if (says === null) throw new Error("The push service cannot be reached");
      if (says === 201 && alert.kind === "call") called.push(`${device}: ${alert.text}`);
      return new Response(null, { status: says });
    }) as unknown as typeof fetch);
    // a page asks for the key first, and says so where Ovis cannot do it
    const opens = async (device: Device): Promise<void> => { try { await asks(next, "GET", "alerts"); if ((await asks(next, "PUT", "alerts", deviceAt(addressOf(device)))).ok) ended.delete(device); } catch { /* the person is told */ } };
    const ends = async (device: Device): Promise<void> => { try { if ((await asks(next, "DELETE", `alerts?endpoint=${encodeURIComponent(addressOf(device))}`)).ok) ended.add(device); } catch { /* and here */ } };
    const turns = (status: Agent["status"], question: string | null): void => { Object.assign(now, { status, since: Date.now(), asks: question }); };
    try {
      for (const step of steps) switch (step.does) {
        case "asks": turns("blocked", `Question ${++questions}?`); break;
        case "answered": turns("working", null); break;
        case "waits": await pass(step.seconds); break;
        case "opens": await opens(step.device); break;
        case "ends": await ends(step.device); break;
        case "leaves": left.add(step.device); break;
        case "disk": disk.refuses = step.refuses; wasFull ||= step.refuses !== null; break;
        case "service": says = step.says; break;
        case "anew":
          await next.stop();
          jest.clearAllTimers();
          next = played(folder, now);
          // what could not be written down is not known any more
          if (wasFull) { heard.clear(); called.length = 0; }
      }
      await pass(1);
      disk.refuses = null;
      says = 201;
      for (const device of DEVICES) await opens(device);
      turns("blocked", "The last question?");
      await pass(12);
      expect({ wrongly, twice: called.filter((one, i) => called.indexOf(one) !== i) }).toEqual({ wrongly: [], twice: [] });
      expect(called.filter((one) => one.endsWith("The last question?")).sort()).toEqual(DEVICES.filter((device) => !left.has(device)).map((device) => `${device}: The last question?`).sort());
    } finally { await next.stop(); rmSync(folder, { recursive: true, force: true }); }
  }), {
    numRuns: 60,
    examples: [
      // a question calls in a folder that cannot be written, and another one is answered there
      [[{ does: "opens", device: "phone" }, { does: "disk", refuses: "open" }, { does: "asks" }, { does: "waits", seconds: 12 }, { does: "answered" }, { does: "waits", seconds: 2 }]],
      [[{ does: "opens", device: "phone" }, { does: "leaves", device: "phone" }, { does: "disk", refuses: "write" }, { does: "asks" }, { does: "waits", seconds: 12 }, { does: "asks" }, { does: "waits", seconds: 12 }]],
      // told before Ovis was started anew, and answered meanwhile
      [[{ does: "opens", device: "phone" }, { does: "asks" }, { does: "waits", seconds: 12 }, { does: "answered" }, { does: "anew" }, { does: "disk", refuses: "write" }, { does: "waits", seconds: 12 }]],
      // that a device wants no more cannot be written down, and whoever said so hears that
      [[{ does: "opens", device: "phone" }, { does: "disk", refuses: "write" }, { does: "ends", device: "phone" }, { does: "asks" }, { does: "waits", seconds: 12 }]],
    ],
  });
});

it("calls for the end of a turn that took a minute and for none that was shorter, also where for a while before nobody knew what the agent did (#5444)", async () => {
  /** So long it works, of which it is told so much later when that began, and so long nobody knows whether it still does; `told`: that it is over is told then, or only its next turn. */
  const turn = fc.record({ works: fc.oneof(fc.integer({ min: 1, max: 10 }), fc.integer({ min: 62, max: 90 })), late: fc.nat({ max: 3 }), unsure: fc.nat({ max: 5 }), told: fc.boolean() });
  await fc.assert(fc.asyncProperty(fc.array(turn, { minLength: 1, maxLength: 3 }), fc.boolean(), async (turns, isDated) => {
    jest.clearAllTimers();
    folder = mkdtempSync(join(tmpdir(), "alerts-"));
    const now: Agent = { status: "idle", since: Date.now(), asks: null, opens: null }, next = played(folder, now);
    const does = async (status: Agent["status"], seconds: number, since: Agent["since"]): Promise<void> => { if (seconds > 0) { Object.assign(now, { status, since }); await pass(seconds); } };
    service.mockImplementation((async () => new Response(null, { status: 201 })) as unknown as typeof fetch);
    service.mockClear();
    try {
      const device = deviceAt(addressOf("phone"));
      await asks(next, "PUT", "alerts", { ...device, wishes: { ...device.wishes, finished: "long" } });
      let calls = 0, longest = 0;
      for (const { works, late, unsure, told } of turns) {
        const began = Date.now(), before = Math.min(late, works - 1);
        await does("working", before, undefined);
        await does("working", works - before, isDated ? began : undefined);
        // where nobody ever tells when it began, turns without a rest that was told between them are one: three short ones still take less than a minute
        longest = isDated ? works : Math.max(longest, works);
        // one that ends and begins under the same word is one long turn to everybody
        await does("unknown", told ? unsure : unsure + 1, Date.now());
        if (told) await does("done", 75, Date.now());
        if (told && longest > 60) calls += 1;
        if (told) longest = 0;
      }
      expect(service).toHaveBeenCalledTimes(calls);
    } finally { await next.stop(); rmSync(folder, { recursive: true, force: true }); }
  }), { numRuns: 20, examples: [
    [[{ works: 70, late: 0, unsure: 1, told: true }], true], [[{ works: 70, late: 0, unsure: 2, told: false }, { works: 5, late: 0, unsure: 0, told: true }], true],
    // when the short one began is told only after it was seen, or never
    [[{ works: 70, late: 0, unsure: 2, told: false }, { works: 5, late: 1, unsure: 0, told: true }], true], [[{ works: 70, late: 0, unsure: 2, told: false }, { works: 5, late: 0, unsure: 0, told: true }], false],
  ] });
});

/** An address as its push service hears it. */
interface Address { host: string; path: string[]; query: string }
const word = fc.stringMatching(/^[a-z][a-z\d]{0,6}$/), address: fc.Arbitrary<Address> = fc.record({ host: fc.tuple(word, fc.constantFrom("example", "push", "com")).map((all) => all.join(".")), path: fc.array(word, { minLength: 1, maxLength: 3 }), query: fc.constantFrom("", "?token=a", "?token=b") });
/** Another way to write the same one: a browser hands over one spelling only, and whoever knows the address any. */
interface Spelling { loud: boolean; port: boolean; detour: "" | "." | "x/.." | "x/y/../.."; slash: "/" | "\\"; user: "" | "me@"; end: "" | "#" | "#part"; around: "" | " " | "\n" }
const spelling: fc.Arbitrary<Spelling> = fc.record({
  loud: fc.boolean(), port: fc.boolean(), detour: fc.constantFrom("", ".", "x/..", "x/y/../.."), slash: fc.constantFrom("/", "\\"), user: fc.constantFrom("", "me@"), end: fc.constantFrom("", "#", "#part"), around: fc.constantFrom("", " ", "\n"),
});
const spelled = ({ host, path, query }: Address, { loud, port, detour, slash, user, end, around }: Spelling): string => {
  const start = `https://${user}${host}`;
  return `${around}${loud ? start.replace("https", "HTTPS").replace(host, host.toUpperCase()) : start}${port ? ":443" : ""}${slash}${[...detour ? [detour.replaceAll("/", slash)] : [], ...path].join(slash)}${query}${end}${around}`;
};
const PLAIN: Spelling = { loud: false, port: false, detour: "", slash: "/", user: "", end: "", around: "" };

it("takes no address again that its push service has given up, however that is written, and every other one (#2140)", async () => {
  await fc.assert(fc.asyncProperty(address, spelling, address, fc.boolean(), async (gone, other, next, anew) => {
    jest.clearAllTimers();
    folder = mkdtempSync(join(tmpdir(), "alerts-"));
    using _disk = new Disk(folder);
    const now: Agent = { status: "working", since: Date.now(), asks: null, opens: null };
    let ovis = played(folder, now);
    service.mockImplementation((async () => new Response(null, { status: 410 })) as unknown as typeof fetch);
    const takes = async (endpoint: string): Promise<number> => (await asks(ovis, "PUT", "alerts", deviceAt(endpoint))).status;
    try {
      expect(await takes(spelled(gone, PLAIN))).toBe(204);
      Object.assign(now, { status: "blocked", asks: "Proceed?" });
      await pass(12);
      expect(service).toHaveBeenCalled();
      if (anew) { await ovis.stop(); jest.clearAllTimers(); ovis = played(folder, now); }
      // one that names somebody too is of no push service, and is not taken at all
      expect(await takes(spelled(gone, other))).toBe(other.user ? 400 : 410);
      expect(await takes(spelled(next, other))).toBe(other.user ? 400 : spelled(next, PLAIN) === spelled(gone, PLAIN) ? 410 : 204);
    } finally { await ovis.stop(); rmSync(folder, { recursive: true, force: true }); }
  }), {
    numRuns: 40,
    examples: ([[{ end: "#part" }, "?token=b"], [{ loud: true, port: true, detour: "x/.." }, "?token=a"]] as const).map(([how, query]): [Address, Spelling, Address, boolean] => {
      const gone = { host: "push.example", path: ["notice", "123"], query: "?token=a" };
      return [gone, { ...PLAIN, ...how }, query === gone.query ? { ...gone, path: ["notice", "124"] } : { ...gone, query }, false];
    }),
  });
});
