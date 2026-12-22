/**
 * Formal TLA-ts model of how the relay pairs a PC with its phones (`RoomCore` in `apps/relay/core.ts`).
 *
 * Drives the production class. Around it are the phones; the PC as `apps/host/relay/link.ts` runs it, which opens a data
 * socket for each client it hears of and does not serve, keeps one warm socket, and gives up its control and warm sockets
 * together; and the Durable Object, which may be evicted between any two frames. What the PC gave up can stay open at the
 * relay for good (half-open), or its close arrives there later; or a second copy of the PC has it and answers on it. The
 * proof itself and the random ids are stand-ins.
 *
 * Verifies:
 * - `thePcKnowsWhoWaits`: while the PC is connected, it serves every client it has not answered, or was told of it.
 * - `aDataSocketHasEveryFrame`: a client's data socket was sent all the client sent, in order, from the first frame on.
 * - `aWholePairIsNotCut`: the relay closes no client whose data socket the PC holds and that has every frame, and from the
 *   first answer on it closes neither the client nor the data socket it was answered on.
 * - `oneSocketOfEachKind`: one control and one warm socket at most, and one data socket for each client.
 *
 * Bounds: 1 phone with 2 frames (2 phones with 1 frame each with `--full`), 2 control sockets, a warm socket for each, 1 eviction.
 * Assumed: a PC socket opens and proves itself in one step, so none that the PC gave up proves itself after its next control
 * socket is there.
 * Left out: a data socket the PC holds that is dead (the PC's own deadline ends it), the clock (deadlines, idle and quiet
 * sockets), the limits on clients and frames, the byte counts, passes (`relay-room-pass.tla.ts`), a send that fails, and the
 * bytes; `apps/relay/worker.test.ts` runs those.
 *
 * Traceability: `apps/relay/core.ts`, `apps/relay/worker.ts`, `apps/host/relay/link.ts`
 */
import { RoomCore, type RoomCrypto, type RoomHost, type SocketInfo } from "../apps/relay/core.ts";
import { FULL } from "./bounds.ts";

type Kind = "control" | "warm" | "data" | "phone";
interface Line {
  readonly kind: Kind;
  info: SocketInfo | null;
  /** the far end still has it: what the relay says on one given up is read by nobody */
  held: boolean;
  /** a phone's own id; for a PC socket, the client it is for */
  id: string | null;
  /** frames a phone sent, or a PC socket was sent of its client's */
  frames: number;
}

const PHONES = FULL ? 2 : 1;
const FRAMES = FULL ? 1 : 2;
const CONTROLS = 2;
const EVICTIONS = 1;
const SERVER = "server";

/** the sockets open at the relay */
let lines: Line[] = [];
let phones = 0;
let controls = 0;
let evictions = 0;
let ids = 0;

// the PC
let control: Line | null = null;
let warm: Line | null = null;
/** what its warm socket is opened with, once for each control socket */
let generation: string | null = null;
/** the clients its control socket named that it opened nothing for yet */
let named: string[] = [];

let wrong: "a hole" | "cut" | null = null;

const giveUp = (): void => {
  if (control !== null) control.held = false;
  if (warm !== null) warm.held = false;
  control = null;
  warm = null;
  named = [];
  generation = null;
};
const servedBy = (id: string | null): Line | undefined => lines.find((line) => line.kind !== "phone" && line.held && line.id === id && id !== null);
const isData = (line: Line): boolean => line.info?.role === "data" && line.info.proof === undefined;

function hear(line: Line, text: string): void {
  if (line.kind === "phone") {
    line.id ??= (JSON.parse(text) as { connection_id: string }).connection_id;
    return;
  }
  if (text === "challenge") return;
  if (isData(line)) {
    if (text.startsWith("{")) {
      line.id = (JSON.parse(text) as { connection_id: string }).connection_id;
      if (line.held) warm = null;
    } else {
      line.frames += 1;
      if (Number(text) !== line.frames) wrong = "a hole";
    }
    return;
  }
  if (line !== control) return;
  const value = JSON.parse(text) as { type: string; warm?: string; connection_id?: string; connection_ids?: string[] };
  if (value.type === "sync") {
    generation = value.warm!;
    named = value.connection_ids!.filter((id) => servedBy(id) === undefined);
  } else if (value.type === "connected") named = [...named, value.connection_id!];
  else named = named.filter((id) => id !== value.connection_id);
}

