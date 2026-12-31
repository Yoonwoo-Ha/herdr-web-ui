/** What a new worktree is made of. `name` is null while it follows the first message, or the branch. */
export interface Tree { branch: string; /** Nobody wrote the branch: it follows the first message. */ proposed?: true | undefined; base: string; name: string | null; /** Who is to work there, where somebody chose that. */ agent?: string | undefined; /** Of which repository inside the folder, where somebody chose that. */ repository?: string | undefined }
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

/** What of a word may be a key: its letters of other scripts are none, and some of those are written without spaces. */
const keyIn = (word: string): string => word.replace(/(?!\p{Script=Latin})[\p{L}\p{M}]/gu, "");
/** The letters and digits of a word: Latin ones without their accents, others as they are written. Parts of Korean letters that stand alone, as in ㅋㅋ, are none. */
const lettersOf = (word: string): string[] => word.replace(/(\p{Script=Latin})\p{M}+/gu, "$1").replace(/['’]/g, "").toLowerCase().normalize("NFC").replace(/[\u1100-\u11ff]+/g, " ").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/** The message as a part of a branch, in its own language; empty where it has no word. */
function slugOf(message: string): string {
  const words = lineOf(message).replace(/\p{Default_Ignorable_Code_Point}/gu, "").split(/\s+/).map((word) => word.normalize("NFKD")).filter((word) => keyIn(word).length <= 24 && !isPrivate(word)).flatMap(lettersOf).filter((word) => !FILLERS.has(word));
  if (!words.some((word) => /[a-z]{2}|(?![a-z])\p{L}/u.test(word))) return "";
  let slug = "";
  for (const word of words.slice(0, 5)) {
    // a sentence without spaces is one word
    const short = Array.from(word).slice(0, 24).join(""), longer = slug ? `${slug}-${short}` : short;
    if (Array.from(longer).length > 40) break;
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
