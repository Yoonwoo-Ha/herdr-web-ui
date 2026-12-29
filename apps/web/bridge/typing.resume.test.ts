/**
 * What somebody types while the relay's connection goes and comes back, through all that carries it on a phone: the
 * terminal (apps/web/client/terminal/connection.ts), its socket (LateSocket, holdBack), PhonePc and the real RelayTransport,
 * over tapped carriers to a real session of the PC. Only the PC's terminal is a script. It counts what it typed for each
 * viewer, as packages/wire/v1.ts says of TerminalWord. What a stream keeps by itself stands in
 * apps/web/bridge/lib/relay/transport.resume.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { type Grid, TerminalConnection } from "../client/terminal/connection.ts";
import type { TerminalWord, ViewerWord } from "../../../packages/wire/v1.ts";
import { cutAndResume, type Harness, holdAnswer, holdProof, holdTyping, paused, resumeHooks, type Served, setup, signal, type Tap, until, withhold } from "./lib/relay/resume.fixture.ts";
import type { OtherPcCandidate, OtherPcTransport } from "./lib/relay/otherPc.ts";
import { PhonePc } from "./pcs.ts";
import { LateSocket } from "./socket.ts";

resumeHooks();

/** The terminal on the PC. */
class There {
  /** All that was typed into it. */
  typed = "";
  /** It does not say what it typed. */
  silent = false;
  /** The room each viewer said it has, as it came or later. */
  readonly rooms: string[] = [];
  /** How many look at it now, and how many ever came. */
  looking = 0;
  came = 0;
  readonly #counts = new Map<string, number>();