const host: RoomHost<Line> = {
  sockets: () => lines,
  info: (line) => line.info,
  // without the byte counts, which grow with every frame
  setInfo: (line, { usage: _usage, ...info }) => { line.info = info; },
  send: (line, frame) => { hear(line, frame as string); },
  close: (line) => {
    if (line.kind === "phone") {
      const data = lines.find((other) => isData(other) && other.id === line.id);
      if (data !== undefined && (line.info?.answered === true || data.held && data.frames === line.frames)) wrong = "cut";
    } else if (isData(line) && lines.some((other) => other.kind === "phone" && other.id === line.id && other.info?.answered === true)) wrong = "cut";
    lines = lines.filter((other) => other !== line);
    if (line === control) giveUp();
    if (line === warm) warm = null;
  },
  now: () => 0,
};
const crypto = {
  proofKey: () => new Uint8Array(1),
  deriveServerId: () => SERVER,
  serverChallenge: () => ({ expected: "proof", frame: "challenge" }),
  verifyServerProof: (frame: unknown) => frame === "proof",
  randomHex: () => { ids += 1; return String(ids); },
} as unknown as RoomCrypto;

let room = new RoomCore<Line>(host, crypto);

function dial(kind: Kind, id: string | null): Line {
  const line: Line = { kind, info: null, held: true, id, frames: 0 };
  lines = [...lines, line];
  room.open(line, {
    server_id: SERVER, role: kind === "phone" ? "client" : kind, connection_id: id, version: "1", proof: "1", public_key: "key",
    ...(kind === "warm" ? { generation: generation! } : {}),
  });
  return line;
}
const phone = (at: 0 | 1): Line | undefined => lines.filter((line) => line.kind === "phone")[at];

export const arrive = (): void => {
  if (phones >= PHONES) return;
  phones += 1;
  dial("phone", null);
};

export const say = (at: 0 | 1): void => {
  const line = phone(at);
  if (line === undefined || line.frames >= FRAMES) return;
  line.frames += 1;
  void room.message(line, String(line.frames));
};

export const connect = (): void => {
  if (control !== null || controls >= CONTROLS) return;
  controls += 1;
  control = dial("control", null);
  void room.message(control, "proof");
};

export const openWarm = (): void => {
  if (generation === null) return;
  warm = dial("warm", null);
  generation = null;
  void room.message(warm, "proof");
};

export const openData = (): void => {
  const id = named[0];
  if (id === undefined) return;
  named = named.slice(1);
  void room.message(dial("data", id), "proof");
};

/** A client that has said something is answered: by this PC, or by another copy of it, which may hold what this one does not. */
export const answer = (at: 0 | 1): void => {
  const line = lines.filter((other) => isData(other) && other.frames > 0)[at];
  if (line === undefined) return;
  void room.message(line, "answer");
};

/** The PC's network moved or its control socket failed: it lets go of both, and the relay may never hear of it. */
export const lose = (): void => {
  if (control !== null && controls < CONTROLS) giveUp();
};

export const closeArrives = (at: 0 | 1): void => {
  const line = lines.filter((other) => !other.held)[at];
  if (line === undefined) return;
  lines = lines.filter((other) => other !== line);
  room.closed(line);
};

/** Only while a client waits: with none, the instance keeps nothing in memory that the room reads again but the clock's. */
export const evict = (): void => {
  if (evictions >= EVICTIONS || lines.every((line) => line.kind !== "phone" || line.info?.answered === true)) return;
  evictions += 1;
  room = new RoomCore<Line>(host, crypto);
};

export const thePcKnowsWhoWaits = (): boolean => control === null
  || lines.every((line) => line.kind !== "phone" || line.info?.answered === true || servedBy(line.id) !== undefined || named.includes(line.id!));
export const aDataSocketHasEveryFrame = (): boolean => wrong !== "a hole"
  && lines.every((line) => !isData(line) || lines.find((other) => other.kind === "phone" && other.id === line.id)?.frames === line.frames);
export const aWholePairIsNotCut = (): boolean => wrong !== "cut";
export const oneSocketOfEachKind = (): boolean => {
  const proven = lines.filter((line) => line.info?.proof === undefined);
  return proven.filter((line) => line.info?.role === "control").length <= 1
    && proven.filter((line) => line.info?.role === "warm").length <= 1
    && lines.every((line) => line.kind !== "phone" || lines.filter((other) => isData(other) && other.id === line.id).length <= 1);
};
