import { BinaryReader, WireType } from "@bufbuild/protobuf/wire";
import { basename, dirname } from "node:path";
import type { Runs } from "../../wire/v1.ts";
import type { Stretch } from "../agent.ts";
import { type Json, type jsonlRecords, type Line, PAGE, stretch, titled, type Told } from "../jsonl.ts";
import { readStore } from "../stores.ts";
import { Work } from "../work.ts";

/**
 * Since 2.0 Grok Build keeps each conversation in a database of its own, in pieces that go by what their bytes add up to. The
 * newest root names the turns, and a turn what was asked and each step of the answer. Whatever comes or is taken back makes a
 * new root, and the old pieces stay. A root names what the model was given as well: that is no chat, and is not read.
 *
 * What stands here of the numbers in a piece is all that is known of them. Of its tools only the one that reads a file is.
 */
export const isStore = (record: string): boolean => basename(record) === "session.sqlite";

/** The fields of a piece by their numbers: a number, or bytes that are a text or a piece in turn. */
type Piece = Map<number, (number | Uint8Array)[]>;
function pieceOf(bytes: Uint8Array): Piece {
  const reader = new BinaryReader(bytes), fields: Piece = new Map();
  while (reader.pos < reader.len) {
    const [number, kind] = reader.tag();
    if (kind !== WireType.Varint && kind !== WireType.LengthDelimited) { reader.skip(kind); continue; }
    const value = kind === WireType.Varint ? Number(reader.uint64()) : reader.bytes(), known = fields.get(number);
    if (known) known.push(value); else fields.set(number, [value]);
  }
  return fields;
}
const bytesIn = (piece: Piece | undefined, number: number): Uint8Array[] => (piece?.get(number) ?? []).filter((value) => typeof value !== "number");
const inside = (piece: Piece | undefined, ...path: number[]): Piece | undefined => path.reduce<Piece | undefined>((at, number) => { const [bytes] = bytesIn(at, number); return bytes && pieceOf(bytes); }, piece);
const textIn = (piece: Piece | undefined, number: number): string | undefined => { const [bytes] = bytesIn(piece, number); return bytes && new TextDecoder().decode(bytes); };
const timeIn = (piece: Piece | undefined, number: number): number | null => { const [at] = piece?.get(number) ?? []; return typeof at === "number" && at > 0 ? at : null; };

/** A step of an answer: words, or a tool, which is over once it says when. */
function stepOf(step: Piece, id: string): Json {
  const said = inside(step, 1), tool = inside(step, 2), file = textIn(inside(tool, 8, 1), 1);
  if (said) return { says: textIn(said, 1) ?? "", at: timeIn(said, 2) };
  if (!tool) return {};
  return {
    calls: textIn(tool, 57) ?? id, at: timeIn(tool, 59), ...file === undefined ? { name: "tool", input: {} } : { name: "read_file", input: { path: file } },
    ...timeIn(tool, 60) !== null && { answer: textIn(inside(tool, 8, 2, 1), 1) ?? "" },
  };
}

/** The message of a turn stands at its first place, and each step of the answer at the next one. */
const PLACES = 1_000_000;
interface Conversation {
  turns: number;
  /** What stands from one place up to another: of more than `most` the last ones. */
  lines: (where: { from?: number; to?: number; most?: number }) => Line[];
  /** What all that stands before this place adds up to. */
  before: (at: number) => string;
  runs: Runs | undefined; mark: string;
}

