import { type Asked, type Told } from "../protocol/read-file.ts";
import type { Failure } from "../protocol/v1.ts";
import { Refusal } from "./ask.ts";
import { ONLY_READ, Refused } from "./files.ts";
import type { Until } from "./index.ts";
import type { Runtime } from "./runtime.ts";

/** The `ovis` that the installer put there comes first: another program may have that name. 127: there is none. */
const OVIS = `o=$HOME/.local/bin/ovis
[ -x "$o" ] || o=$(command -v ovis) || exit 127
exec "$o" read-file "$1"`;
/** What it may say of a file. That machine is another one than this: nothing it answers becomes a page of this origin. */
const SAID = ["content-disposition", "content-range", "accept-ranges"];
const TYPES = /^(?:(?:image|audio|video)\/[\w.+-]+|application\/(?:pdf|json|octet-stream)|text\/plain)(?:;|$)/;

const missing = (): Refused => new Refused(424, "ovis_missing", "No Ovis was found on that machine");
const old = (): Refused => new Refused(424, "ovis_old", "The Ovis on that machine is too old to open its files from here");
const failed = (): Refused => new Refused(500, "failed", "The Ovis on that machine did not read it");
type Part = { status: number; headers: Headers; more: boolean; bytes: Buffer<ArrayBuffer> };

/**
 * The files of a machine that herdr-core reaches. What may be read there is decided by the Ovis that runs there, by the
 * rules it has for itself: where none does, nothing is opened. They are read and nothing else.
 */
export class FilesThere {
  constructor(private readonly exec: NonNullable<Runtime["exec"]>) {}

  /** `folder`: the pane's. The Ovis there may know no such pane; without a folder it refuses a path that begins nowhere. */
  async read(asked: URLSearchParams, folder: string | null, { range, known, until }: { range: string | null; known: string | null; until: Until | undefined }): Promise<Response> {
    const path = asked.get("path") ?? "", query = new URLSearchParams({ path: !folder?.startsWith("/") || /^(?:\/|~(?:\/|$)|$)/.test(path) ? path : `${folder}/${path}` });
    for (const name of ["page", "download", "letters"]) if (asked.has(name)) query.set(name, asked.get(name)!);
    const wanted = { query: query.toString(), ...range !== null && { range }, ...known !== null && { known } };
    const first = await this.#ask({ ...wanted, skip: 0 }), { status, headers: said, bytes } = first;
    if (status >= 400 && status !== 416) throw refused(status, bytes);
    const type = said.get("content-type") ?? "", headers = new Headers({ ...ONLY_READ, allow: "GET" });
    for (const name of SAID) if (said.has(name)) headers.set(name, said.get(name)!);
    // without its tag: a page that has one asks for the folder every few seconds, and each time a program would start there
    if (type.startsWith("application/json")) headers.set("content-type", "application/json");
    else {
      if (said.has("etag")) headers.set("etag", said.get("etag")!);
      if (status < 300) headers.set("content-type", TYPES.test(type) ? type : "application/octet-stream");
      if (type === "application/pdf") headers.delete("content-security-policy");
    }
    if (status === 304 || status === 416) return new Response(null, { status, headers });
    if (!first.more) return new Response(bytes, { status, headers });
    // a page is made anew each time, and has no parts
    const [, from = "0", to = ""] = /^bytes (\d+)-(\d+)\//.exec(said.get("content-range") ?? "") ?? [], isPage = asked.has("page");
    return new Response(stream(first, (at) => this.#ask(isPage ? { query: wanted.query, skip: at } : { query: wanted.query, range: `bytes=${Number(from) + at}-${to}`, skip: 0 }), until), { status, headers });
  }

  async #ask(asked: Asked): Promise<Part> {
    const { code, out, cut } = await this.exec(["/bin/sh", "-c", OVIS, "ovis", JSON.stringify(asked)]).catch((error: unknown) => {
      if (error instanceof Refusal && /^(?:unavailable|closed|machine_unknown|timeout|unsure|not_running)$/.test(error.kind ?? "")) throw new Refused(503, "machine_unavailable", "herdr-core does not reach that machine now");
      // Windows has no such shell
      if (error instanceof Refusal && error.kind === "spawn_failed") throw new Refused(404, "elsewhere", "The files of that machine cannot be read from here");
      throw failed();
    });
    // its launcher ends with 1 where the Ovis itself is gone, and Ovis with 2 for a word that it does not know
    if (code === 127 || code === 1) throw missing();
    if (code === 2) throw old();
    const end = out.indexOf("\n");
    if (code !== 0 || cut || end < 0) throw failed();
    let told: Told;
    try { told = JSON.parse(out.toString("utf8", 0, end)) as Told; } catch { throw failed(); }
    if ("off" in told) throw new Refused(424, "ovis_off", "Ovis does not run on that machine");
    return { status: told.status, headers: new Headers(told.headers), more: told.more, bytes: Buffer.from(out.subarray(end + 1)) };
  }
}

/** Why the Ovis there gave nothing, in its own word. */
function refused(status: number, bytes: Buffer): Refused {
  let error: Partial<Failure["error"]> = {};
  try { error = (JSON.parse(bytes.toString()) as Partial<Failure>).error ?? {}; } catch { /* it is no word of the new screens' server */ }
  const { code = "failed", message = "" } = error;
  if (message.startsWith("unknown endpoint")) return old();
  // whoever asks here is signed in here, and is not to be asked to do that again
  if (status === 401) return new Refused(403, "not_allowed", "The Ovis on that machine does not allow it");
  return status >= 500 ? failed() : new Refused(status, code, message);
}

/** `first`, and what `next` gives from so many bytes on, for as long as it is of the same file. */
function stream(first: Part, next: (at: number) => Promise<Part>, until: Until | undefined): ReadableStream<Uint8Array> {
  let at = 0, part: Part | null = first, over = false, released = (): void => {};
  const end = (): void => { over = true; released(); };
  return new ReadableStream<Uint8Array>({
    start(reader) {
      released = until?.(() => { if (!over) reader.error(new Error("The right to this file ended")); end(); }) ?? released;
      if (over) released();
    },
    async pull(reader) {
      try {
        const now: Part = part ?? await next(at);
        part = null;
        if (over) return;
        if (now.status >= 300 || now.bytes.length === 0 || now.headers.get("etag") !== first.headers.get("etag")) throw new Error("The file was changed just now");
        at += now.bytes.length;
        reader.enqueue(now.bytes);
        if (now.more) return;
        end();
        reader.close();
      } catch (error) {
        if (over) return;
        end();
        reader.error(error);
      }
    },
    cancel: end,
  }, { highWaterMark: 0 });
}
