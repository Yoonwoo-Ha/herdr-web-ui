/**
 * Formal TLA-ts model of `ResumeTableCore` (`apps/host/relay/resume-table.ts`), the PC's table of resumable sessions.
 *
 * Drives the production class with one session, its first carrier and the carriers the client's requests come in on. The
 * resume secrets, the keyed channel and the messages are stand-ins that keep the contract of `resume-keys.ts` and
 * `relay-e2ee.ts`: a newer accept retires the one before it, and only the latest unretired accept can be confirmed. A
 * direct carrier's close is heard inside `close()` (`direct.ts`), a relay's in a later turn (`link.ts`).
 *
 * Verifies:
 * - `nothingAfterTheGate`: no request is accepted, no answer repeated and no carrier confirmed at or after the session's
 *   deadline, nor on a carrier at or after its own cutoff.
 * - `deadlineStands`: a held session's deadline is one window after its loss, whatever was accepted since.
 * - `onlyTheSessionsCarrierIsOpen`: every carrier the table refused, replaced or retired has its socket closed.
 * - `heldWithoutAConfirmedCarrier`: the session is held exactly while no confirmed carrier is attached.
 * - `secretsEndWithTheSession`: the secrets are ended exactly when the session leaves the table.
 * - `endIsToldOnce`: the session hears its end once: from the table, or at the close of the live carrier it kept.
 * - `recordsComeFromTheLiveCarrier`: the session reads no record of a carrier that is not its confirmed one.
 *
 * Bounds: 1 session, 2 requests (a new generation or an old one), a window of two confirm times and time to its end,
 * timers on time or late, 1 carrier lost in its proof. `failed` is every way a carrier fails, a rejected answer included.
 * Left out: impossible counts, a send that throws inside `request`, `endAll`, several sessions, and the bytes.
 *
 * Traceability: `apps/host/relay/resume-table.ts`, `apps/host/relay/session.ts`, `apps/host/relay/direct.ts`, `apps/host/relay/link.ts`
 */
import { ResumeTableCore, type ResumeCrypto, type ResumeHost } from "../apps/host/relay/resume-table.ts";
import type { ResumeCandidates } from "../packages/crypto/resume-keys.ts";
import type { SecureChannel, Transport } from "../packages/mux/relay-e2ee.ts";
import { receiptFrame } from "../packages/mux/relay-resume.ts";

type Route = "direct" | "relay";
interface Accept {
  gone: boolean;
  readonly line: Line;
}
interface Line {
  readonly route: Route;
  open: boolean;
  /** the owner of the socket heard its close */
  told: boolean;
  /** the generation it was accepted with, and when */
  gen: number;
  acceptedAt: number;
  onmessage: (data: ArrayBuffer) => void;
  onclose: () => void;
  onerror: () => void;
  onText: (text: string) => void;
}

const CONFIRM = 5_000;
const WINDOW = 2 * CONFIRM;
const RECEIPT = receiptFrame(0n).slice().buffer;
const OTHER = Uint8Array.of(1, 7).buffer;
const nothing = (): void => {};

let now = 0;
const timers: { readonly at: number; readonly run: () => void }[] = [];

const newLine = (route: Route): Line =>
  ({ route, open: true, told: false, gen: 0, acceptedAt: 0, onmessage: nothing, onclose: nothing, onerror: nothing, onText: nothing });
/** the first is the carrier of the session's handshake */
const lines: Line[] = [newLine("direct")];

// the session, as `session.ts` keeps it
let held = false;
let heldSince: number | null = null;
let ends = 0;
/** the session took itself out of the table, held or on its live carrier */
let removed: "no" | "held" | "live" = "no";
/** the line whose record is handled now, and the one that carries the session */
let reading: Line | null = null;
let carrying: Line | null = lines[0]!;
let loseProof = false;
let proofLost = false;

let late = false;
let misread = false;

// the secrets
let accepted = 0;
let latest: Accept | null = null;
let secretsEnded = false;

function hear(line: Line): void {
  if (line.told) return;
  line.told = true;
  line.onclose();
}

const transportOf = (line: Line): Transport => ({
  onmessage: null, onclose: null, onerror: null,
  send: () => {
    if (line.gen > 0 && (now >= line.acceptedAt + CONFIRM || heldSince !== null && now >= heldSince + WINDOW)) late = true;
  },
  close: () => {
    if (!line.open) return;
    line.open = false;
    if (line.route === "direct") hear(line);
  },
});

const channelOf = (line: Line, transport: Transport): SecureChannel =>
  ({ close: () => { transport.close(); }, enableRekey: nothing }) as unknown as SecureChannel;

const candidates = {
  rid: new Uint8Array(1),
  get accepted() { return accepted; },
  accept: (text: string) => {
    const gen = Number(text);
    if (gen <= accepted) return { kind: "refused", code: 4010, text: "", ended: false };
    const line = lines.at(-1)!;
    const resume: Accept = { gone: false, line };
    const previous = latest;
    accepted = gen;
    latest = resume;
    line.gen = gen;
    line.acceptedAt = now;
    if (heldSince !== null && now >= heldSince + WINDOW) late = true;
    if (previous !== null) retire(previous);
    return { kind: "accepted", under: "base", resume: { gen, answer: "answer", keys: {}, state: resume,
      repeat: (again: string) => !resume.gone && again === text ? "answer" : null, retire: () => { retire(resume); } } };
  },
  confirm: (resume: { readonly state: Accept }) => {
    if (resume.state !== latest || latest.gone) return false;
    latest = null;
    return true;
  },
  end: () => {
    secretsEnded = true;
    if (latest !== null) retire(latest);
    latest = null;
  },
} as unknown as ResumeCandidates;