  readonly serve = (stream: Served): void => {
    const asked = new URL(stream.request.target, "http://pc.test").searchParams, viewer = asked.get("viewer")!, known = asked.has("mark");
    if (!known) this.#counts.set(viewer, 0);
    this.came++;
    this.looking++;
    this.rooms.push(`${asked.get("columns")}x${asked.get("rows")}`);
    const says = (word: TerminalWord): void => { if (stream.live) stream.send(JSON.stringify(word)); };
    stream.onMessage = (raw) => {
      const word = typeof raw === "string" ? JSON.parse(raw) as ViewerWord : null;
      if (typeof raw !== "string") {
        this.typed += new TextDecoder().decode(raw);
        this.#counts.set(viewer, this.#counts.get(viewer)! + raw.length);
      }
      if (word?.type === "size") this.rooms.push(`${word.columns}x${word.rows}`);
      if (!this.silent && (word === null || word.type === "there")) says({ type: "typed", bytes: this.#counts.get(viewer)! });
      signal();
    };
    stream.onClose = () => { this.looking--; signal(); };
    stream.accept();
    says({ type: "here", mark: "one", typed: known ? this.#counts.get(viewer)! : null, goes_on: false, types: true });
    says({ type: "screen", columns: 80, rows: 24, yours: false });
    stream.send(new TextEncoder().encode("$ "));
    says({ type: "shown" });
    signal();
  };
}

const names = ["window", "document", "location", "localStorage", "WebSocket"] as const, had = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
const real = Date.now.bind(Date), now = spyOn(Date, "now");
/** Time that has gone by, though nobody waits for it here; and whether the screen asks for a password. */
let ahead = 0, masked = false, lines: TerminalConnection[] = [];
/** How many sockets were asked for. */
let asked = 0;
beforeEach(() => {
  [ahead, masked, lines, asked] = [0, false, [], 0];
  now.mockImplementation(() => real() + ahead);
  const stand = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
  stand("window", new EventTarget());
  stand("document", Object.assign(new EventTarget(), { hidden: false, visibilityState: "visible", hasFocus: () => true }));
  stand("location", { origin: "http://phone.test" });
  stand("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});
afterEach(() => {
  for (const line of lines) line.close();
  now.mockReset();
  for (const [name, was] of had) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
});

const isLive = (line: TerminalConnection): boolean => line.line().state === "live" && line.line().caught;
/** Somebody sits before the terminal, on a phone that is connected. */
async function sits(more: { wall?: boolean } = {}) {
  const there = new There(), h = await setup({ ...more, serves: there.serve });
  // what the clock of the connection counts goes by for the terminal too
  const advance = h.clock.advance.bind(h.clock);
  h.clock.advance = (ms) => { ahead += ms; advance(ms); };
  const phone = new PhonePc({ server_id: h.offer.server_id } as OtherPcCandidate, () => {}, () => async () => h.transport as unknown as OtherPcTransport);
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, writable: true, value: Object.assign(function (url: string) {
    const { pathname, search } = new URL(url);
    asked++;
    signal();
    return new LateSocket((over) => phone.openSocket(pathname + search, over));
  }, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 }) });
  const opens = (grid: Grid = { columns: 80, rows: 24 }): TerminalConnection => {
    const line = new TerminalConnection("/v1/panes/p/terminal", { show: async () => {}, print: async () => {}, resized() {} }, grid, 0, "always", { hasAgent: () => false, hides: () => masked, question: () => null });
    lines.push(line);
    line.subscribe(signal);
    return line;
  };
  const line = opens();
  await until(() => isLive(line), "the terminal");
  return {
    h, there, line, opens,
    press: (...keys: string[]): void => { for (const key of keys) line.type(new TextEncoder().encode(key), masked); },
    held: (): string | null => line.line().held,
    back: (): Promise<void> => until(() => isLive(line), "the terminal, live again"),
    /** The machine slept: only what counts the time of day knows. */
    sleeps: (ms: number): void => { h.sleep(ms); ahead += ms; },
  };
}
type Sits = Awaited<ReturnType<typeof sits>>;

/** Presses `key` with its frame kept from the PC, cuts, and returns once the resumed carrier is provisional with its proof held. */
async function provisional({ h, line, press }: Sits, key: string | null = "a"): Promise<{ tap: Tap; deadline: number }> {
  if (key !== null) {
    holdTyping(h.live);
    press(key);
    await until(() => h.live.kept.toPc.length > 0, "the key in flight");
  }
  const shown = h.provisional(), tap = await cutAndResume(h, { setup: holdProof }), { deadline } = await shown;
  await until(() => tap.kept.toPhone.length > 0, "the PC's proof, held");
  expect([line.line().state, h.transport.route]).toEqual(["lost", undefined]);
  return { tap, deadline };
}
/** As `provisional`, with no key in flight, and the terminal has asked for its next socket, which waits for the connection. */
async function waits(s: Sits): Promise<Tap> {
  const before = asked, { tap } = await provisional(s, null);
  await until(() => asked > before, "the terminal's next socket");
  return tap;
}
/** The session is over, and the next connection is a new one. */
const anew = (h: Harness): Promise<void> => until(() => {
  if (paused(h)) h.clock.advance(0);
  return h.opened("e2ee_hello") === 2 && h.transport.route !== undefined;
}, "the new connection");
/** The PC forgets the session. */
async function forgotten(h: Harness, tap: Tap): Promise<void> {
  h.table.endAll();
  tap.cut();
  await anew(h);
}
/** The connection is gone for `gap` ms: after a short one it goes on as it was, and after a long one it does not where something was on its way. */
async function isAway({ h, back }: Sits, gap: number): Promise<void> {
  h.plans.relay.push({}, {});
  h.network.down = true;
  h.live.cut();
  await until(() => paused(h), "the first attempt's pause");
  h.clock.advance(gap);
  h.network.down = false;
  h.transport.reconnectNow();
  if (gap > 2_000) await anew(h);
  await back();
  expect(h.opened("e2ee_hello")).toBe(gap > 2_000 ? 2 : 1);
}

describe("what was on its way as the connection went", () => {
  for (const [what, hides] of [["a letter", false], ["a letter of a password", true]] as const) for (const gap of [1_000, 3_000]) {
    it(`${what}, with a gap of ${gap / 1000} s: ${gap < 2_000 ? "it comes late on the same connection, once" : hides ? "a new connection, and it is left to the person" : "a new connection, and the terminal types it there, once"}`, async () => {
      const s = await sits(), { h, there } = s;
      masked = hides;
      holdTyping(h.live);
      s.press("x");
      await until(() => h.live.kept.toPc.length > 0, "the letter in flight");
      await isAway(s, gap);
      if (gap < 2_000 || !hides) await until(() => there.typed !== "", "the letter there");
      await h.record();
      expect([there.typed, s.held()]).toEqual(gap > 2_000 && hides ? ["", "•"] : ["x", null]);
    });
  }

  it("a letter that the PC has typed, its word on that lost with the connection: it is not typed again", async () => {
    for (const gap of [1_000, 3_000]) {
      const s = await sits(), { h, there } = s;
      h.live.rule = (direction, data) => direction === "toPhone" && typeof data !== "string" ? "hold" : "pass";
      s.press("x");
      await until(() => there.typed === "x" && h.live.kept.toPhone.length > 0, "the letter there, and the PC's word on it held");
      await isAway(s, gap);
      s.press("y");
      await until(() => there.typed.endsWith("y"), "the next letter");
      expect([there.typed, s.held()]).toEqual(["xy", null]);
    }
  });

  it("an Enter whose connection was gone for 3 s is pressed by nobody but the person", async () => {
    const s = await sits(), { h, there } = s;
    holdTyping(h.live);
    s.press("l", "s", "\r");
    await until(() => h.live.kept.toPc.length > 0, "the line in flight");
    await isAway(s, 3_000);
    await until(() => there.typed.length === 2, "the letters");
    await h.record();
    expect([there.typed, s.held()]).toEqual(["ls", "⏎"]);
    s.line.settle(true);
    await until(() => there.typed.endsWith("\r"), "the Enter that the person sends");
    expect([there.typed, s.held()]).toEqual(["ls\r", null]);
  });
});

describe("what is typed while the connection comes back", () => {
  it("nothing goes before the PC's proof. Then it goes once, in order, after what was in flight and before what follows, up to its Enter", async () => {
    const s = await sits(), { h, there } = s, { tap } = await provisional(s);
    s.press("ls", "\r", "pwd");
    // before the proof: the tap saw one record from the phone on the new carrier, its receipt
    expect([tap.records.toPc, there.typed]).toEqual([1, ""]);
    tap.release("toPhone");
    await s.back();
    await until(() => there.typed.length === 3, "the letters");
    // the shell has not been seen since: what came after the Enter waits behind it, and so does what is typed now
    s.press("x");
    await h.record();
    expect([there.typed, s.held()]).toEqual(["als", "⏎••••"]);
    s.line.settle(true);
    await until(() => there.typed.length === 8, "all of it");
    expect(there.typed).toBe("als\rpwdx");
  });

  it("the PC has forgotten the session: what was in flight comes on the new connection, once, and what was typed since behind it", async () => {
    const s = await sits(), { h, there } = s, { tap } = await provisional(s);
    s.press("ls", "\r", "pwd");
    await forgotten(h, tap);
    await s.back();
    await until(() => there.typed.length === 3, "the letters");
    await h.record();
    expect([there.typed, s.held()]).toEqual(["als", "⏎•••"]);
  });

  it("the connection goes once more before the proof: what was in flight arrives once", async () => {
    const s = await sits(), { h, there } = s, { tap } = await provisional(s);
    s.press("ls", "\r");
    const next = h.next("relay");
    tap.cut();
    await next;
    await s.back();
    await until(() => there.typed.length === 3, "the letters");
    await h.record();
    expect([there.typed, s.held(), h.opened("e2ee_hello")]).toEqual(["als", "⏎", 1]);
  });

  it("keys pressed before any connection answers, and before its proof, wait together", async () => {
    const s = await sits(), { h, there } = s, tap = await cutAndResume(h, { setup: holdAnswer });
    await until(() => s.line.line().state === "lost", "the word that the connection is gone");
    s.press("k");
    expect(s.held()).toBe("k");
    const shown = h.provisional();
    holdProof(tap);
    tap.releaseWhere("toPhone", (data) => typeof data === "string");
    await shown;
    s.press("m");
    expect([there.typed, s.held()]).toEqual(["", "km"]);
    tap.release("toPhone");
    await s.back();
    await until(() => there.typed.length === 2, "the letters");
    expect([there.typed, s.held()]).toEqual(["km", null]);
  });

  it("a proof 1 ms before the attempt's deadline still brings it, once", async () => {
    const s = await sits(), { h, there } = s, { tap, deadline } = await provisional(s, null);
    s.press("ls", "\r");
    h.clock.advance(deadline - 1 - h.clock.now());
    tap.release("toPhone");
    await s.back();
    await until(() => there.typed.length === 2, "the letters");
    await h.record();
    expect([there.typed, s.held()]).toEqual(["ls", "⏎"]);
  });

  it("a proof at the deadline brings nothing: it waits for the connection after that one, and comes there once", async () => {
    const s = await sits(), { h, there } = s, { tap, deadline } = await provisional(s);
    s.press("ls");
    withhold(h.clock, deadline);
    h.clock.advance(deadline - h.clock.now());
    tap.release("toPhone");
    await until(() => h.notices.some(({ state }) => state === "given-up"), "the miss");
    expect(there.typed).toBe("");
    // too late for the session of before: a new one
    await anew(h);
    await s.back();
    await until(() => there.typed.length === 3, "the letters");
    expect([there.typed, h.opened("e2ee_hello")]).toEqual(["als", 2]);
  });

  it("the browser says that its network went and came back: the terminal begins anew, and nothing is typed twice", async () => {
    const s = await sits(), { h, there } = s, { tap } = await provisional(s);
    s.press("ls", "\r");
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("online"));
    tap.release("toPhone");
    await s.back();
    await until(() => there.typed.length === 3, "the letters");
    await h.record();
    expect([there.typed, s.held(), there.looking]).toEqual(["als", "⏎", 1]);
  });

  for (const [when, passes] of [["and the connection finds it out", 2_000], ["and the proof comes before anybody finds it out", 0]] as const) {
    it(`the phone sleeps meanwhile, ${when}: nothing goes by itself, neither what was in flight nor what waited`, async () => {
      const s = await sits({ wall: true }), { h, there } = s;
      h.clock.advance(3_000);
      await h.record();
      const { tap } = await provisional(s);
      s.press("x", "\r");
      s.sleeps(20_500);
      h.clock.advance(passes);
      tap.release("toPhone");
      await until(() => h.notices.some(({ state }) => state === "given-up"), "the attempt's end");
      expect(there.typed).toBe("");
      h.clock.advance(1_000);
      await s.back();
      await h.record();
      expect([there.typed, s.held()]).toEqual(["", "ax⏎"]);
    });
  }

  it("the phone sleeps just as the proof was taken: what waited is left to the person", async () => {
    const s = await sits({ wall: true }), { h, there } = s, { tap } = await provisional(s, null);
    s.press("x");
    const core = (h.transport as unknown as { channel: { resume: { state: string } } }).channel.resume;
    let slept = false;
    h.transport.onRouteChange(() => { if (!slept && core.state === "live") { slept = true; s.sleeps(20_500); } });
    tap.release("toPhone");
    await s.back();
    await h.record();
    expect([slept, there.typed, s.held()]).toEqual([true, "", "x"]);
  });

  for (const [outcome, ends] of [["the proof", "proof"], ["a miss and a resume", "resume"], ["a miss and a new connection", "hello"]] as const) {
    it(`a letter of a password is shown as a dot and never goes by itself, after ${outcome}`, async () => {
      const s = await sits(), { h, there } = s, { tap } = await provisional(s, null);
      masked = true;
      s.press("s");
      expect([s.held(), s.line.line().secret]).toEqual(["•", true]);
      if (ends === "proof") tap.release("toPhone");
      else if (ends === "resume") tap.cut();
      else await forgotten(h, tap);
      await s.back();
      await h.record();
      expect([there.typed, s.held(), s.line.line().secret]).toEqual(["", "•", true]);
      // and none of it is kept as a text to write on
      expect(s.line.close()).toBe("");
    });
  }
});

it("a password typed while the connection is away: a terminal that is closed before it is back gives no text of it", async () => {
  const s = await sits();
  await provisional(s, null);
  masked = true;
  s.press("s", "e");
  expect(s.line.close()).toBe("");
});

describe("what else changes at the terminal while the connection is away", () => {
  it("a window that is made larger over and over: the PC hears its last size alone, with the new connection", async () => {
    const s = await sits(), { there } = s, tap = await waits(s);
    for (let step = 1; step <= 1_000; step++) s.line.size({ columns: 80 + (step % 50), rows: 24 + (step % 20) });
    s.line.size({ columns: 120, rows: 40 });
    tap.release("toPhone");
    await s.back();
    await s.h.record();
    expect([there.rooms[0], there.rooms.at(-1)]).toEqual(["80x24", "120x40"]);
    // the address of the socket that waited says the size of before, and one word after it the last one
    expect(there.rooms.length).toBeLessThanOrEqual(3);
  });

  it("a terminal that is closed: nobody looks at it on the PC once the connection is back", async () => {
    const s = await sits(), { h, there } = s, tap = await waits(s);
    s.line.close();
    tap.release("toPhone");
    await until(() => h.transport.route !== undefined, "the connection");
    await until(() => there.looking === 0, "the last look's end");
    await h.record();
    expect([there.looking, h.opened("e2ee_hello")]).toEqual([0, 1]);
  });

  it("a terminal that is closed and opened again at another size: the PC has one look at it, of that size, and types what is typed there", async () => {
    const s = await sits(), { h, there } = s, tap = await waits(s);
    s.line.close();
    const again = s.opens({ columns: 120, rows: 30 });
    again.size({ columns: 130, rows: 40 });
    tap.release("toPhone");
    await until(() => isLive(again), "the terminal opened again");
    await until(() => there.looking === 1 && there.rooms.at(-1) === "130x40", "its size at the PC");
    again.type(new TextEncoder().encode("z"), false);
    await until(() => there.typed === "z", "a letter there");
    expect(h.opened("e2ee_hello")).toBe(1);
  });

  it("a second terminal that is opened, and a PC that forgot the session: each has one connection", async () => {
    const s = await sits(), { h, there } = s, { tap } = await provisional(s, null), second = s.opens();
    await forgotten(h, tap);
    await s.back();
    await until(() => isLive(second) && there.looking === 2, "both terminals");
    await h.record();
    expect([there.looking, there.came]).toEqual([2, 3]);
  });
});
