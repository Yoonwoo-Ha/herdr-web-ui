import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MOST_BYTES } from "../wire/v1.ts";
import { isText } from "./files.ts";

/** So long the pieces of a file wait for the rest of it. */
const WAITS_MS = 24 * 60 * 60_000;
/** So long a piece may be on its way, and so long after it the same window has the turn still: less than one waits that begins again after a miss, so that another gets it then. */
const PIECE_MS = 30_000, TURN_MS = 2_000;

/** How the bytes of each kind of picture begin, the end that its name is given then, and those that say the same. `mif1` is written for two kinds. */
const PICTURES: readonly (readonly [begins: RegExp, end: string, ends: RegExp])[] = [
  [/^\x89PNG\r\n/, ".png", /\.png$/i], [/^\xff\xd8\xff/, ".jpg", /\.(?:jpe?g|jfif)$/i], [/^GIF8[79]a/, ".gif", /\.gif$/i], [/^RIFF.{4}WEBP/s, ".webp", /\.webp$/i],
  [/^.{4}ftyphe[iv][cmsx]/s, ".heic", /\.hei[cf]$/i], [/^.{4}ftypavi[fs]/s, ".avif", /\.avif$/i], [/^.{4}ftypm[is]f1/s, ".heic", /\.(?:hei[cf]|avif)$/i], [/^BM.{4}\0{4}/s, ".bmp", /\.bmp$/i], [/^(?:II\*\0|MM\0\*)/, ".tiff", /\.tiff?$/i],
];
/** Each of these begins in one way alone, so that no other file is one. */
const PLAIN = /\.(?:png|jpe?g|jfif|gif|webp)$/i;
/** So much of a file tells what it is. */
const START = 4_096;

/** What a file is called that says to be a picture and begins so. `isAll`: that is all of it. */
function named(name: string, start: Buffer, isAll: boolean): string {
  const begins = start.toString("latin1"), is = PICTURES.find(([sign]) => sign.test(begins));
  if (is ? is[2].test(name) : !PLAIN.test(name)) return name;
  return is ? name.replace(/\.[^.]*$/, is[1]) : `${name}${isText(start, !isAll) ? ".txt" : ".bin"}`;
}

/**
 * What somebody attached, under a name that says what it is where the one it came with says to be a picture: an agent goes by that,
 * and its model refuses a picture that is of another kind, or none. The file is answered whole, for whoever decides then where it is kept.
 */
export async function truly(name: string, body: ReadableStream<Uint8Array> | null, access?: AbortSignal): Promise<[name: string, body: ReadableStream<Uint8Array> | null]> {
  if (!PICTURES.some(([, , ends]) => ends.test(name))) return [name, body];
  access?.throwIfAborted();
  const parts = body?.getReader(), read: Uint8Array[] = [], stop = (): void => { void parts?.cancel().catch(() => { /* it broke by itself */ }); };
  let size = 0;
  access?.addEventListener("abort", stop, { once: true });
  try {
    // one part more than that says whether it goes on
    while (size <= START) {
      const part = (await parts?.read())?.value;
      if (!part) break;
      read.push(part);
      size += part.byteLength;
    }
  } finally { access?.removeEventListener("abort", stop); }
  access?.throwIfAborted();
  const whole = parts && new ReadableStream<Uint8Array>({
    async pull(stream) {
      const part = read.shift() ?? (await parts.read()).value;
      if (part) stream.enqueue(part); else stream.close();
    },
    cancel: (why) => parts.cancel(why),
  });
  return [named(name, Buffer.concat(read, Math.min(size, START)), size <= START), whole ?? null];
}

/** Takes each part of a file as it comes, and says whether that was all of it: false for one that is too large. It fails where its sender's `access` ends before it is whole. */
async function takes(body: ReadableStream<Uint8Array> | null, take: (part: Uint8Array) => unknown, access?: AbortSignal): Promise<boolean> {
  const parts = body?.getReader();
  // a sender that has fallen silent is waited for no longer: what is being read ends with this
  const stop = (): void => { void parts?.cancel().catch(() => { /* it broke by itself */ }); };
  access?.addEventListener("abort", stop, { once: true });
  let size = 0, isWhole = false;
  try {
    for (let part = await parts?.read(); part && !part.done; part = await parts!.read()) {
      access?.throwIfAborted();
      size += part.value.byteLength;
      if (size > MOST_BYTES) return false;
      await take(part.value);
    }
    access?.throwIfAborted();
    return isWhole = true;
  } finally {
    access?.removeEventListener("abort", stop);
    if (!isWhole) stop();
  }
}

/** Writes a new file, and says whether it could be kept. Of one that did not come whole nothing stays. */
async function put(path: string, body: ReadableStream<Uint8Array> | null, access?: AbortSignal): Promise<boolean> {
  access?.throwIfAborted();
  const file = await open(path, "wx", 0o600);
  let kept = false;
  try { return kept = await takes(body, (part) => file.writeFile(part), access); } finally {
    await file.close();
    if (!kept) await unlink(path);
  }
}

