/**
 * Formal TLA-ts model of the relay pass in a room (`RoomCore` in `apps/relay/core.ts`), for a relay that enforces passes.
 *
 * Drives the production class. The Worker checks a pass before the room sees its socket, under the policy it runs with. The
 * room can run with a newer one, from the start or after an eviction: Cloudflare moves the two to a new version
 * separately. Around the class are the PC's control and data sockets, each with one of its passes, a phone, the clock and the
 * alarm. The proof itself, the signatures and the random ids are stand-ins.
 *
 * Verifies:
 * - `nothingPassesWithoutAPass`: the room lets a PC socket in, and passes a frame on to the PC or the phone, only while a
 *   pass that was proven holds: in time, under a key its policy trusts, for a PC it has not revoked.
 * - `aPassThatHoldsKeepsTheRoom`: a PC socket of the room is closed for its pass only once the pass that ran out last, of
 *   those that held when they were proven, holds no more.
 * - `theAlarmClosesALapsedRoom`: after the alarm, a room without a pass that holds has no PC socket.
 * - `thePassDecidesOnNewSessions`: a device the PC names as new is turned away exactly while that same pass says so.
 *
 * Bounds: 3 passes (one that runs out in 5 s, one later under a key of its own, and one like the first that allows no new
 * sessions), 2 PC sockets, 1 phone with 1 frame, 1 change of the policy (the second key dropped, or the
 * PC revoked), 2 readings of the clock 5 s apart.
 * Assumed: the PC opens one socket at a time, and a data socket once its control socket is in, which tells it of the phone.
 * Left out: `off` and `grace`, a renewal on the control socket, warm sockets, the PC sockets the Worker itself refuses, and
 * what a PC does once refused; `apps/relay/worker.test.ts` and `apps/host/relay/pass.contract.test.ts` run those.
 *
 * Traceability: `apps/relay/core.ts`, `apps/relay/pass.ts`, `apps/relay/worker.ts`
 */
import { RoomCore, type RoomAuthorization, type RoomCrypto, type RoomHost, type SocketInfo } from "../apps/relay/core.ts";
import type { PassPolicy, PassResult } from "../apps/relay/pass.ts";
import { RELAY_NEW_SESSIONS_CLOSE, RELAY_PASS_CLOSE, RELAY_PASS_SKEW_S } from "../packages/protocol/relay-pass.ts";

type Kind = "control" | "data" | "phone";
type Name = "short" | "long" | "short, no new";
interface Pass { readonly kid: string; readonly until: number; readonly noNew: boolean }
interface Line { readonly kind: Kind; info: SocketInfo | null; readonly pass: Pass | null }

const DIALS = 2;
const STEP = 5_000;
const SKEW = RELAY_PASS_SKEW_S * 1000;
const SERVER = "server";
const PASSES: Readonly<Record<Name, Pass>> = {
  short: { kid: "a", until: STEP - SKEW, noNew: false },
  long: { kid: "b", until: 2 * STEP - SKEW, noNew: false },
  "short, no new": { kid: "a", until: STEP - SKEW, noNew: true },
};
const policyOf = (keys: readonly string[], revoked: readonly string[]): PassPolicy =>
  ({ mode: "enforce", enforceAt: null, keys: new Map(keys.map((kid) => [kid, {}])), revoked: new Set(revoked) }) as unknown as PassPolicy;

let now = 0;
let policy = policyOf(["a", "b"], []);
let changed = false;
let saved: RoomAuthorization | null = null;
/** the sockets open at the relay */
let lines: Line[] = [];
let dials = 0;
let phone: Line | null = { kind: "phone", info: null, pass: null };
let phoneId = "";
let said = false;

/** of the passes that held when they were proven, the one that runs out last; of two alike, the stricter */
let best: Pass | null = null;
let wrong: "passed on" | "closed" | "kept open" | "named" | null = null;

const holds = (pass: Pass | null): boolean => pass !== null && policy.keys.has(pass.kid) && !policy.revoked.has(SERVER) && now < pass.until + SKEW;
const turnsAwayNew = (): boolean => holds(best) && best?.noNew === true;

