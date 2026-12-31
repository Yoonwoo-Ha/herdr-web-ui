import { constants } from "node:fs";
import { type FileHandle, lstat, mkdir, open, readdir, readFile, readlink, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, parse, relative, resolve, sep } from "node:path";
import type { Folder } from "../wire/v1.ts";
import type { Until } from "./index.ts";
import type { Named } from "./named.ts";
import { type Films, whole, within } from "./page.ts";

/** Why a file is not given or not written; `message` names no path. */
export class Refused extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly tag?: string) { super(message); }
}

/** As much text as can be edited, and as is given at once: of a longer one whoever asks may have a part. */
export const MOST_EDITED = 1024 * 1024;
const MOST_TEXT = 8 * 1024 * 1024;
const MOST_ENTRIES = 2_000;
const PART = 256 * 1024;
/** So much of a file is given in one piece, which nothing takes back once it is. */
const MOST_AT_ONCE = 4 * 1024 * 1024;
/** Opened by its own address a file would be a page of this origin, which could do all that the person can: it gets none, and no script. */
export const ONLY_READ = { "cache-control": "no-store", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin", "content-security-policy": "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'" };
/** So many ways one path may be written, and so many files are told that a name may mean. */
const MOST_WAYS = 10, MOST_MEANT = 10;

/** Where programs keep their keys and records, in the person's own folder. */
const KEYS = [".ssh", ".aws", ".gnupg", ".claude", ".codex"];
const SECRET = /^(?:\.env(?:\..*)?|.*\.key|devices\.json)$/i;
/** The account's folder, and the one this process was told of where that is another. */
const homes = (): string[] => [homedir(), process.env["HOME"]].filter((home) => home !== undefined && isAbsolute(home)) as string[];
const WINDOWS = process.platform === "win32";

/** A device whose access ended while it was answered. */
export const revoked = (): Refused => new Refused(403, "revoked", "This device has no access any more");
const secret = (): Refused => new Refused(403, "secret", "Ovis does not open keys, passwords and its own records");
const inside = (folder: string, path: string): boolean => {
  const way = relative(folder, path);
  return way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way);
};
const parts = (path: string): string[] => path.toLowerCase().split(/[\\/]/);
/** Names that hold secrets wherever they lie. A remote's address in `.git/config` often has a token. */
const isSecret = (path: string): boolean => parts(path).some((name) => SECRET.test(name)) || (parts(path).includes(".git") && parts(path).at(-1) === "config");

/**
 * The files of this PC as its person may see and edit them. Whoever asks may type into its terminals too, so what is
 * kept from them here is kept from accidents: an agent, a repository or a page writes a path, and a tap opens it. All
 * rules are about where a path really leads and about the very file that was opened, never about how it was written.
 */
export class Files {
  #saving: Promise<unknown> = Promise.resolve();