function conversation<Result>(record: string, read: (conversation: Conversation) => Result): Result {
  return readStore(record, (store) => {
    const items = store.query<{ value: string | Uint8Array }, [string]>("SELECT value FROM ItemTable WHERE key = ?");
    const pieces = store.query<{ value: Uint8Array }, [string]>("SELECT value FROM cursorDiskKV WHERE key = ?");
    const item = (name: string): Json => Object(JSON.parse(Buffer.from(items.get(`agentHost:${name}`)?.value ?? "null").toString())) as Json;
    const piece = (id: string): Piece => pieceOf(pieces.get(`agentKv:blob:${id}`)!.value), named = (ids: Uint8Array[]): string[] => ids.map((id) => Buffer.from(id).toString("hex"));
    const { sessionId, origin, manifestVersion, latestRootBlobIdHex: root } = item("sessionManifest"), model: unknown = item("turnModel")["modelId"];
    if (manifestVersion !== 1 || origin !== "host-native" || sessionId !== basename(dirname(record)) || typeof root !== "string") throw new Error("This is no conversation that can be read");
    const turns = named(bytesIn(piece(root), 8)), known = new Map<number, { ids: string[]; over: boolean }>();
    /** The names of what was asked in a turn and of each step of the answer. */
    const turnAt = (turn: number): { ids: string[]; over: boolean } => {
      const own = known.get(turn) ? undefined : inside(piece(turns[turn]!), 1), found = known.get(turn) ?? { ids: named([...bytesIn(own, 1), ...bytesIn(own, 2)]), over: turn < turns.length - 1 || inside(own, 17)?.get(2)?.[0] === 2 };
      known.set(turn, found);
      return found;
    };
    return read({
      turns: turns.length, mark: `${root}.${String(model)}`, runs: typeof model === "string" && model ? { model: { id: model, name: model } } : undefined,
      before: (at) => {
        const turn = Math.floor(at / PLACES), place = at % PLACES;
        // a turn that was taken back has nothing left to add up
        return place > 0 && turn >= turns.length ? "" : Bun.hash([...turns.slice(0, turn), ...place > 0 ? turnAt(turn).ids.slice(0, place) : []].join()).toString(36);
      },
      lines: ({ from = 0, to = Infinity, most = Infinity }) => {
        const lines: Line[] = [];
        for (let turn = Math.min(Math.floor(to / PLACES), turns.length - 1); turn >= Math.floor(from / PLACES) && lines.length < most; turn--) {
          const { ids, over } = turnAt(turn), start = turn * PLACES;
          for (let place = Math.min(ids.length, to - start) - 1; place >= Math.max(0, from - start) && lines.length < most; place--) {
            const at = start + place, own = piece(ids[place]!), value: Json = place === 0 ? { asks: textIn(own, 1) ?? "", at: timeIn(own, 25) } : stepOf(own, ids[place]!);
            lines.push({ at, end: at + 1, value: { ...value, over: over && place === ids.length - 1 } });
          }
        }
        return lines.reverse();
      },
    });
  });
}

function tell({ asks, says, calls, at, name, input, answer, over }: Json): Told[] {
  return [
    ...asks?.trim() ? [{ type: "user" as const, at, text: asks.trim(), files: [] }] : [], ...says?.trim() ? [{ type: "text" as const, at, text: says.trim() }] : [],
    ...calls === undefined ? [] : [{ type: "call" as const, at, call: calls, name, input }, ...answer === undefined ? [] : [{ type: "answer" as const, call: calls, ok: true, text: answer }]],
    ...over ? [{ type: "over" as const }] : [],
  ];
}

/** Whether this can be read: another version may write it in another way. */
export function isReadable(record: string): boolean {
  try { return conversation(record, ({ lines }) => lines({ most: 1 }).length >= 0); } catch { return false; }
}

/** So many steps are looked through at most to see what went on before. */
const FAR = 500;

export const stores: Pick<ReturnType<typeof jsonlRecords>, "read" | "work" | "detail" | "mark" | "first" | "about"> = {
  read: (record, from = {}) => Promise.resolve(conversation(record, ({ turns, lines, before, runs }): Stretch | null => {
    const follows = "after" in from, [place = turns * PLACES, was, told = 0] = (follows ? from.after : from.before)?.split(".") ?? [], at = Number(place);
    const found = lines(follows ? { from: at } : { to: at, most: PAGE }), start = found[0]?.at ?? 0, last = found.at(-1), end = last?.end ?? at;
    // somebody went back in it: to before this place, or behind it, and less follows now than was told
    if (was !== undefined && before(at) !== was || end < Number(told)) return null;
    const page = stretch(found, tell, !follows && start > 0 ? `${start}.${before(start)}` : null, end, null);
    // a step may still be written, and gets another name with each word
    const after = last && !last.value["over"] ? Math.min(Number(page.after), last.at) : Number(page.after);
    return { ...page, after: `${after}.${before(after)}.${end}`, ...runs && { runs } };
  })),
  work: (record, far = false) => Promise.resolve(conversation(record, ({ turns, lines }) => {
    const found = lines(far ? { most: FAR } : { from: Math.max(0, turns - 1) * PLACES }), work = new Work(!found[0]?.at, false);
    for (const { value } of found) for (const item of tell(value)) work.take(item);
    // nobody knows how it writes down what runs behind its turn
    work.unread = true;
    return work;
  })),
  detail: (record, entry) => Promise.resolve(conversation(record, ({ lines }) => {
    const [at, index] = entry.split(".").map(Number) as [number, number], told = lines({ from: at, to: at + 1 }).flatMap(({ value }) => tell(value)), call = told[index], answer = told.find((item) => item.type === "answer");
    return call?.type === "call" ? { given: call.input, answer: answer?.type === "answer" ? answer.text : null } : null;
  })),
  mark: (record) => Promise.resolve(conversation(record, ({ mark }) => mark)),
  first: (record) => Promise.resolve(conversation(record, ({ turns, lines }) => {
    for (let turn = 0; turn < turns; turn++) {
      const said: unknown = lines({ from: turn * PLACES, to: turn * PLACES + 1 })[0]?.value["asks"];
      // a command that somebody began with says nothing of what it is about
      if (typeof said === "string" && /^\s*[^\s/!]/.test(said)) return titled(said);
    }
    return null;
  })),
  // its folder stands elsewhere, and nobody has looked where
  about: () => Promise.resolve(null),
};
