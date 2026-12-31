import type { Folder } from "../../../../packages/wire/v1.ts";
import { fetch } from "../way.ts";
import { refusalOf, urlOf } from "./files.ts";

export type Opened =
  /** `takes`: new files and folders may be made in it from this pane. `tag` is empty from an older PC, which has none for a folder. */
  | { kind: "folder"; folder: Folder; tag: string; takes: boolean }
  /** `ends`: how its lines end on the PC; here each ends in "\n", as in the field where it is edited. `of`: so many bytes are here of so many, where that is not all of it. */
  | { kind: "text"; text: string; tag: string; size: number; ends: "\n" | "\r\n"; editable: boolean; of?: readonly [here: number, all: number] }
  | { kind: "image" | "video" | "audio" | "pdf" | "other"; tag: string; /** In bytes, where the PC says it. */ size?: number }
  /** `files`: those that may be meant by a name where nothing is; `more`: there may be more of them. */
  | { kind: "none"; why: string; files?: readonly string[]; more?: boolean };

/** So much of a long text is shown, so many lines, and so much of one: the end of a higher box is out of a phone's reach, and a line is laid out as a whole. */
const MOST_SHOWN = 8 * 1024 * 1024, MOST_LINES = 400_000, MOST_LINE = 2 * 1024 * 1024;
/** Where that ends in a text that came `whole` or not: with a line, if it can. */
function endOf(text: string, whole: boolean): number {
  let end = 0;
  for (let lines = 0; lines < MOST_LINES; lines++) {
    const next = text.indexOf("\n", end), to = next < 0 ? text.length : next + 1;
    if (to - end > MOST_LINE) return end + MOST_LINE;
    if (next < 0) return whole ? to : end || to;
    end = to;
  }
  return end;
}

/** `named`: the path as a text of the pane has it, by which the PC looks for it where nothing is. `before`: what was read of it last, which is the answer while it is still that, or the PC has none, as in the moment in which a file is replaced. `anew`: it is sent all the same. `raw`: with the ends its lines have on the PC. It throws where the PC gave no answer. */
export async function read(pc: string, pane: string | null, path: string, { signal, named, before, anew = false, raw: asIs = false }: { signal?: AbortSignal; named?: string | undefined; before?: Opened | null; anew?: boolean; raw?: boolean } = {}): Promise<Opened> {
  const ask = (headers: Record<string, string>): Promise<Response> => fetch(urlOf(pc, pane, path, { letters: "any", ...named !== undefined && { named } }), { headers, ...signal && { signal } });
  const known = !anew && before && "tag" in before && before.tag ? { "if-none-match": before.tag } : {};
  let answer = await ask(known);
  // a longer one than the PC gives at once
  if (answer.status === 413) answer = await ask({ ...known, range: `bytes=0-${MOST_SHOWN - 1}` });
  // it is what stands between here and the PC that says so
  if ([502, 503, 504].includes(answer.status)) throw new Error("connection");
  // one that the browser fetches by itself, and could not, is fetched again with each answer: that is why it is another object
  if (answer.status === 304 || ((answer.status >= 500 || answer.status === 409) && before && before.kind !== "none")) return before!.kind === "folder" || before!.kind === "text" ? before! : { ...before! };
  if (!answer.ok) { const { code = "failed", files = [], more = false } = await refusalOf(answer); return { kind: "none", why: code, files, more }; }
  const [type = "", letters = "utf-8"] = (answer.headers.get("content-type") ?? "").split(/; *(?:charset=)?/), tag = answer.headers.get("etag") ?? "", puts = (answer.headers.get("allow") ?? "").includes("PUT");
  if (type === "application/json") return { kind: "folder", folder: await answer.json() as Folder, tag, takes: puts };
  if (type !== "text/plain") {
    // to WebKit it is an error that nobody waits for it any more
    answer.body?.cancel().catch(() => {});
    const [kind] = type.split("/"), size = /; size=(\d+)/.exec(answer.headers.get("content-disposition") ?? "")?.[1] ?? (answer.headers.has("content-encoding") ? null : answer.headers.get("content-length"));
    return { kind: type === "application/pdf" ? "pdf" : kind === "image" || kind === "video" || kind === "audio" ? kind : "other", tag, ...size && { size: Number(size) } };
  }
  const bytes = await answer.arrayBuffer(), came = bytes.byteLength, all = Number(/\/(\d+)$/.exec(answer.headers.get("content-range") ?? "")?.[1] ?? came);
  // the mark some programs begin a text with is part of one that may be edited: `text()` would lose it
  const raw = new TextDecoder(letters, { ignoreBOM: puts || asIs }).decode(bytes), text = asIs ? raw : raw.replace(/\r\n?/g, "\n"), ends = raw.includes("\r\n") ? "\r\n" : "\n";
  const end = endOf(text, came === all), part = came < all || end < text.length;
  // with ends of both kinds every line would change by one that is edited
  return { kind: "text", text: text.slice(0, end), tag, size: all, ends, editable: puts && !part && raw === text.replace(/\n/g, ends), ...part && { of: [came * end / text.length, all] as const } };
}
