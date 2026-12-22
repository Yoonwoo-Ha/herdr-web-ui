/**
 * Formal TLA-ts model of `ClientResume`, `ClientResumeAttempt` and `ClientResumeLane` (`packages/mux/relay-resume.ts`):
 * one attempt of the client to bring a held session back, over a relay lane and a direct lane.
 *
 * Drives the production classes as `transport.ts` (`race`, `openDirect`) and `relay-channel.ts` (`openResumeLane`) do. Each
 * route holds a reservation until its lane settled, or lets it go with no lane when there is nothing to open. A socket's
 * close runs its close handler inside itself, the hardest order for the classes. Keys and answers are stand-ins.
 *
 * Verifies:
 * - `attemptNeverWaitsForNothing`: an open attempt has a lane or a reservation left, and a provisional one its lane.
 * - `losersAreClosed`: once an answer is taken, every other lane's socket is closed, but an observer's.
 * - `nothingAfterTheDeadline`: no request is signed, no answer taken and no proof accepted at or after the deadline.
 * - `endedAttemptHoldsNoSocket`: an attempt that is over left no socket open, but the one it proved.
 * - `unprovenKeysAreWiped`: the keys of a taken answer are wiped when the attempt ends without its proof, and only then.
 * - `liveOnlyByProof`: the session is live again exactly when its attempt was proven.
 *
 * Bounds: 1 attempt, 1 relay lane, 1 direct lane, the deadline passed or not, its timer on time or late.
 * Left out: what the lanes report for the next attempt (`relay-resume-policy.tla.ts`), a second attempt, and the bytes.
 *
 * Traceability: `packages/mux/relay-resume.ts`, `packages/mux/relay-channel.ts`, `apps/web/src/lib/relay/transport.ts`
 */
import type { ResumeAnswer, ResumeClient, ResumeTrafficKeys } from "../packages/crypto/resume-keys.ts";
import { ClientResume, ResumeAdapter, type ClientResumeLane } from "../packages/mux/relay-resume.ts";

type Route = "relay" | "direct";
interface Side {
  release: () => void;
  reserved: boolean;
  lane: ClientResumeLane | null;
  open: boolean;
  /** what the socket brought last */
  heard: "nothing" | "assigned" | "answer";
}

const DEADLINE = 1;
const ANSWER = "answer";

let now = 0;
let timer: (() => void) | null = null;
let wiped = false;
let late = false;

const clock = {
  now: () => (now === 0 ? 0 : 5_000),
  setTimeout: (run: () => void) => {
    timer = run;
    return () => { timer = null; };
  },
};

const keys = {
  attempt: () => ({
    gen: 1,
    lane: () => ({
      request: "request",
      take: (text: string) => text === ANSWER
        ? { kind: "resumed", keys: { wipe: () => { wiped = true; } } as unknown as ResumeTrafficKeys, answer: {} as ResumeAnswer }
        : { kind: "refused", reason: "tag" },
    }),
  }),
  end: () => {},
} as unknown as ResumeClient;

const session = new ClientResume(keys, new ResumeAdapter(clock, true), clock, 300_000);
session.lose();
const attempt = session.attempt(0)!;

const side = (): Side => ({ release: attempt.reserve(), reserved: true, lane: null, open: false, heard: "nothing" });
const sides: Record<Route, Side> = { relay: side(), direct: side() };

function letGo(route: Route): void {
  if (!sides[route].reserved) return;
  sides[route].reserved = false;
  sides[route].release();
}

/** A route whose lane ended lets its reservation go; it hears of that end in a later turn. */
function settled(): void {
  queueMicrotask(() => {
    if (sides.relay.lane?.role === "ended") letGo("relay");
    if (sides.direct.lane?.role === "ended") letGo("direct");
  });
}

/** The route opens its socket, or finds nothing to open. */
export const start = (route: Route, found: boolean): void => {
  const at = sides[route];
  if (!at.reserved || at.lane !== null) return;
  const lane = found ? attempt.lane(route) : null;
  if (lane === null) { letGo(route); return; }
  at.lane = lane;
  at.open = true;
  lane.bind({ get readyState() { return at.open ? 1 : 3; }, close: () => { closeSocket(route); } });
};

function closeSocket(route: Route): void {
  if (!sides[route].open) return;
  sides[route].open = false;
  sides[route].lane?.closed();
}

/** The socket went by itself. */
export const drop = (route: Route): void => {
  closeSocket(route);
  settled();
};

export const assigned = (route: Route): void => {
  const at = sides[route];
  if (at.lane === null || !at.open || at.heard !== "nothing") return;
  at.heard = "assigned";
  if (at.lane.role === "observer") at.lane.observed(true);
  else if (at.lane.assigned(true) === null) closeSocket(route);
  else if (now >= DEADLINE) late = true;
  settled();
};

export const answered = (route: Route, what: "answer" | "forged" | "refusal"): void => {
  const at = sides[route];
  if (at.lane === null || !at.open || at.heard !== "assigned") return;
  at.heard = "answer";
  if (what === "refusal") at.lane.refused(4011);
  else if (at.lane.answer(what === "answer" ? ANSWER : what).kind === "taken" && now >= DEADLINE) late = true;
  settled();
};

/** The first record on the lane whose answer was taken. */
export const proof = (route: Route): void => {
  const at = sides[route];
  if (at.lane === null || !at.open || at.heard !== "answer" || attempt.proven) return;
  if (at.lane.firstRecord() && now >= DEADLINE) late = true;
  settled();
};

/** The deadline passes; the timer that cleans up after it may run late. */
export const pass = (): void => {
  now = DEADLINE;
};

export const fire = (): void => {
  if (now < DEADLINE || timer === null) return;
  const run = timer;
  timer = null;
  run();
  settled();
};

/** The session ends while the attempt is under way. */
export const retire = (): void => {
  if (attempt.phase === "over") return;
  session.retire();
  settled();
};

export const attemptNeverWaitsForNothing = (): boolean =>
  attempt.phase === "over" || (attempt.phase === "open"
    ? sides.relay.reserved || sides.direct.reserved || attempt.lanes.some((lane) => lane.role === "lane")
    : attempt.taken?.lane.role === "lane");
export const losersAreClosed = (): boolean =>
  attempt.phase === "open" || [sides.relay, sides.direct].every(({ lane, open }) => !open || lane === attempt.taken?.lane || lane?.role === "observer");
export const nothingAfterTheDeadline = (): boolean => !late;
export const endedAttemptHoldsNoSocket = (): boolean =>
  attempt.phase !== "over" || [sides.relay, sides.direct].every(({ lane, open }) => !open || attempt.proven && lane === attempt.taken?.lane);
export const unprovenKeysAreWiped = (): boolean => wiped === (attempt.phase === "over" && attempt.taken !== undefined && !attempt.proven);
export const liveOnlyByProof = (): boolean => (session.state === "live") === attempt.proven;
