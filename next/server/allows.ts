import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { normalize } from "node:path";
import type { Allows } from "../protocol/v1.ts";

/** Where keys and passwords lie: the person's folders for them, and files that are called so wherever they are. */
export const SECRETS = [
  ...[".ssh", ".aws", ".gnupg", ".claude*", ".codex*", ".gemini", ".grok", ".azure", ".kube", ".docker", ".password-store", ".config/gh", ".config/gcloud", ".local/share/keyrings", ".local/share/opencode", ".local/share/fish", "Library/Keychains"].map((folder) => `~/${folder}/**`),
  "~/.claude.json*", ...[".env", ".env.*", "*.key", "*.pem", "id_rsa", "id_ecdsa", "id_ed25519", ".netrc", ".npmrc", ".pypirc", ".git-credentials", ".credentials.json", ".*_history", ".git/config", "devices.json"].map((name) => `//**/${name}`),
  // these lead to all the others, and to what a program was started with
  "//proc/**", "//sys/**",
];
const escaped = (text: string): string => text.replace(/[.+^${}()|[\]\\]/g, "\\$&");
/** Each of them as it stands in a path or anywhere in a command; what a pattern leaves open at its beginning or end is left out, and `/proc` counts wherever it stands. */
const SECRET = new RegExp(SECRETS.filter((path) => !path.includes("_history")).map((path) => {
  if (/^\/\/\w/.test(path)) return `/${escaped(path.slice(2, -3))}(?![\\w-])`;
  const name = path.replace(/^~\/|^\/\/\*\*\//, "").replace(/\/\*\*$/, "");
  return `${name.startsWith("*") ? "" : "(?<![\\w.-])"}${escaped(name.replace(/^\*|\*$/g, ""))}${name.endsWith("*") ? "" : "(?![\\w-])"}`;
}).join("|"), "i");
/** `.*_history`, in one go over the text however long that is. */
const isHistory = (part: string): boolean => { const at = part.search(/(?<![\w.-])\./); return at >= 0 && /_history(?![\w-])/i.test(part.slice(at)); };
/** The text as it is written, and with the ways in it made plain: of each word, and of all of it, as a name may have a blank in it. */
const readings = (text: string): string[] => [text, text.split(/[\s'"=:;|&<>()]+/).map((word) => word && normalize(word)).join(" "), normalize(text)];
/** Whether it names one of them. */
const isSecret = (text: string): boolean => SECRET.test(text) || (/_history/i.test(text) && text.split("/").some(isHistory));

/** Where the person's folders for keys lead to, as some may be links or have one on the way. */
function elsewhere(): string[] {
  const home = homedir(), named = SECRETS.flatMap((path) => /^~\/([^*]+)\/\*\*$/.exec(path)?.[1] ?? []), like = readdirSync(home).filter(isSecret);
  return [...named, ...like].flatMap((name) => placeOf(`${home}/${name}`) ?? []);
}
/** Whether a link in this folder leads nowhere: of all others a list says what they lead to where it is told to, but of such a one its words. */
function hasLoose(folder: string): boolean {
  try { return readdirSync(folder, { withFileTypes: true }).some((entry) => entry.isSymbolicLink() && placeOf(`${folder}/${entry.name}`) === null); } catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOTDIR"; }
}

/** What stands between two commands, errors that are let go or join the rest, or a word, some of it in quotes. All else, as what a shell works out first or writes to, is none of them. */
const PART = /[ \t]*(?:(&&|\|\|?|;)|(2>(?:\/dev\/null|&1))(?=[ \t|;&]|$)|((?:'[^'\n\r]*'|"[^"$`\\!\n\r]*"|[\p{L}\p{N}_./~:=,@%+-]+)+))[ \t]*/uy;
const all = (one: RegExp) => (args: readonly string[]): boolean => args.every((arg) => one.test(arg));
const none = (args: readonly string[]): boolean => args.length === 0;
/** What only tells names, sizes and states of what is right there, by the options that do no more, be it on Linux or on a Mac. */
const LOOKS: Readonly<Record<string, (args: readonly string[]) => boolean>> = {
  ls: all(/^-[1aAhlrtSFdinp]+$/), stat: none,
  // without that it names all the folders below
  du: (args) => all(/^-[hkcs]+$/)(args) && args.some((arg) => arg.includes("s")),
  pwd: none, whoami: none, uptime: none, nproc: none, uname: all(/^-[amnprsv]+$/), free: all(/^-[hbkmg]$/), date: (args) => args.length === 0 || (args.length === 1 && args[0]!.startsWith("+")), echo: () => true,
};
/** Those that look at places, which stand behind the options: without one that would be the folder they are run in, which nobody knows here. */
const PLACES = ["ls", "stat", "du"];
/** The one place that a path leads to now, whatever links are on the way. Null where that is not sure. */
function placeOf(path: string): string | null {
  try { return path.startsWith("/") ? realpathSync.native(path) : null; } catch { return null; }
}
const lines = (args: readonly string[]): boolean => /^-(?:n ?)?\d+$/.test(args.join(" ")) && (args.length === 1 || args[0] === "-n");
/** What takes a part of what the command before it says, and opens no file. */
const TAKES: Readonly<Record<string, (args: readonly string[]) => boolean>> = { head: lines, tail: lines, wc: (args) => args.length === 1 && /^-[lwcm]$/.test(args[0]!) };
/** Where the system has its own programs, and nobody else may put one. */
const PROGRAMS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

/**
 * A command that only looks, written anew: each program from its place in the system and each word in quotes, and all of it one
 * word for a shell of the system. So the shell of the person, which has their aliases, finds nothing in it to work out, and what
 * runs is what was judged here. Each place in it is the one that its links lead to. Null for any other, and where one `isClosed`.
 */
export function plainly(command: string, isClosed: (place: string) => boolean = () => false): string | null {
  const text = command.trim(), said: string[] = [];
  let words: string[] = [], errors = "", between = "";
  const ends = (): boolean => {
    const [name = "", ...all] = words, table = between === "|" && Object.hasOwn(TAKES, name) ? TAKES : LOOKS, folder = PROGRAMS.find((folder) => existsSync(`${folder}/${name}`));
    const first = PLACES.includes(name) ? all.findIndex((word) => !word.startsWith("-")) : -1, args = first < 0 ? all : all.slice(0, first), places = first < 0 ? [] : all.slice(first).map(placeOf);
    const isLong = name === "ls" && args.some((arg) => /[ln]/.test(arg));
    if (!Object.hasOwn(table, name) || !table[name]!(args) || !folder || (places.length === 0 && PLACES.includes(name))) return false;
    if (!places.every((place) => place !== null && !isClosed(place) && !(isLong && hasLoose(place)))) return false;
    if (isLong) args.unshift("-L");
    // it looks into all the folders below, and says which of them it may not
    if (name === "du") errors = "2>/dev/null";
    said.push([quoted(`${folder}/${name}`), ...[...args, ...places as string[]].map(quoted), ...errors ? [errors] : []].join(" "));
    return true;
  };
  PART.lastIndex = 0;
  for (let at = 0; at < text.length; at = PART.lastIndex) {
    const [, next, lost, word] = PART.exec(text) ?? [];
    if (next) {
      if (!ends()) return null;
      said.push(between = next);
      [words, errors] = [[], ""];
    } else if (lost && !errors) errors = lost;
    else if (word && !errors) {
      const home = /^~(?=\/|$)/.test(word);
      if (word.startsWith("~") && !home) return null;
      words.push((home ? homedir() + word.slice(1) : word).replace(/'([^']*)'|"([^"]*)"/g, "$1$2"));
    } else return null;
  }
  return ends() ? `'/bin/sh' '-c' ${quoted(said.join(" "))}` : null;
}

/** All that a call may say to go alone where only small things do: with anything else it is another call than the one judged here. */
const SAYS: Readonly<Record<string, readonly string[]>> = {
  Bash: ["command", "description", "timeout"],
  Edit: ["file_path", "old_string", "new_string", "replace_all"], Write: ["file_path", "content"],
};

/** Whether a text names a place of keys, or one of these. */
export const shut = (closed: readonly string[]) => (text: string): boolean => readings(text).some((one) => isSecret(one) || closed.some((folder) => one.toLowerCase().split(folder.toLowerCase()).slice(1).some((rest) => !/^[\w.-]/.test(rest))));

/** The place that a path leads to now, where it may be read without a question, as Claude is told of its own tools (./speaks-claude.ts): no place of keys and none that `isClosed`, by its name nor by where it leads. */
export function opens(path: string, closed: readonly string[]): string | null {
  const isClosed = shut(closed), place = placeOf(path.replace(/^~(?=\/|$)/, homedir()));
  if (place === null || isClosed(path) || isClosed(place)) return null;
  try { return elsewhere().some((link) => place === link || place.startsWith(`${link}/`)) ? null : place; } catch { return null; }
}

/**
 * With what Collie does this without a question, as the person has chosen; null where they are asked. That is so wherever it names
 * a place in which keys lie, and what it wants to know from them is always theirs to say. `memory`: its own notes, null while
 * they are no ordinary file.
 */
export function goesAlone(allows: Allows, { tool, input }: { tool: string; input: Record<string, unknown> }, memory: string | null, closed: readonly string[]): Record<string, unknown> | null {
  if (allows === "ask" || tool === "AskUserQuestion") return null;
  const isClosed = shut(closed);
  const told = (key: string): string => typeof input[key] === "string" ? input[key] : "", command = told("command"), path = told("file_path");
  const names = [command, path, told("notebook_path"), told("url"), told("query"), told("folder"), told("work")].map((text) => text.replace(/~(?=\/)|\$HOME\b|\$\{HOME\}/g, homedir()));
  if (names.some(isClosed)) return null;
  if (allows === "all") return input;
  if (!Object.hasOwn(SAYS, tool) || !Object.keys(input).every((key) => SAYS[tool]!.includes(key))) return null;
  if (tool === "Bash") {
    let links: string[];
    try { links = elsewhere(); } catch { return null; }
    const plain = plainly(command, (place) => isClosed(place) || links.some((link) => place === link || place.startsWith(`${link}/`)));
    return plain === null ? null : { ...input, command: plain };
  }
  return memory !== null && path === memory ? input : null;
}