/** All of a file, for another machine; null for one that is too large. */
export async function allOf(body: ReadableStream<Uint8Array> | null, access?: AbortSignal): Promise<Uint8Array | null> {
  access?.throwIfAborted();
  const parts: Uint8Array[] = [];
  return await takes(body, (part) => parts.push(part), access) ? Buffer.concat(parts) : null;
}

/** What no shell reads anything into, and with its end, by which an agent knows a picture. */
export const cleaned = (name: string): string => name.normalize("NFC").replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^[._]+/, "").slice(-80) || "file";

/** The folder that is to have all of them, where somebody has named one. */
export const pasteFolder = (): string | undefined => { const own = process.env["OVIS_PASTE_DIR"]?.trim(); return own ? resolve(own.replace(/^~(?=[\\/]|$)/, () => homedir())) : undefined; };

/**
 * Keeps a file that somebody attached and answers its path; null for one that is too large. It lies beside the work of
 * its pane, as agents ask before they read anywhere else, in a folder that Git passes over. OVIS_PASTE_DIR names
 * another one for all.
 */
export async function keep(folder: string, name: string, body: ReadableStream<Uint8Array> | null, access?: AbortSignal): Promise<string | null> {
  access?.throwIfAborted();
  const own = pasteFolder(), into = own ?? join(folder || join(tmpdir(), "ovis"), ".ovis");
  await mkdir(into, { recursive: true });
  // not through a link: that is somebody's own folder
  if (!own && !(await lstat(into)).isSymbolicLink()) await writeFile(join(into, ".gitignore"), "*\n", { flag: "wx", mode: 0o600 }).catch(() => { /* there is one */ });
  const path = join(into, `${crypto.randomUUID().slice(0, 8)}-${cleaned(name)}`);
  return await put(path, body, access) ? path : null;
}

/** Why a file could not be kept, for whoever sent it: a code, and the same in words. */
export function whyNotKept(error: unknown): readonly [code: string, message: string] {
  const { code = "" } = Object(error) as { code?: string };
  return /^(?:ENOSPC|EDQUOT)$/.test(code) ? ["no_room", "The disk of the PC is full"] : /^(?:EACCES|EPERM|EROFS)$/.test(code) ? ["not_allowed", "Ovis may not write into the folder for files"] : ["failed", "The file could not be kept"];
}

