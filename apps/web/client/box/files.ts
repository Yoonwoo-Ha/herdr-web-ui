import type { Branches, Changes, NamedFiles, Pane } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";
import { linkTo } from "../pcs.ts";
import { PICTURE } from "../image-name.ts";
import { fetch } from "../way.ts";
import { bare, nameOf, part, placed, refusedBy, WHOLE, wholePath, whyOf } from "./first.ts";
import { isLocalPage } from "./pages.ts";
import { sessionAt } from "./session.ts";
export * from "./first.ts";

/** Git's letter for what happened to a file, where it is more than a change, and its colour. */
export const SIGNS: Partial<Record<Changes["files"][number]["what"], [letter: string, tint: string]>> = {
  new: ["U", "text-done"], added: ["A", "text-done"], renamed: ["R", "text-dim"], deleted: ["D", "text-blocked"], conflict: ["!", "text-blocked"],
};

/** `named` from this folder on, unless it begins somewhere itself. */
export const inFolder = (folder: string, named: string): string => folder && !WHOLE.test(named) ? `${folder.replace(/[\\/]$/, "")}/${named}` : named;
/** The address of the box for what a text of the pane names: a session of Ovis, a page the PC serves, or a file from `folder`. An agent leaves out folders, so behind a `;` stands how it wrote a name that begins nowhere. */
export function addressOf(pc: PcView, pane: string, named: string, folder = "", linkFor = (at: string): string => linkTo(pc, pane, at)): string {
  const path = inFolder(folder, named);
  return isLocalPage(named) ? sessionAt(named, pc.address) ?? linkTo(pc, pane, `web/${encodeURIComponent(named)}`) : linkFor(`file/${part(/^\.{1,2}$/.test(path) ? `./${path}` : path)}${WHOLE.test(named) ? "" : `;${part(placed(named).path)}`}`);
}

/** Where the picture is that a text of the pane shows, from `folder`, or below the pane's as with a file; null where its name is none of a picture. */
export const pictureOf = (pc: string, pane: string, named: string, folder = ""): string | null =>
  PICTURE.test(named) ? urlOf(pc, pane, inFolder(folder, named), { meant: "", ...!WHOLE.test(named) && { named } }) : null;

/** The file a link leads to, without the heading in it. What stays: a line, `a.ts#L12`, and names with the sign in them, `C#/a.md` and `notes#1.md`. */
export function withoutPart(link: string): string {
  const at = link.lastIndexOf("#");
  return at >= 0 && /\.[a-z\d]{1,8}$/i.test(link.slice(0, at)) && !/[\\/]|^L\d+(?:-L?\d+)?$/.test(link.slice(at + 1)) ? link.slice(0, at) : link;
}
export const folderOf = (path: string): string => bare(bare(path).slice(0, -nameOf(path).length));

/** New files that wait to be written, by where their edits are kept: each is opened to be written, once. */
export const madeNow = new Set<string>();
/** Where the device keeps what somebody wrote in this file and has not saved. */
export const editOf = (pc: PcView, pane: Pane, path: string): string => `edit:${pc.address}|${wholePath(pane, path)}`;

/** The folder of a file as its pane sees it: without what is before the pane's own. */
export const placeIn = (pane: Pane, path: string): string => { const folder = folderOf(path); return folder === pane.folder ? "" : pane.folder && folder.startsWith(`${pane.folder}/`) ? folder.slice(pane.folder.length + 1) : folder; };
/** By which two paths of one PC are the same: Git writes one of Windows with other slashes. On Linux a `\` is a letter of a name. */
export const alike = (path: string): string => (/^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path.replace(/\\/g, "/") : path).replace(/\/{2,}/g, "/");
/** So large is a file, as today's screens say it. */
export function sizeOf(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const megabytes = bytes / 2 ** 20;
  return megabytes < 1 ? `${Math.round(bytes / 1024)} KB` : `${Math.round(megabytes * (megabytes < 10 ? 10 : 1)) / (megabytes < 10 ? 10 : 1)} MB`;
}
/** What stands behind the name of a file: its size, once that is known, and its folder. */
export const about = (pane: Pane, path: string, size?: number): { place: string; whole: string } => ({ place: [size !== undefined && sizeOf(size), placeIn(pane, path)].filter(Boolean).join(" · "), whole: wholePath(pane, path) });
/** The whole of it so. */
export const shortOf = (pane: Pane, path: string): string => { const folder = placeIn(pane, path); return `${folder}${folder && !/[\\/]$/.test(folder) ? "/" : ""}${nameOf(path)}`; };

