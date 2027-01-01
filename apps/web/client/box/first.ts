import type { Changes, Failure, Pane } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";
import { linkTo } from "../pcs.ts";
import { fetch } from "../way.ts";

/** What a page needs of files before a box is open: how they are named, and what changed. It comes with the first picture; files.ts, which has the rest of them, with the first chat, terminal or window for new work. */
export const WHOLE = /^(?:[\\/]|~(?:[\\/]|$)|[a-z]:(?:[\\/]|$))/i;

/** A part of an address. A page cannot write half a letter into one. */
export const part = (words: string): string => encodeURIComponent(words.replace(/\p{Surrogate}/gu, "\uFFFD"));
/** The end of the address of the box that shows `path`, at a line of it. A file may be named `notes:12`, which is no line of `notes`. */
export const atFile = (path: string, line: number | null = placed(path).line && 1): string => `file/${part(line === null ? /^\.{1,2}$/.test(path) ? `./${path}` : path : `${path}#L${line}`)}`;
/** The address of the box that shows `path`; one that begins nowhere is from the folder of the pane. */
export const linkToFile = (pc: PcView, pane: string, path: string, linkFor = (at: string): string => linkTo(pc, pane, at)): string => linkFor(atFile(path));

/** `a.ts:12`, `a.ts:12:5`, `a.ts:12-20` and `a.ts#L12` are a file and the line in it. */
export function placed(at: string): { path: string; line: number | null } {
  const [, path, colon, hash] = /^(.+?)(?::(\d+)(?:[:-]\d+)?|#L(\d+)(?:-L?\d+)?)$/.exec(at) ?? [];
  return path === undefined ? { path: at, line: null } : { path, line: Number(colon ?? hash) };
}
/** Without the slashes at its end, but for one that is all there is. A pattern would take minutes over a name of a hundred thousand slashes. */
export function bare(path: string): string {
  let end = path.length;
  while (end > 1 && (path[end - 1] === "/" || path[end - 1] === "\\")) end--;
  return path.slice(0, end);
}
export const nameOf = (path: string): string => bare(path).split(/[\\/]/).at(-1) || path;
/** The same for each way to write a path from this pane. */
export const wholePath = (pane: Pane, path: string): string => WHOLE.test(path) ? path : `${pane.folder}/${path.replace(/^(?:\.\/)+/, "")}`;

/** One path of Windows is written in many ways: with either slash, and in small or large letters. */
const isWindows = (path: string): boolean => /^(?:[a-z]:|\\\\|~\\)/i.test(path);
/** Without the steps that lead nowhere or back out again, as a link in a document has them: `docs/../src`. */
const straight = (path: string): string => {
  const parts: string[] = [];
  for (const [i, part] of path.split("/").entries()) {
    if (part === ".") continue;
    // above the root there is nothing, and above the person's own folder nobody knows here what is
    if (part === ".." && parts.length > 0 && parts.at(-1) !== ".." && parts.at(-1) !== "~") { if (parts.length > 1 || parts[0] !== "") parts.pop(); } else if (part || i === 0) parts.push(part);
  }
  return parts.join("/") || "/";
};
/** A way to write a path that all of them have in common, and of one in the person's own folder from there on, as far as its place tells that. */
const common = (path: string, windows: boolean): string => straight(windows ? path.replace(/\\/g, "/").toLowerCase() : path).replace(/^(?:\/(?:home|Users)\/[^/]+|\/root|[a-z]:\/users\/[^/]+)(?=\/|$)/, "~");
/** The same for every way to write one path, as somebody may in a pane that stands in `folder`: a `~/` does not tell by itself that it is one of Windows. */
export const oneWay = (path: string, folder = ""): string => common(path, isWindows(path) || isWindows(folder));
/** Whether `path` is in this `folder`, or is that itself. */
export function isIn(folder: string, path: string): boolean {
  const windows = isWindows(folder) || isWindows(path);
  return folder !== "" && `${common(path, windows)}/`.startsWith(`${common(folder, windows).replace(/\/$/, "")}/`);
}

/** The end of a box's address, as it leads to the same file from any pane and after a `cd`. */
export function fixed(pane: Pane, at: string): string {
  const [, path, named] = /^file\/([^;]*)(.*)$/.exec(at) ?? [];
  return path !== undefined && pane.folder ? `file/${encodeURIComponent(wholePath(pane, decodeURIComponent(path)))}${named}` : at;
}

export const refusalOf = async (answer: Response): Promise<Partial<Failure["error"]>> => ((await answer.json().catch(() => null)) as Failure | null)?.error ?? {};
export const whyOf = async (answer: Response): Promise<string> => (await refusalOf(answer)).code ?? "failed";

/** Why a request to a PC had no answer: with a connection it was this one alone that got lost. */
export const lostBy = (pc: PcView, error?: unknown): "connection" | "failed" => pc.connection === "live" && (error as Error | undefined)?.message !== "connection" ? "failed" : "connection";
/** The same as it is told later: that the connection is gone may be known only after the request has failed. `why` is empty where nobody knows more. */
export const lostNow = (pc: PcView, why: string): string => (why === "" || why === "failed") && pc.connection !== "live" ? "connection" : why;

/** Why the PC refused it. Throws where that is no word of the PC, which is not there: what was read stands until it is back. A 504 with a reason is its own. */
export async function refusedBy(answer: Response): Promise<string> {
  const { code } = await refusalOf(answer);
  if (answer.status === 502 || answer.status === 503 || (answer.status === 504 && !code)) throw new Error("connection");
  return code ?? "failed";
}

/** `of`: what is compared, as the address says it; empty for the files with the last commit. */
export async function changesOf(pc: string, pane: string, of: string, signal: AbortSignal): Promise<Changes | { why: string }> {
  const answer = await fetch(`${pc}/v1/panes/${encodeURIComponent(pane)}/changes${of && `?${of}`}`, { signal });
  if (!answer.ok) return { why: await refusedBy(answer) };
  const changes = await answer.json() as Changes;
  // an older PC knows nothing of these, and answers with the files as they are
  return /^of=(?:staged|commits)/.test(of) && changes.to === undefined ? { why: "older" } : changes;
}
