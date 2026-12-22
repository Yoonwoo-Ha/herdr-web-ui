/**
 * Formal TLA-ts model of `SpareChannels` (`apps/host/services/machines/spare-channels.ts`).
 *
 * Imports and drives the production class directly: the channels one adapter keeps for the requests to come. Around it are
 * the wire to the bridge, whose words are on their way until `arrives`; the bridge's end, which greets, may end, and closes
 * a channel nothing was asked on; the time of day; and the timers, which run late or, on a PC that sleeps, long after.
 *
 * Verifies:
 * - `aChannelCarriesOneRequest`: a request gets a channel no other had, and none whose end or unasked word was read here.
 * - `noRequestMeetsAQuietClose`: a request never arrives at a channel the bridge closed because nothing was asked on it.
 * - `aRequestKeepsItsChannel`: this PC does not close it, and all the bridge says on it, its end too, reaches the request.
 * - `neverMoreThanTheSpares`: at most SPARES channels, opening or open, wait without a request.
 * - `onlyARequestOpensSpares`, `anOldSpareIsLetGo`: nothing else opens one, and none is left once its timer ran.
 * - `nothingStaysOpenAfterRemoval`: once the PC is removed no spare is open or opening, one that opened just then included.
 *
 * Bounds: 1 adapter, already asked once, and 1 request more (2 with `--full`), 1 mishap (an opening that fails, a channel
 * the bridge ends for a reason of its own, or a word unasked), a clock of 4 steps of 2 s, and the bridge's quiet limit at
 * its shortest (8 s, Bun 1.3). Assumed: a request arrives within one step, the 2 s that SPARE_MS leaves it. Left out: a
 * request that finds no spare (it opens a channel of its own, as before), the bytes of a request (bridge-channel.test.ts
 * sends one whose answer is lost), and a clock set back while the timers stand still.
 *
 * Traceability: `apps/host/services/machines/spare-channels.ts`, `bridgeAdapter` in `apps/host/services/machines/bridge-channel.ts`
 */
import { type ChannelHandlers, SPARE_MS, SpareChannels, SPARES } from "../apps/host/services/machines/spare-channels.ts";
import { FULL } from "./bounds.ts";

const STEP_MS = 2_000;
const STEPS = 4;
const QUIET_STEPS = 4;
const REQUESTS = FULL ? 2 : 1;
const MISHAPS = 1;

interface Request { wire: "on its way" | "read" | "lost"; ends: number; words: number }
interface Wire {
  readonly since: number;
  here: "opening" | "open" | "ended";
  there: "none" | "open" | "ended";
  spokeHere: boolean;
  closedQuiet: boolean;
  /** what the bridge said and this PC has not read yet */
  down: ("greeting" | "word" | "answer" | "end")[];
  request: Request | null;
  readonly handlers: ChannelHandlers;
  readonly settle: (channel: Wire) => void;
  readonly fail: (error: Error) => void;
  /** the channel's own end, as this PC closes it */
  close(): void;
}

let step = 0;
let requests = 0;
let mishaps = 0;
let removed = false;
let asking = false;
/** the channels that still matter: not one that ended here with no request on it, nor one whose request is done with */
let wires: Wire[] = [];
let timers: { readonly due: number; readonly run: () => void }[] = [];
let wrong: "used twice" | "used after its end" | "used after a word" | "met a quiet close" | "opened unasked" | "missed" | "cut" | null = null;

const tidy = (): void => {
  wires = wires.filter(({ here, request }) => here !== "ended" || request?.wire === "on its way");
  // with nothing under way no time before now matters
  if (wires.length === 0 && timers.length === 0) step = 0;
};

const spares = new SpareChannels<Wire>((handlers) => {
  if (!asking) wrong ??= "opened unasked";
  const channel = new Promise<Wire>((settle, fail) => {
    wires.push({ since: step, here: "opening", there: "none", spokeHere: false, closedQuiet: false, down: [], request: null, handlers, settle, fail, close() { if (this.request !== null) wrong ??= "cut"; this.here = "ended"; } });
  });
  const wire = wires[wires.length - 1]!;
  // as openBridgeChannel: it ends a channel still opening, and comes too late for one whose greeting was read
  return { channel, cancel: () => { if (wire.here === "opening") { wire.here = "ended"; wire.fail(new Error("cancelled")); } } };
}, {
  now: () => step * STEP_MS,
  after: (ms, run) => {
    const timer = { due: step + ms / STEP_MS, run };
    timers.push(timer);
    return () => { timers = timers.filter((one) => one !== timer); };
  },
});

function ask(): void {
  const request: Request = { wire: "on its way", ends: 0, words: 0 };
  asking = true;
  const wire = spares.take({ onMessage: () => { request.words += 1; }, onClose: () => { request.ends += 1; } });
  asking = false;
  if (wire !== null) {
    if (wire.request !== null) wrong ??= "used twice";
    if (wire.here !== "open") wrong ??= "used after its end";
    if (wire.spokeHere) wrong ??= "used after a word";
    wire.request = request;
  }
}
// the first request finds none and has the first ones opened
ask();