/** An accept's keys are wiped, which closes the channel that holds them. */
function retire(resume: Accept): void {
  resume.gone = true;
  transports.get(resume.line)?.close();
}
const transports = new Map<Line, Transport>();

const crypto = {
  toBase64url: () => "session",
  parseResumeRequest: () => ({ rid: candidates.rid, received: 0n, submitted: 0n }),
  encodeResumeRefusal: () => "refused",
  retiredClose: (_error: unknown, code: number, reason: string) => [code, reason],
  openKeyedChannel: (transport: Transport, { events, onText }: Parameters<ResumeCrypto["openKeyedChannel"]>[1]) => {
    const line = lines.at(-1)!;
    line.onmessage = (data) => { events.onmessage?.(data); };
    line.onclose = () => { events.onclose?.(1006, ""); };
    line.onerror = () => { events.onerror?.(new Error("failed")); };
    line.onText = onText;
    return channelOf(line, transport);
  },
} as unknown as ResumeCrypto;

const host: ResumeHost = {
  deviceId: undefined, rekeyEvery: undefined,
  counts: () => ({ acknowledged: 0n, received: 0n, submitted: 0n }),
  suspend: () => {
    held = true;
    heldSince ??= now;
    carrying = null;
  },
  confirm: () => {
    if (now >= reading!.acceptedAt + CONFIRM || heldSince !== null && now >= heldSince + WINDOW) late = true;
    heldSince = null;
    carrying = reading;
    if (loseProof) {
      proofLost = true;
      reading!.onerror();
      return;
    }
    held = false;
  },
  receive: () => { if (reading !== carrying) misread = true; },
  end: () => { ends += 1; },
};

const table = new ResumeTableCore({
  windowMs: WINDOW,
  clock: {
    now: () => now,
    setTimeout: (run, ms) => {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => {
        const at = timers.indexOf(timer);
        if (at >= 0) timers.splice(at, 1);
      };
    },
  },
}, crypto);
const first = channelOf(lines[0]!, transportOf(lines[0]!));
const registration = table.register(host, candidates, first);
// a session that left the table ends itself when its first carrier closes
lines[0]!.onclose = () => {
  if (removed === "no") registration.carrierClosed(first);
  else if (removed === "live") host.end();
};

/** A request comes in on a new carrier: the client's next attempt, or an old one the network kept. */
export const request = (route: Route, old: boolean): void => {
  if (lines.length > 2) return;
  const line = newLine(route);
  lines.push(line);
  const transport = transportOf(line);
  transports.set(line, transport);
  table.request(String(old ? accepted : accepted + 1), transport);
};

/** The same request again, or some other text, on an accepted carrier. */
export const text = (at: 1 | 2, again: boolean): void => {
  const line = lines[at];
  if (line?.open) line.onText(again ? String(line.gen) : "other");
};

export const record = (at: 1 | 2, receipt: boolean, thenLost: boolean): void => {
  const line = lines[at];
  if (!line?.open || thenLost && proofLost) return;
  reading = line;
  loseProof = thenLost;
  line.onmessage(receipt ? RECEIPT : OTHER);
  reading = null;
  loseProof = false;
};

/** The network closes the socket, or its owner hears the close this end asked for. */
export const closed = (at: 0 | 1 | 2): void => {
  const line = lines[at];
  if (line === undefined) return;
  line.open = false;
  hear(line);
};

/** The socket failed, or a send on it was dropped, threw or was rejected. */
export const failed = (at: 1 | 2): void => {
  if (lines[at]?.open) lines[at].onerror();
};

/** The session leaves the table by itself: a revocation, a shutdown, a failed engine. */
export const remove = (): void => {
  if (table.size === 0) return;
  removed = held ? "held" : "live";
  registration.remove();
};

export const pass = (): void => {
  if (now < WINDOW) now += CONFIRM;
};

export const fire = (at: 0 | 1): void => {
  const timer = timers[at];
  if (timer === undefined || timer.at > now) return;
  timers.splice(at, 1);
  timer.run();
};

export const nothingAfterTheGate = (): boolean => !late;
export const deadlineStands = (): boolean =>
  table.size === 0 || table.inspect(host)?.deadline === (heldSince === null ? undefined : heldSince + WINDOW);
export const onlyTheSessionsCarrierIsOpen = (): boolean =>
  lines.every((line) => !line.open || line === carrying || table.size > 0 && line === latest?.line);
export const heldWithoutAConfirmedCarrier = (): boolean => table.size === 0 || held === (table.inspect(host)?.carrier?.confirmed !== true);
export const secretsEndWithTheSession = (): boolean => secretsEnded === (table.size === 0);
export const endIsToldOnce = (): boolean =>
  ends === (table.size > 0 || removed === "held" || removed === "live" && carrying?.told === false ? 0 : 1);
export const recordsComeFromTheLiveCarrier = (): boolean => !misread;