  /** The folders nobody reaches into, as they are written. */
  get closed(): string[] { return this.#closed(homes()); }

  /** `kept`: folders nobody reaches into, beside the ones in KEYS: where Ovis has its own records. */
  constructor(private readonly kept: readonly string[] = []) {}

  /** The folder's entries, or the file, whole or the part that `range` wants, `until` the right to it ends, and nothing while it is still what `known` names. `anyLetters`: who asks reads a text that is not UTF-8 too. `inParts`: a large one comes in small parts whoever asks. `folder` is the pane's, for a path that begins nowhere; null without a pane. */
  async read(path: string, folder: string | null, { range = null, known = null, download = false, anyLetters = false, until, inParts = false }: { range?: string | null; known?: string | null; download?: boolean; anyLetters?: boolean; until?: Until | undefined; inParts?: boolean } = {}): Promise<Response> {
    const real = await this.reach(path, folder ?? ""), isKnown = (tag: string): boolean => known !== null && strong(known) === strong(tag);
    if ((await lstat(real)).isDirectory()) {
      const found = await list(real), allow = await this.#takes(join(real, "new"), folder) ? "GET, PUT" : "GET";
      // by what somebody sees of it: the size of a file that is written all the time makes no other list
      const etag = `W/${tagOf(Buffer.from(JSON.stringify([found.path, found.cut, allow, found.entries.map(({ name, folder }) => [name, folder])])))}`;
      const headers = { "cache-control": "no-store", allow, etag };
      return isKnown(etag) ? new Response(null, { status: 304, headers }) : Response.json(found, { headers });
    }
    const file = await this.#open(real, constants.O_RDONLY);
    let streams = false;
    try {
      const info = await file.stat({ bigint: true }), size = Number(info.size);
      const start = await part(file, 0, Math.min(size, MOST_EDITED)), letters = lettersOf(start, start.length < size), text = letters !== null && (anyLetters || isText(start, start.length < size));
      const type = typeOf(real, text), whole = start.length === size;
      const wanted = range === null ? null : rangeOf(range, size);
      if (type === "text/plain" && size > MOST_TEXT && !wanted && !download) throw new Refused(413, "too_large", "This text is too long to show at once");
      const headers = new Headers({
        "content-type": type === "text/plain" ? `text/plain; charset=${letters}` : type,
        "content-disposition": `${download || type === "application/octet-stream" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(basename(real)).replace(/['()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16)}`)}; size=${size}`,
        etag: text && whole ? tagOf(start) : `"${info.mtimeNs}-${size}"`,
        allow: whole && isText(start) && await this.#editable(real, folder ?? "") ? "GET, PUT" : "GET",
        "accept-ranges": "bytes", ...ONLY_READ,
      });
      // a browser's own PDF viewer does not start under this, and runs no script of the PDF on this origin
      if (type === "application/pdf") headers.delete("content-security-policy");
      if (isKnown(headers.get("etag")!)) return new Response(null, { status: 304, headers });
      if (wanted === "none") return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
      const [from, to] = wanted ?? [0, size];
      if (wanted) headers.set("content-range", `bytes ${from}-${to - 1}/${size}`);
      headers.set("content-length", String(to - from));
      const init = { status: wanted ? 206 : 200, headers };
      // Bun tells the length of what it has whole, and of no stream: without it nobody sees how far a download is. But it sends that to its end, also where the right to it is over before: only a stream stops then
      const bytes = to <= start.length ? start.subarray(from, to) : to - from <= MOST_AT_ONCE && !inParts ? await part(file, from, to - from) : null;
      if (bytes?.length === to - from) return new Response(bytes, init);
      streams = true;
      return new Response(stream(file, from, to, until), init);
    } finally { if (!streams) await file.close(); }
  }

  /** Where the file at `path` stands, for a program that reads it as the person has asked it to: none that `read` would not give. */
  async handed(path: string, folder: string): Promise<string> {
    const real = await this.reach(path, folder);
    await (await this.#open(real, constants.O_RDONLY)).close();
    return real;
  }

  /** The page at `path`, as `read` gives a file and as a text too, with what it shows from its own folder put into it: nothing that `read` would not give, and nothing that only a link leads to. `films`: where those play from that are too large for that. */
  async page(path: string, folder: string | null, known: string | null = null, films: Films | null = null): Promise<Response> {
    const page = await this.reach(path, folder ?? ""), bytes = await this.#whole(page, MOST_TEXT);
    if (typeof bytes === "string") throw new Refused(413, "too_large", "This page is too long to show");
    const letters = lettersOf(bytes, false);
    if (letters === null) throw new Refused(415, "no_text", "This is no page");
    const { html, same, keep } = await whole(new TextDecoder(letters).decode(bytes), page, async (path, most) => {
      try {
        const real = await this.reach(path, "");
        return within(page, real) === null ? null : await this.#whole(real, most);
      } catch { return null; }
    }, films);
    // its tag names what its films play from, too: that ends after a while, and with Ovis itself, and whoever has the page then needs it anew
    const is = tagOf(Buffer.from(same)).slice(1, -1), [, was, had = ""] = /^"([\da-f]+)(?:-([\w-]+))?"$/.exec(strong(known ?? "")) ?? [];
    const headers = (films: string) => ({ ...ONLY_READ, "content-type": "text/plain; charset=utf-8", etag: `"${is}${films && `-${films}`}"` });
    if (was === is && (!keep || films?.plays(had))) return new Response(null, { status: 304, headers: headers(had) });
    return new Response(html, { headers: headers(keep?.() ?? "") });
  }
  /** All of the file that stands at `real`, and of one with more than `most` bytes only which one that is, by the disk's own numbers. */
  async #whole(real: string, most: number): Promise<Buffer<ArrayBuffer> | string> {
    const file = await this.#open(real, constants.O_RDONLY);
    try {
      const { size, dev, ino } = await file.stat({ bigint: true });
      return size > most ? `${dev}:${ino}` : await part(file, 0, Number(size));
    } finally { await file.close(); }
  }

  /**
   * Writes `text` over the file, which must still be the one that `tag` names, and answers its new tag. Only a text below
   * the pane's folder. It is written into the file as it stands, so that its owner, its rights and its lists stay too.
   * `access` ends when who asks may write no more: a save that still waits is then not made.
   */
  async write(path: string, folder: string, tag: string, text: Uint8Array, access?: AbortSignal): Promise<string> {
    if (text.length > MOST_EDITED) throw new Refused(413, "too_large", "This text is too long to edit here");
    if (!isText(text)) throw new Refused(415, "no_text", "Only text can be written here");
    // one after the other: two that began with the same text would both find it unchanged
    const saved = this.#saving.then(async () => {
      const real = await this.reach(path, folder);
      if (!await this.#editable(real, folder)) throw new Refused(403, "outside", "Only a file below the pane's folder can be edited");
      const file = await this.#open(real, constants.O_RDWR);
      try {
        const { size } = await file.stat();
        const before = await part(file, 0, Math.min(size, MOST_EDITED + 1));
        if (before.length > MOST_EDITED || !isText(before)) throw new Refused(415, "no_text", "Only a short text can be edited here");
        if (tagOf(before) !== strong(tag)) throw new Refused(412, "changed", "The file has changed since it was opened", tagOf(before));
        if (access?.aborted) throw revoked();
        try { await put(file, text); } catch (error) {
          await put(file, before).catch(() => { /* the first fault is the one to tell */ });
          throw error;
        }
        // an editor that puts a new file in the place of the old one did so meanwhile: ours went into the old one
        const mine = await file.stat({ bigint: true });
        if (await identity(real) !== `${mine.dev}:${mine.ino}`) throw new Refused(409, "moved", "The file was replaced just now");
        return tagOf(text);
      } finally { await file.close(); }
    });
    this.#saving = saved.catch(() => {});
    return await saved;
  }

  /** Makes an empty file, or a folder, where nothing stands yet, with the folders on the way to it, and answers the tag of a file. Only below the pane's folder, as for an edit. Without a pane, `folder` null, a folder for new work may be made anywhere but in Git's own. */
  async make(path: string, folder: string | null, what: "file" | "folder", access?: AbortSignal): Promise<string | null> {
    const named = placeOf(path, folder ?? ""), missing = [basename(named)];
    if (WINDOWS) await onThisPc(named, folder ?? "");
    let above = dirname(named);
    for (; dirname(above) !== above && !await lstat(above).catch(() => null); above = dirname(above)) missing.unshift(basename(above));
    const real = join(await this.reach(above, folder ?? ""), ...missing), parent = dirname(real);
    const names = [named, ...await namesOf(real)];
    if (names.some(isSecret) || await this.#isKept(names)) throw secret();
    // Windows writes some names as others, and some of them are devices
    if (WINDOWS && missing.some((name) => /[<>:"|?*]|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name))) throw new Refused(400, "invalid", "Windows has no such name");
    // Git's own folder may lie elsewhere, and only its link have that name
    if ((folder === null && what === "file") || parts(named).includes(".git") || !await this.#takes(real, folder)) throw new Refused(403, "outside", "Only below the pane's folder something can be made");
    if (access?.aborted) throw revoked();
    try {
      if (missing.length > 1) await mkdir(parent, { recursive: true });
      if (await realpath(parent) !== parent) throw new Refused(409, "moved", "The folder was replaced just now");
      if (access?.aborted) throw revoked();
      if (what === "folder") await mkdir(real); else await (await open(real, "wx")).close();
      return what === "folder" ? null : tagOf(new Uint8Array());
    } catch (error) {
      // a file on the way to it, of which Windows says that nothing is there, or one of its own name
      const { code = "" } = error as NodeJS.ErrnoException, blocked = WINDOWS && code === "ENOENT" && (await lstat(above).catch(() => null))?.isFile();
      if (blocked || ["EEXIST", "ENOTDIR"].includes(code)) throw new Refused(409, "exists", "Something of this name is there already");
      throw error;
    }
  }

  /**
   * What may be meant by a `path` where nothing is: the same letters as the disk writes them, or else the files further
   * below the pane's folder that end in `named` (`ending`), the path as an agent wrote it, who leaves out folders; the
   * folders where it ends in a slash. That is a file of this folder: a pane that has gone elsewhere since has none for it.
   * None that a person may not open.
   * `more`: there are more.
   */
  async meant(path: string, folder: string, named: string | null, ending: Named["ending"]): Promise<{ files: string[]; more: boolean }> {
    const place = placeOf(path, folder), end = named === null || isAbsolute(named) || named.startsWith("~") ? "." : normalize(named);
    // it may be asked of a folder that is not the one where nothing was
    let files = inside(folder, place) && await identity(place) !== null ? [place] : await inOtherLetters(place, folder);
    if (files.length === 0 && isAbsolute(folder) && inside(folder, place) && end !== "." && !end.startsWith("..")) files = (await ending(await this.reach(folder, folder), end.split(sep).join("/"))).map((one) => join(folder, one));
    const opens = await Promise.all(files.map((one) => this.#opens(one, folder)));
    files = files.filter((_, at) => opens[at]);
    return { files: files.slice(0, MOST_MEANT), more: files.length > MOST_MEANT };
  }
  async #opens(path: string, folder: string): Promise<boolean> {
    try {
      const real = await this.reach(path, folder);
      if (!(await lstat(real)).isDirectory()) await (await this.#open(real, constants.O_RDONLY)).close();
      return true;
    } catch { return false; }
  }

  /** Where `path` really leads, if a person may go there. */
  async reach(path: string, folder: string): Promise<string> {
    const named = placeOf(path, folder);
    if (isSecret(named)) throw secret();
    if (WINDOWS) await onThisPc(named, folder);
    const real = await realpath(named), names = await namesOf(real);
    if (names.some((name) => isSecret(name) || (process.platform === "linux" && /^\/(?:proc|sys)(?:\/|$)/.test(name)))) throw secret();
    const kept = await this.#kept();
    for (const name of names) {
      for (let at = name; ; at = dirname(at)) {
        // another name of it may lie where this person may not look. Nothing is missed: a folder that is closed here is known by a name they reach, and that is one of `names` too
        const id = await identity(at).catch((error: NodeJS.ErrnoException) => { if (name !== real && error.code === "EACCES") return null; throw error; });
        if (id && kept.has(id)) throw secret();
        if (dirname(at) === at) break;
      }
    }
    return real;
  }

  /** The folders nobody reaches into, also those that are not there yet. */
  #closed(own: readonly string[]): string[] { return [...this.kept, ...own.flatMap((home) => KEYS.map((name) => join(home, name)))]; }

  /** What they are by the disk's own numbers: a link or another spelling leads to the same. */
  async #kept(): Promise<Set<string>> {
    const ids = await Promise.all(this.closed.map(identity));
    return new Set(ids.filter((id) => id !== null));
  }

  /** Whether one of `names` is in such a folder by its name: one that is not there has no number, and would be made with rights for everybody. */
  async #isKept(names: readonly string[]): Promise<boolean> {
    const fold = (path: string): string => path.normalize("NFC").toLowerCase().toUpperCase();
    const closed = this.#closed([...homes(), ...await Promise.all(homes().map((home) => realpath(home).catch(() => home)))]);
    return closed.some((folder) => names.some((name) => inside(fold(folder), fold(name))));
  }

  /** Whether something new may stand at `real`: below the pane's folder, or without a pane, as for new work, anywhere but in Git's. */
  async #takes(real: string, folder: string | null): Promise<boolean> { return folder === null ? !await isGits(real) : await this.#editable(real, folder); }

  /** Not in Git's own folder, whose hooks are programs, and nowhere while the pane stands above the folders with keys. */
  async #editable(real: string, folder: string): Promise<boolean> {
    if (!isAbsolute(folder)) return false;
    const own = await realpath(folder).catch(() => null);
    // an agent's folder may be gone while its terminal is still there
    if (own === null) return false;
    const above = await Promise.all(homes().map(async (home) => inside(own, await realpath(home).catch(() => home))));
    return own !== real && inside(own, real) && !above.includes(true) && !await isGits(real);
  }

  /** Opens the file that stands at `real`: one with a second name may be a secret by that, and a pipe or a device is none. */
  async #open(real: string, how: number): Promise<FileHandle> {
    if (!(await lstat(real)).isFile()) throw new Refused(403, "no_file", "This is no ordinary file");
    const file = await open(real, how | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const [mine, there, now] = await Promise.all([file.stat({ bigint: true }), lstat(real, { bigint: true }), realpath(real)]);
      if (!mine.isFile() || mine.dev !== there.dev || mine.ino !== there.ino || now !== real) throw new Refused(409, "moved", "The file was moved just now");
      if (mine.nlink > 1n) throw new Refused(403, "linked", "This file has a second name on the disk");
      return file;
    } catch (error) {
      await file.close();
      throw error;
    }
  }
}

/** In Git's own folder. */
const isGits = async (path: string): Promise<boolean> => (await namesOf(path)).some((name) => parts(name).includes(".git"));

/** What a person wrote as a path, from its root. */
function placeOf(path: string, folder: string): string {
  const written = path === "~" ? homedir() : /^~[\\/]/.test(path) ? join(homedir(), path.slice(2)) : path;
  if (!written || /\p{Cc}/u.test(written) || (!isAbsolute(written) && !isAbsolute(folder))) throw new Refused(400, "invalid", "This is no path");
  return resolve(folder, written);
}

/** The ways this disk has `path` written, whose letters may each be one or taken apart, as a Mac writes them: none where they are the same in both, or where nothing is. */
async function inOtherLetters(path: string, folder: string): Promise<string[]> {
  const { root } = parse(path), other = (name: string): boolean => name.normalize("NFC") !== name.normalize("NFD");
  if (!other(path)) return [];
  let found = [root];
  for (const name of path.slice(root.length).split(sep).filter(Boolean)) {
    const next = await Promise.all(found.map(async (at) => {
      const same = join(at, name);
      if (WINDOWS) await onThisPc(same, folder);
      if (await lstat(same).catch(() => null)) return [same];
      return other(name) ? (await readdir(at).catch(() => [])).filter((one) => one.normalize("NFC") === name.normalize("NFC")).map((one) => join(at, one)) : [];
    }));
    found = next.flat().slice(0, MOST_WAYS);
  }
  return found;
}

/** What stands at `path`, by the disk's own numbers; null for nothing. */
async function identity(path: string): Promise<string | null> {
  try {
    const { dev, ino } = await stat(path, { bigint: true });
    return `${dev}:${ino}`;
  } catch (error) {
    const { code = "" } = error as NodeJS.ErrnoException;
    if (["ENOENT", "ENOTDIR"].includes(code)) return null;
    // Windows follows no link there that it does not trust, as the one an Ovis of the earlier name left: it is asked where that leads
    const to = WINDOWS && code === "EUNKNOWN" ? await readlink(path).catch(() => null) : null;
    if (to) return identity(resolve(dirname(path), to));
    throw error;
  }
}

/** The path, and the others that lead to the same place where Linux has a part of a disk mounted twice. */
async function namesOf(path: string): Promise<string[]> {
  if (process.platform !== "linux") return [path];
  const mounts = (await readFile("/proc/self/mountinfo", "utf8")).trim().split("\n").map((line) => {
    const [, , disk, root, at] = line.split(" ").map((field) => field.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8))));
    return { disk: disk!, root: root!, at: at! };
  });
  // of two at one place the later one is on top
  const own = mounts.filter(({ at }) => inside(at, path)).reduce((found, mount) => mount.at.length >= found.at.length ? mount : found);
  const onDisk = join(own.root, relative(own.at, path));
  return [path, ...mounts.filter(({ disk, root }) => disk === own.disk && inside(root, onDisk)).map(({ root, at }) => join(at, relative(root, onDisk)))];
}

/** Windows signs in to whatever host a path names, with the person's password: so none but the pane's own, also behind a link. */
async function onThisPc(path: string, folder: string): Promise<void> {
  const { root } = parse(path);
  if (!/^[a-z]:\\$/i.test(root) && root.toLowerCase() !== parse(resolve(folder)).root.toLowerCase()) throw new Refused(403, "elsewhere", "This path leads to another PC");
  // `file:name` is a second content of the file, and one way more to write its name
  if (path.slice(root.length).includes(":")) throw new Refused(400, "invalid", "This is no path");
  let at = root;
  for (const name of path.slice(root.length).split("\\")) {
    at = join(at, name);
    const there = await lstat(at).catch(() => null);
    if (!there) return;
    if (there.isSymbolicLink()) throw new Refused(403, "link", "Ovis follows no links on Windows");
  }
}

/** Names as people count: 2 comes before 10. One that is made for each two of them would hold up all terminals while a large folder stands open. */
const { compare } = new Intl.Collator(undefined, { numeric: true });
async function list(path: string): Promise<Folder> {
  const names = (await readdir(path)).sort(compare);
  const entries = await Promise.all(names.slice(0, MOST_ENTRIES).map(async (name) => {
    const at = join(path, name);
    // a link says what it leads to; one that leads nowhere is left out
    const info = await lstat(at).then((own) => own.isSymbolicLink() && !WINDOWS ? stat(at) : own).catch(() => null);
    return info && { name, folder: info.isDirectory(), size: info.size, changed: Math.round(info.mtimeMs) };
  }));
  return { path, entries: entries.filter((entry) => entry !== null).sort((a, b) => Number(b.folder) - Number(a.folder)), cut: names.length > MOST_ENTRIES };
}

/** UTF-8 without a NUL; the last letter may be missing where it is only the start of a file. */
export function isText(bytes: Uint8Array, start = false): boolean {
  if (bytes.includes(0)) return false;
  try { new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: start }); return true; } catch { return false; }
}

/** Those that a text may have: tabs, the ends of lines and pages, the end of a file of DOS, and what a terminal is told. */
const CONTROLS = [0x07, 0x08, 0x09, 0x0a, 0x0c, 0x0d, 0x1a, 0x1b];
/**
 * How the letters of a text are written, null for what is no text. In a Korean one from before UTF-8 most signs are of
 * the 2,350 syllables it had then, which other letters are only by chance; its lines and marks do not count, nor do
 * Chinese signs, unless there are many more of them. Where nobody can tell, it is read as UTF-8, with a sign for each
 * letter that is none, unless those are a third of it: that is no text. Only UTF-8 can be edited.
 */
function lettersOf(bytes: Buffer, start: boolean): "utf-8" | "utf-16le" | "utf-16be" | "euc-kr" | null {
  const mark = bytes.toString("latin1", 0, 2);
  if (mark === "\xff\xfe") return "utf-16le";
  if (mark === "\xfe\xff") return "utf-16be";
  if (bytes.includes(0)) return null;
  if (isText(bytes, start)) return "utf-8";
  if (bytes.some((byte) => byte < 0x20 && !CONTROLS.includes(byte))) return null;
  const signs = bytes.toString("latin1").match(/[\x81-\xfe][^]/g) ?? [], count = (kind: RegExp): number => signs.filter((sign) => kind.test(sign)).length;
  const syllables = count(/[\xb0-\xc8][\xa1-\xfe]/), chinese = count(/[\xca-\xfd][\xa1-\xfe]/), marks = count(/[\xa1-\xa3\xa6-\xac][\xa1-\xfe]/);
  if (syllables * 2 > signs.length - chinese - marks && syllables * 4 > chinese) return "euc-kr";
  const read = bytes.toString("utf8");
  return (read.match(/\ufffd/g)?.length ?? 0) * 3 > read.length ? null : "utf-8";
}

/** Pictures, sound, films and PDFs are what their name says; any other text is only text, a page and a script too. */
function typeOf(path: string, text: boolean): string {
  const [type] = Bun.file(path).type.split(";");
  return /^(?:image|audio|video)\/|^application\/pdf$/.test(type!) ? type! : text ? "text/plain" : "application/octet-stream";
}

/** A tag as it was given: whoever packs an answer on its way calls it a weak one. */
const strong = (tag: string): string => tag.replace(/^W\//, "");
const tagOf = (bytes: Uint8Array): string => `"${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}"`;

/** The bytes from the first to before the second; null for a header that means nothing, "none" for a part there is not. */
function rangeOf(header: string, size: number): [number, number] | "none" | null {
  const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(header.trim()) ?? [];
  if (first === undefined || (!first && !last)) return null;
  const from = first ? Number(first) : Math.max(0, size - Number(last)), to = first && last ? Math.min(size, Number(last) + 1) : size;
  return from < to ? [from, to] : "none";
}

async function part(file: FileHandle, from: number, length: number): Promise<Buffer<ArrayBuffer>> {
  const bytes = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const { bytesRead } = await file.read(bytes, read, length - read, from + read);
    if (bytesRead === 0) break;
    read += bytesRead;
  }
  return bytes.subarray(0, read);
}

async function put(file: FileHandle, bytes: Uint8Array): Promise<void> {
  for (let at = 0; at < bytes.length;) at += (await file.write(bytes, at, bytes.length - at, at)).bytesWritten;
  await file.truncate(bytes.length);
  await file.sync();
}

/** The file from one place to before another, closed at the end, when nobody reads on and when the right to it ends. */
function stream(file: FileHandle, from: number, to: number, until: Until | undefined): ReadableStream<Uint8Array> {
  let at = from, open = true, released = (): void => {};
  const close = async (): Promise<void> => {
    if (!open) return;
    open = false;
    released();
    await file.close();
  };
  return new ReadableStream<Uint8Array>({
    start(reader) {
      released = until?.(() => { if (open) reader.error(new Error("The right to this file ended")); void close().catch(() => {}); }) ?? released;
      // it had ended before it was heard of
      if (!open) released();
    },
    async pull(reader) {
      try {
        const bytes = await part(file, at, Math.min(PART, to - at));
        if (!open) return;
        at += bytes.length;
        if (bytes.length > 0) reader.enqueue(bytes);
        // cut short meanwhile: an end before the length that was told is a fault to who reads
        if (bytes.length === 0) throw new Error("The file ended early");
        if (at < to) return;
        await close();
        reader.close();
      } catch (error) {
        if (!open) return;
        await close().catch(() => {});
        reader.error(error);
      }
    },
    cancel: () => close().catch(() => {}),
  }, { highWaterMark: 0 });
}