/** A request the adapter let in. One may have been read just as the PC was removed. */
export const requestComes = (): void => {
  if (requests >= REQUESTS) return;
  requests += 1;
  ask();
  tidy();
};

/** SSH opened the channel there and the bridge's end took the handshake: its greeting sets off, and its quiet begins. */
export const bridgeGreets = (at: 0 | 1 | 2 | 3): void => {
  const wire = wires[at];
  if (wire === undefined || wire.there !== "none" || wire.here !== "opening") return;
  wire.there = "open";
  wire.down.push("greeting");
};

export const openingFails = (at: 0 | 1 | 2 | 3): void => {
  const wire = wires[at];
  if (wire === undefined || mishaps >= MISHAPS || wire.there !== "none" || wire.here !== "opening") return;
  mishaps += 1;
  wire.here = "ended";
  wire.fail(new Error("no bridge"));
  tidy();
};

export const bridgeSpeaksUnasked = (at: 0 | 1 | 2 | 3): void => {
  const wire = wires[at];
  if (wire === undefined || mishaps >= MISHAPS || wire.there !== "open" || wire.request !== null) return;
  mishaps += 1;
  wire.down.push("word");
};

/**
 * The bridge's end goes: for a reason of its own, or because nothing was asked on it, which it counts from its greeting
 * and so, at the shortest, from the opening.
 */
export const bridgeEnds = (at: 0 | 1 | 2 | 3, why: "gone" | "quiet"): void => {
  const wire = wires[at];
  if (wire === undefined || wire.there !== "open" || (why === "gone" ? mishaps >= MISHAPS : step - wire.since < QUIET_STEPS)) return;
  if (why === "gone") mishaps += 1;
  wire.there = "ended";
  wire.closedQuiet = why === "quiet";
  wire.down.push("end");
};

export const requestArrives = (at: 0 | 1 | 2 | 3): void => {
  const wire = wires[at];
  if (wire === undefined || wire.request?.wire !== "on its way") return;
  if (wire.there === "open") {
    wire.request.wire = "read";
    // it carries that one request
    wire.there = "ended";
    wire.down.push("answer", "end");
  } else {
    wire.request.wire = "lost";
    if (wire.closedQuiet) wrong ??= "met a quiet close";
  }
  tidy();
};

/** This PC reads what the bridge said on a channel, all of it before anything here goes on. */
export const arrives = (at: 0 | 1 | 2 | 3): void => {
  const wire = wires[at];
  if (wire === undefined || wire.down.length === 0) return;
  const read = wire.down.splice(0);
  for (const said of read) {
    if (wire.here === "ended") break;
    if (said === "greeting") { wire.here = "open"; wire.settle(wire); continue; }
    const { request } = wire;
    const before = request === null ? 0 : request.words + request.ends;
    if (said === "end") { wire.here = "ended"; wire.handlers.onClose(); }
    else { if (request === null) wire.spokeHere = true; wire.handlers.onMessage("said"); }
    if (request !== null && request.words + request.ends !== before + 1) wrong ??= "missed";
  }
  tidy();
};

/** Time passes, whether or not this PC was awake for it: no timer has to have run. A request on its way arrives first. */
export const timePasses = (): void => {
  if (step >= STEPS || wires.some(({ request }) => request?.wire === "on its way")) return;
  step += 1;
};

export const timerRuns = (at: 0 | 1 | 2): void => {
  const timer = timers[at];
  if (timer === undefined || timer.due > step) return;
  timers = timers.filter((one) => one !== timer);
  timer.run();
  tidy();
};

export const pcIsRemoved = (): void => {
  if (removed) return;
  removed = true;
  spares.stop();
  tidy();
};

const waiting = (): Wire[] => wires.filter(({ here, request }) => here !== "ended" && request === null);

export const aChannelCarriesOneRequest = (): boolean => wrong !== "used twice" && wrong !== "used after its end" && wrong !== "used after a word";
export const noRequestMeetsAQuietClose = (): boolean => wrong !== "met a quiet close";
export const onlyARequestOpensSpares = (): boolean => wrong !== "opened unasked";
export const aRequestKeepsItsChannel = (): boolean => wrong !== "missed" && wrong !== "cut";
export const neverMoreThanTheSpares = (): boolean => waiting().length <= SPARES;
export const anOldSpareIsLetGo = (): boolean => timers.some(({ due }) => due <= step) || waiting().every(({ since }) => (step - since) * STEP_MS < SPARE_MS);
export const nothingStaysOpenAfterRemoval = (): boolean => !removed || (waiting().length === 0 && timers.length === 0);