const MOST_NAME = 160;
/** A name as somebody has it, as far as each system takes one: without what leads elsewhere or means something to Windows, and a long one without the end of what stands before its kind. */
export function nameFor(name: string): string {
  const [all, before = "", kind = ""] = /^(.*?)(\.[^.]{1,20})?$/su.exec(name.normalize("NFC").replace(/[\p{Cc}<>:"/\\|?*]+/gu, "_").replace(/[. ]+$/, ""))!;
  // a letter that is cut through is none
  const short = Buffer.byteLength(before) > MOST_NAME ? Buffer.from(before).subarray(0, MOST_NAME).toString().replace(/\uFFFD+$/, "") : before;
  return all ? `${/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(short) ? "_" : ""}${short}${kind}` : "file";
}

/** A file of this PC that a web page is given, and what to do once that has no more use for it. */
export interface Handed { path: string; gone?: () => void }

/** So long a file waits for the page that it was sent for, and that from the last piece of all that is sent with it. */
const LENT_MS = 10 * 60_000;
/** What is sent together has the same id but for a number at its end. */
const together = (of: string): string => of.replace(/-\d+$/, "");

/** Whether a program with that number runs, also one of somebody else's. */
const runs = (pid: number): boolean => { try { return process.kill(pid, 0); } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };

/**
 * Files that somebody gives a web page from their own device. The page reads each from the disk of this PC, under the name
 * that it had there: so each has a folder of its own, for as long as the page may read it.
 */
export class Lent {
  /** Those that no page has yet, by their paths. */
  readonly #waits = new Map<string, { of: string; gone: () => void; late: ReturnType<typeof setTimeout> }>();
  /** Several servers may have the same `folder`: this one's own in it has the number of its process for a name. */
  readonly #own: string;
  readonly #empty: Promise<unknown>;

  /** What is left in `folder` of a server that runs no more was for pages that went with it. */
  constructor(folder: string) {
    this.#own = join(folder, `${process.pid}`);
    this.#empty = readdir(folder).catch(() => []).then((names) => Promise.all(names.filter((name) => name === `${process.pid}` || !runs(Number(name))).map((name) => rm(join(folder, name), { recursive: true, force: true }).catch(() => { /* it stays */ }))));
  }

  /** Answers its path; null for one that is too large. `of` is the id that it was sent by. */
  async keep(name: string, body: ReadableStream<Uint8Array> | null, of: string, access?: AbortSignal): Promise<string | null> {
    await this.#empty;
    const into = join(this.#own, crypto.randomUUID()), path = join(into, nameFor(name)), gone = (): void => { void rm(into, { recursive: true, force: true }).catch(() => { /* the next server tries again */ }); };
    await mkdir(into, { recursive: true, mode: 0o700 });
    let kept = false;
    try { kept = await put(path, body, access); } finally { if (!kept) gone(); }
    if (!kept) return null;
    this.#waits.set(path, { of: together(of), gone, late: setTimeout(() => { this.#waits.delete(path); gone(); }, LENT_MS).unref() });
    return path;
  }

  /** Another piece comes: what is there of all that is sent with it waits as long from now on. */
  stays(of: string): void { for (const one of this.#waits.values()) if (one.of === together(of)) one.late.refresh(); }

  /** The one at that path, for the one page that gets it. */
  takes(path: string): Handed | undefined {
    const one = this.#waits.get(path);
    if (!one) return undefined;
    clearTimeout(one.late);
    this.#waits.delete(path);
    return { path, gone: one.gone };
  }
}

/** Files that come in pieces. What is there of one lies in `folder`, so that it is still there when this PC has begun anew. */
export class Pieces {
  /** Those that are whole, by their id: the answer to the last piece may be lost, and it comes again. */
  #whole = new Map<string, Promise<string | null>>();
  /** Which window sends a file, and until when it has the turn. */
  #turns = new Map<string, { by: string; until: number }>();

  constructor(private readonly folder: string) { void this.#clear().catch(() => { /* there is none yet */ }); }

  /** Gives `by` the turn to send this file, and answers what ends it, a little later; or for how long another window has it. */
  begins(of: string, by: string): (() => void) | number {
    const now = Date.now(), turn = this.#turns.get(of), mine = { by, until: now + PIECE_MS };
    if (turn && turn.by !== by && turn.until > now && !this.#whole.has(of)) return turn.until - now;
    for (const [of, { until }] of this.#turns) if (until < now) this.#turns.delete(of);
    this.#turns.set(of, mine);
    // of this piece only: the same window may have the next one on its way when a cut one ends
    return () => { mine.until = Date.now() + TURN_MS; };
  }

  /** How much is there of a file; or once it is all of it, what `keeps` answered. */
  async there(of: string, sum: string, size: number): Promise<number | string | null> {
    return this.#whole.get(of) ?? (await stat(this.#path(of, sum, size)).catch(() => null))?.size ?? 0;
  }

  /** Puts a piece where it belongs, unless one before it is missing, and answers how much is there; or once it is all of it, what `keeps` answers, which is asked once for each `of`, whatever its bytes. Of a piece whose sender's `access` ends meanwhile nothing stays. */
  async add(of: string, sum: string, size: number, at: number, piece: Uint8Array, keeps: (whole: ReadableStream<Uint8Array>) => Promise<string | null>, access?: AbortSignal): Promise<number | string | null> {
    if (this.#whole.has(of)) return this.#whole.get(of)!;
    const path = this.#path(of, sum, size);
    if (at === 0) {
      await mkdir(this.folder, { recursive: true, mode: 0o700 });
      await this.#clear();
    }
    access?.throwIfAborted();
    const file = await open(path, constants.O_RDWR | constants.O_CREAT, 0o600);
    let there: number, before = 0;
    try {
      ({ size: there } = await file.stat());
      before = there;
      if (at <= there) {
        // the same bytes, where it came before
        if ((await file.write(piece, 0, piece.byteLength, at)).bytesWritten < piece.byteLength) throw Object.assign(new Error("There is no room for it"), { code: "ENOSPC" });
        there = Math.max(there, at + piece.byteLength);
      }
      if (access?.aborted) await file.truncate(before);
    } finally { await file.close(); }
    if (access?.aborted) {
      if (before === 0) await unlink(path).catch(() => {});
      access.throwIfAborted();
    }
    // the same piece may have come twice at once, and the other one was the last: then this one has made the file anew that was taken away
    const known = this.#whole.get(of);
    if (!known && there < size) return there;
    const whole = (known ?? keeps(Bun.file(path).stream())).then(async (kept) => { await unlink(path).catch(() => {}); return kept; });
    if (!known) {
      this.#whole.set(of, whole);
      whole.catch(() => this.#whole.delete(of));
    }
    return whole;
  }

  #path(of: string, sum: string, size: number): string { return join(this.folder, `${of}-${size}-${sum}`); }

  async #clear(): Promise<void> {
    for (const name of await readdir(this.folder)) {
      const path = join(this.folder, name), last = await stat(path).catch(() => null);
      if (last && Date.now() - last.mtimeMs > WAITS_MS) await unlink(path).catch(() => {});
    }
  }
}
