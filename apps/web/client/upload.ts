import { MOST_BYTES, Piece } from "../../../packages/wire/v1.ts";
import { type Attached, PATIENCE_MS, post, type Unkept, uuid } from "./outbox.ts";
import { photo } from "./photo.ts";
import { bytesOf } from "./whole.ts";

/** Those of `files` that can be sent, and the others with how large they are, in words; "" where there is none. */
export function fitting(files: readonly File[]): { fit: File[]; large: string } {
  const fits = ({ size }: File): boolean => size <= MOST_BYTES;
  return { fit: files.filter(fits), large: files.filter((file) => !fits(file)).map(({ name, size }) => `${name} (${Math.ceil(size / 2 ** 20)} MB)`).join(", ") };
}

/**
 * So many bytes go at a time: as many as the line carried in two seconds before, so that a slow one loses little with a cut,
 * and a fast one waits seldom. But no more than so many times as many: a few are through a slow line at once, too.
 */
const LEAST = 16 * 1024, MOST = 1024 * 1024, PIECE_MS = 2_000, GROWS = 4;
/** This window, among all that hand the same message over: the PC lets one of them send at a time. The others ask as often. */
const WINDOW = uuid(), ASKS_MS = 5_000;

/**
 * Sends the files that have no path yet, one after another, and says whether the PC has them all: why not where it does not
 * take one, null where it was not reached twice in turn or nobody wants it any more (`wanted`). With the same `id` another
 * try goes on where the last one ended, also one after the page was loaded again. `far` hears which part of all is there.
 * Each goes as `as` makes it.
 */
export async function uploadTo(at: string, files: readonly Attached[], id: string, wanted: () => boolean, far: (part: number) => void, as: (file: File) => File | Promise<File> = photo): Promise<true | Unkept | null> {
  const bodies = await Promise.all(files.map(async ({ file, path }) => path === undefined ? as(file) : file)), all = bodies.reduce((sum, { size }) => sum + size, 0) || 1;
  let before = 0;
  for (const [i, attached] of files.entries()) {
    const body = bodies[i]!;
    if (attached.path === undefined) {
      const isDrawn = body !== attached.file;
      // drawn once more, in another window or after a new start, it may have other bytes, which must not mix
      const kept = await inPieces(at, { name: isDrawn ? body.name : attached.name, of: `${id}-${i}`, sum: isDrawn ? await sumOf(body) : "" }, body, wanted, (there) => far((before + there) / all));
      if (typeof kept !== "string") return kept;
      attached.path = kept;
    }
    before += body.size;
  }
  return true;
}

/** So long after the last of it that arrived an upload is given up, and so long after a miss it is tried again. */
const GIVEN_UP_MS = 60_000, AGAIN_MS = 1_500;

/** The same for somebody who looks on, and whether the PC has them all then: a cut costs only what was on its way. `far` hears nothing any more once nobody wants it. */
export async function carry(at: string, files: readonly Attached[], wanted: () => boolean, far: (part: number) => void, as?: (file: File) => File): Promise<boolean> {
  const id = uuid();
  let done: Awaited<ReturnType<typeof uploadTo>> = null, most = 0;
  for (let last = Date.now(); done === null && wanted() && Date.now() - last < GIVEN_UP_MS;) {
    done = await uploadTo(at, files, id, wanted, (part) => {
      if (part <= most || !wanted()) return;
      most = part;
      last = Date.now();
      far(part);
    }, as);
    if (done === null) await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
  }
  return done === true;
}

/** The same for the same bytes; `crypto.subtle` is only there with https. */
const sumOf = async (file: File): Promise<string> => (new Uint8Array(await bytesOf(file)).reduce((sum, byte) => Math.imul(sum ^ byte, 16_777_619), 0) >>> 0).toString(36);

/** Where the PC keeps it, or why it does not take it; null as above. */
async function inPieces(at: string, its: { name: string; of: string; sum: string }, file: File, wanted: () => boolean, far: (there: number) => void): Promise<string | Unkept | null> {
  // without a size it only asks how much is there: before it sends anything, and after a cut
  let there = 0, size = 0, missed = false;
  while (wanted()) {
    const from = Date.now(), piece = file.slice(there, there + size);
    const answer = await post(`${at}/pieces?${new URLSearchParams({ ...its, by: WINDOW, size: String(file.size), ...size > 0 && { at: String(there) } })}`, piece, PATIENCE_MS).catch(() => null);
    if (!answer) {
      if (missed) return null;
      missed = true;
      size = 0;
      continue;
    }
    const now = Piece.safeParse(answer.said).data;
    // what no Ovis has said tells nothing but its status
    if (!now) return (!answer.ok && answer.said as Unkept | undefined) || { code: "", message: `HTTP ${answer.status}` };
    far(there = now.there);
    if (now.path !== undefined) return now.path;
    const { waits } = now;
    // that it can ask says nothing of whether a piece goes through, as of a file that changed on the disk since
    if (size > 0 || waits !== undefined) missed = false;
    if (waits !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(waits, ASKS_MS)));
      size = 0;
    } else size = Math.round(Math.max(LEAST, Math.min(MOST, size * GROWS, piece.size / (Date.now() - from || 1) * PIECE_MS)));
  }
  return null;
}