const host: RoomHost<Line> = {
  sockets: () => lines,
  info: (line) => line.info,
  // without the byte counts, and the times that decide nothing within these seconds (idle and waiting sockets)
  setInfo: (line, { usage: _usage, deadline: _deadline, arrived: _arrived, ...info }) => { line.info = { ...info, seen: 0 }; },
  send: (line, frame) => {
    const text = frame as string;
    if (text === "challenge") return;
    if (line === phone && phoneId === "") { phoneId = (JSON.parse(text) as { connection_id: string }).connection_id; return; }
    if (line.kind === "control" && text.includes("connected")) return;
    if (!holds(best)) wrong = "passed on";
  },
  close: (line, code) => {
    if (code === RELAY_PASS_CLOSE && line.info?.proof === undefined && holds(best)) wrong = "closed";
    if (code === RELAY_NEW_SESSIONS_CLOSE && !turnsAwayNew()) wrong = "named";
    if (line === phone) phone = null;
    lines = lines.filter((other) => other !== line);
  },
  now: () => now,
  pass: { get policy() { return policy; }, until: () => saved, setUntil: (value) => { saved = value; } },
};
const crypto = {
  proofKey: () => new Uint8Array(1),
  deriveServerId: () => SERVER,
  serverChallenge: () => ({ expected: "proof", frame: "challenge" }),
  verifyServerProof: (frame: unknown) => frame === "proof",
  randomHex: () => "1",
} as unknown as RoomCrypto;

let room = new RoomCore<Line>(host, crypto);
lines.push(phone);
room.open(phone, { server_id: SERVER, role: "client", connection_id: null, version: "1" });

const proven = (kind: Kind): Line | undefined => lines.find((line) => line.kind === kind && line.info?.proof === undefined);

/** A PC socket the Worker let in with this pass: at an instance that may know better already. */
export const dial = (kind: "control" | "data", name: Name): void => {
  const pass = PASSES[name];
  if (dials >= DIALS || now >= pass.until + SKEW || lines.some((line) => line.info?.proof !== undefined)) return;
  if (kind === "data" && proven("control") === undefined) return;
  dials += 1;
  const line: Line = { kind, info: null, pass };
  lines = [...lines, line];
  const checked: PassResult = { state: "ok", exp: pass.until, kid: pass.kid, ...(pass.noNew ? { noNew: true as const } : {}) };
  room.open(line, { server_id: SERVER, role: kind, connection_id: kind === "data" ? phoneId : null, version: "1", proof: "1", public_key: "key", pass: checked });
};

export const prove = (): void => {
  const line = lines.find((other) => other.info?.proof !== undefined);
  if (line === undefined) return;
  const pass = line.pass!;
  // as the room should: a pass that holds replaces one that does not, or that runs out sooner
  if (now < line.info!.proof!.expires && holds(pass) && (!holds(best) || pass.until > best!.until || pass.until === best!.until && pass.noNew)) best = pass;
  void room.message(line, "proof");
  if (lines.includes(line) && !holds(best)) wrong = "passed on";
};

export const say = (): void => {
  if (phone === null || said) return;
  said = true;
  void room.message(phone, "hello");
};

export const answer = (): void => {
  const line = proven("data");
  if (line !== undefined && said) void room.message(line, "answer");
};

/** The PC says that this phone is a device new to it, as it does with a pass that allows none. */
export const nameNew = (): void => {
  const line = proven("control");
  if (line === undefined || phone === null || !lines.some((other) => other.pass?.noNew === true)) return;
  void room.message(line, JSON.stringify({ type: "new_session", connection_id: phoneId }));
  if (phone !== null && turnsAwayNew()) wrong = "named";
};

export const later = (): void => {
  now = STEP;
};

export const alarm = (): void => {
  room.sweep();
  if (!holds(best) && (proven("control") !== undefined || proven("data") !== undefined)) wrong = "kept open";
};

/** The room moves to a newer version, which may drop a key or have the PC revoked. */
export const update = (how: "drops the key" | "revokes the PC"): void => {
  if (changed) return;
  changed = true;
  policy = how === "drops the key" ? policyOf(["a"], []) : policyOf(["a", "b"], [SERVER]);
  room = new RoomCore<Line>(host, crypto);
};

export const nothingPassesWithoutAPass = (): boolean => wrong !== "passed on";
export const aPassThatHoldsKeepsTheRoom = (): boolean => wrong !== "closed";
export const theAlarmClosesALapsedRoom = (): boolean => wrong !== "kept open";
export const thePassDecidesOnNewSessions = (): boolean => wrong !== "named";