/** Without a `pane` the path has to begin somewhere. */
export const urlOf = (pc: string, pane: string | null, path: string, more: Record<string, string> = {}): string => `${pc}/v1/files?${new URLSearchParams({ path, ...pane ? { pane } : {}, ...more })}`;

/** Saves `text` over the one with `tag`, and answers the new tag, or why not. */
export async function save(pc: string, pane: string, path: string, text: string, tag: string): Promise<{ tag: string } | { why: string }> {
  const answer = await fetch(urlOf(pc, pane, path), { method: "PUT", headers: { "if-match": tag, "content-type": "text/plain" }, body: text });
  return answer.ok ? { tag: answer.headers.get("etag") ?? "" } : { why: await whyOf(answer) };
}

/** Makes an empty file, or a folder, and those on the way to it, where nothing of this name is; answers why not. */
export async function make(pc: string, pane: string | null, path: string, folder: boolean, signal?: AbortSignal): Promise<string | null> {
  const answer = await fetch(urlOf(pc, pane, path, folder ? { folder: "" } : {}), { method: "PUT", headers: { "if-none-match": "*" }, ...signal && { signal } });
  return answer.ok ? null : await whyOf(answer);
}

export const MOST_NAMED = 100;
/** The files below `folder` that somebody means by these letters, by their paths from there, or why nobody knows. `plain`: without what begins with a dot. */
export async function namedIn(pc: string, pane: string, folder: string, words: string, plain: boolean, signal: AbortSignal): Promise<readonly string[] | string> {
  const answer = await fetch(`${pc}/v1/panes/${encodeURIComponent(pane)}/files?${new URLSearchParams({ named: words, below: folder, most: String(MOST_NAMED), ...plain && { plain: "" } })}`, { signal });
  return answer.ok ? (await answer.json() as NamedFiles).files : await whyOf(answer);
}

/** The Markdown below `folder`, by the paths from there, the one that was written last first, with the time of each; `more`: there are others. An older PC gives the best hundred that have these letters in their names, and no times. */
export async function documentsIn(pc: string, pane: string, folder: string, plain: boolean, signal: AbortSignal): Promise<{ files: readonly string[]; more: boolean; changed: ReadonlyMap<string, number> } | string> {
  const answer = await fetch(`${pc}/v1/panes/${encodeURIComponent(pane)}/files?${new URLSearchParams({ named: ".md", documents: "", below: folder, most: "100", ...plain && { plain: "" } })}`, { signal });
  if (!answer.ok) return await whyOf(answer);
  const { files, more = files.length >= MOST_NAMED, changed } = await answer.json() as NamedFiles, documents = files.filter((path) => /\.(?:md|markdown|mdx)$/i.test(path));
  return { files: changed ? documents : documents.sort(), more, changed: new Map(changed?.map((at, i) => [files[i]!, at])) };
}

/** The branches the pane's one can be compared with; null from an older PC, which compares with the main one alone. */
export async function branchesOf(pc: string, pane: string, signal: AbortSignal): Promise<readonly string[] | null> {
  const answer = await fetch(`${pc}/v1/panes/${encodeURIComponent(pane)}/changes?branches`, { signal });
  return answer.ok ? (await answer.json() as Partial<Branches>).branches ?? null : null;
}

export async function patchOf(pc: string, pane: string, { from, to }: Pick<Changes, "from" | "to">, { path, was }: Changes["files"][number], signal: AbortSignal): Promise<string> {
  const answer = await fetch(`${pc}/v1/panes/${encodeURIComponent(pane)}/changes?${new URLSearchParams({ from, path, ...to !== undefined && { to }, ...was === null ? {} : { was } })}`, { signal });
  if (!answer.ok) throw new Error(await refusedBy(answer));
  return answer.text();
}
