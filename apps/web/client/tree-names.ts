/** What a new worktree is made of. `name` is null while it follows the first message, or the branch. */
export interface Tree { branch: string; /** Nobody wrote the branch: it follows the first message. */ proposed?: true | undefined; base: string; name: string | null; /** Who is to work there, where somebody chose that. */ agent?: string | undefined }
const pick = (words: string): string => { const all = words.split(" "); return all[Math.floor(Math.random() * all.length)]!; };
/** A name for a branch as herdr proposes one. */
export const newTree = (): Tree => ({ branch: `worktree/${pick("brave clear green lucky rapid silver")}-${pick("river cloud field forest harbor meadow stone valley")}-${Math.floor(Math.random() * 0x10000).toString(16).padStart(4, "0")}`, proposed: true, base: "", name: null });
export const treeName = ({ branch, name }: Tree): string => name ?? branch.trim().replaceAll("/", "-").slice(0, 80);

const lineOf = (message: string): string => message.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
const FILLERS = new Set("a an the please can could would you i to".split(" "));
/** A branch is pushed for others to see: no address, path, mail or long key of the message goes into it. */
const PRIVATE = /[/\\@=]|:\d|:.*:/;
/** What has a dot inside is the name of a host or its number, unless it is a version or the name of a common file. */
const DOTTED = /\.[^\s.]/, VERSION = /^\W*v?\d+(?:\.\d+){1,2}(?![.\w-]*\w)/i, FILE = /\.(?:[cm]?[jt]sx?|css|html|json|md|py|rs|go|sh|ya?ml|toml|txt)(?!\.?[\w-])/i;
const isPrivate = (word: string): boolean => PRIVATE.test(word) || (DOTTED.test(word) && !VERSION.test(word) && !FILE.test(word));

/** The message in the plain letters and digits that herdr calls a folder by; empty where it has no word in them. */
function slugOf(message: string): string {
  const words = lineOf(message).split(/\s+/).filter((word) => word.length <= 24).map((word) => word.normalize("NFKD")).filter((word) => !isPrivate(word)).flatMap((word) => word.replace(/[\u0300-\u036f'’]/g, "").toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => !FILLERS.has(word));
  if (!words.some((word) => /[a-z]{2}/.test(word))) return "";
  let slug = "";
  for (const word of words.slice(0, 5)) {
    const longer = slug ? `${slug}-${word}` : word;
    if (longer.length > 40) break;
    slug = longer;
  }
  return slug;
}
/** The message as the list shows it, in its own language. */
function labelOf(message: string): string {
  const line = lineOf(message).split(/\s+/).filter((word) => !word.includes("://")).join(" "), letters = Array.from(line);
  if (letters.length <= 40) return line;
  const cut = letters.slice(0, 39).join(""), space = cut.lastIndexOf(" ");
  return `${(space > 20 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
/** The worktree by what is to be done there. What somebody wrote in its fields stays, and the end of the proposed branch keeps two for the same work apart. */
export function treeFor(tree: Tree, message: string): Tree {
  if (!tree.proposed) return tree;
  const slug = slugOf(message);
  return { ...tree, ...slug && { branch: `worktree/${slug}-${tree.branch.slice(tree.branch.lastIndexOf("-") + 1)}` }, name: tree.name ?? (labelOf(message) || null) };
}
