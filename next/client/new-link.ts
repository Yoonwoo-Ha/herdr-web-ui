import { MOST } from "./chat/comments.ts";
import { HOME, screenAt } from "./way.ts";

/** What a link says of new work. `left`: it said something else that no person would type there, which was left out. */
export interface Linked { folder?: string; name?: string; /** Its id; "" for a plain terminal. */ agent?: string; first?: string; left: boolean }

/** Signs that nobody sees, or that turn round what is read: a person has to see all that a link has brought. Not those that join the parts of a letter or a picture. */
const HIDDEN = /[\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e0fff}]/gu, NAME = 80, FOLDER = 1024;
/** A folder of the PC itself from its root or the person's own. To look at one of another host a PC with Windows would sign in there; those of its own Linux are under such a name too. */
const isFolder = (path: string): boolean => path.length <= FOLDER && path.search(HIDDEN) < 0 && !/\p{Cc}/u.test(path) && /^(?:[\\/]{2}wsl(?:\$|\.localhost)[\\/]|~(?:$|[\\/](?![\\/]{2}))|\/(?![\\/])|[a-z]:[\\/])/i.test(path);

/** What stands behind the `?` of this address of new work; null where nothing does. */
export function linkedIn(href: string): Linked | null {
  const { search, hash } = new URL(href), behind = HOME.includes("#") ? hash.slice(hash.indexOf("?") + 1 || hash.length) : search, query = new URLSearchParams(behind);
  const names = ["cwd", "name", "agent", "first"].filter((name) => query.has(name));
  if (names.length === 0) return null;
  const said = (name: string): string => query.get(name)?.trim() ?? "", folder = said("cwd"), agent = said("agent"), plain = (text: string): string => text.replace(HIDDEN, ""), wrote = said("first").replace(/\r\n?/g, "\n");
  const name = plain(said("name")).replace(/\p{Cc}+/gu, " ").trim(), first = plain(wrote).replace(/[^\P{Cc}\n\t]/gu, "").trim(), knows = query.has("agent") && /^(?:[a-z0-9][a-z0-9._-]{0,39})?$/.test(agent);
  return {
    ...isFolder(folder) && { folder }, ...name && { name: name.slice(0, NAME) }, ...first && first.length <= MOST && { first }, ...knows && { agent: agent === "shell" ? "" : agent },
    // of a name that stands there twice the first one counts
    left: names.some((name) => query.getAll(name).length > 1) || (folder !== "" && !isFolder(folder)) || name.length > NAME || first.length > MOST || name !== said("name") || first !== wrote || (query.has("agent") && !knows),
  };
}

/** The same as a link of the earlier screens has it. */
export const saidBy = ({ folder, name, agent, first }: Linked): Record<string, string> => ({ ...folder && { cwd: folder }, ...name && { name }, ...agent !== undefined && { agent: agent || "shell" }, ...first && { first } });

/** It stands in the form now: whoever loads the page again, or comes back to it, has what they made of it, and not the link once more. */
export function linkTaken(): void { if (linkedIn(location.href)) history.replaceState(history.state, "", screenAt(location.href)); }
