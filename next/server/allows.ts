import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { normalize } from "node:path";
import type { Allows } from "../protocol/v1.ts";

/** Where keys and passwords lie: the person's folders for them, and files that are called so wherever they are. */
export const SECRETS = [
  ...[".ssh", ".aws", ".gnupg", ".claude*", ".codex*", ".gemini", ".grok", ".azure", ".kube", ".docker", ".password-store", ".config/gh", ".config/gcloud", ".local/share/keyrings", ".local/share/opencode", ".local/share/fish", "Library/Keychains"].map((folder) => `~/${folder}/**`),
  "~/.claude.json*", ...[".env", ".env.*", "*.key", "*.pem", "id_rsa", "id_ecdsa", "id_ed25519", ".netrc", ".npmrc", ".pypirc", ".git-credentials", ".credentials.json", ".*_history", ".git/config", ".envrc", ".mcp.json", "devices.json", "service-account*.json", "*.tfstate*", "id_dsa", "*.p12", "*.pfx", "*.kdbx", "*.jks", "*.keystore"].map((name) => `//**/${name}`),
  // of the system: who may sign in, and with what
  ...["shadow", "gshadow", "gpasswd", "master.passwd", "sudoers", "security", "ssh", "ssl/private", "NetworkManager", "wpa_supplicant", "krb5.keytab"].map((name) => `//etc/${name}/**`),
  // these lead to all the others, and to what a program was started with
  "//proc/**", "//sys/**",
];
const escaped = (text: string): string => text.replace(/[.+^${}()|[\]\\]/g, "\\$&");
/** Each of them as it stands in a path or anywhere in a command; what a pattern leaves open at its beginning or end is left out, and `/proc` counts wherever it stands. */
/** Those with something open in the middle of a name are held against each whole name. */
const isHalf = (path: string): boolean => /^\/\/\*\*\/[^*]+\*[^*]+$/.test(path), NAMES = new RegExp(`^(?:${SECRETS.filter(isHalf).map((path) => escaped(path.slice(5)).replace("*", ".*")).join("|")})$`, "i");
const SECRET = new RegExp(SECRETS.filter((path) => !path.includes("_history") && !isHalf(path)).map((path) => {
  if (/^\/\/\w/.test(path)) return `/${escaped(path.slice(2, -3))}(?![\\w-])`;
  const name = path.replace(/^~\/|^\/\/\*\*\//, "").replace(/\/\*\*$/, "");
  return `${name.startsWith("*") ? "" : "(?<![\\w.-])"}${escaped(name.replace(/^\*|\*$/g, ""))}${name.endsWith("*") ? "" : "(?![\\w-])"}`;
}).join("|"), "i");
/** `.*_history`, in one go over the text however long that is. */
const isHistory = (part: string): boolean => { const at = part.search(/(?<![\w.-])\./); return at >= 0 && /_history(?![\w-])/i.test(part.slice(at)); };
/** The text as it is written, with the ways in it made plain, of each word and of all of it, as a name may have a blank in it; and each word as a shell hands it on, without its quotes. */
const readings = (text: string): string[] => [text, text.split(/[\s'"=:;|&<>()]+/).map((word) => word && normalize(word)).join(" "), normalize(text), wordsOf(text).join("\n")];
/**
 * What a file of keys is called by, for Ovis and for Claude alike: a word, and the letters behind it that make work of it, as in `secretary`,
 * `tokenizer`, `author`, `authentic` and `credit`. Claude takes capitals and small letters for one, so neither goes by those.
 */
const KINDS = ["api", "private", "access", "signing", "encryption"], KEY_WORDS: readonly (readonly [string, string])[] = [
  ...["password", "passwd", "passphrase", "credential", "vault", "tokeninfo", "secretaccess", ...KINDS.map((kind) => `${kind}key`)].map((word) => [word, ""] as const),
  ["secret", "a"], ["token", "i"], ["auth", "eo"], ["cred", "iu"],
];
const WORD = new RegExp(`${KEY_WORDS.map(([word, work]) => `${word}${work && `(?![${work}])`}`).join("|")}|(?:${KINDS.join("|")})[._ -]keys?(?![a-z])`);
/** Endings of code, of what is written for people, and of an address: with a name of such words that is work on a sign-in, and no key. */
const WORK = /^(?:[cm]?[jt]sx?|vue|svelte|py|pyi|ipynb|rb|go|rs|java|kt|kts|swift|c|cc|cpp|h|hpp|m|mm|cs|fs|php|ex|exs|erl|clj|scala|lua|dart|zig|sh|bash|zsh|fish|ps1|sql|proto|graphql|gql|prisma|snap|map|html?|css|scss|less|mdx?|rst|adoc|pdf|svg|png|jpe?g|gif|webp|ico|com|net|org|dev|io|app|ai|example)$/;
/** Endings that such a file has: in words of any kind only these make a name of it, as code is full of the like of `process.env.API_TOKEN`. */
const KEPT = ["json", "yml", "yaml", "toml", "ini", "txt", "env", "conf", "cfg", "properties", "xml", "csv", "jsonc", "plist", "db", "sqlite", "sqlite3", "dat", "bin", "bak", "old"];
/** Whether the last name of a place is that of a file of keys. `isFile`: whoever asks knows that it is one. */
export function isKeyName(place: string, isFile = false): boolean {
  const last = place.split("/").findLast(Boolean) ?? "", name = last.length > 255 ? "" : last.replace(/\.+$/, ""), end = /[^.].*\.([^.]*)$/.exec(name)?.[1]?.toLowerCase();
  if (end === undefined ? !isFile && !name.startsWith(".") : isFile ? WORK.test(end) : !KEPT.includes(end)) return false;
  return WORD.test(name.toLowerCase());
}
/** Any sign of a name but these letters. Each is told, as Claude takes a `!` in brackets for a sign like any other (tried with 2.1.358). */
const but = (letters: string): string => `[${Array.from("abcdefghijklmnopqrstuvwxyz").filter((one) => !letters.includes(one)).join("")}0-9._ -]`;
/** The same for Claude's own tools, which go by patterns. They know no name without a dot, which may be a folder of work, and none with an ending that is not in `KEPT`. */
export const KEY_NAMES = [
  ...KEY_WORDS.flatMap(([word, work]) => [`*${word}`, `*${word}${work && but(work)}*`]), ...KINDS.flatMap((kind) => ["key", "keys"].flatMap((key) => [`*${kind}[._ -]${key}`, `*${kind}[._ -]${key}[0-9._ -]*`])),
].flatMap((name) => [...KEPT.map((end) => `${name}.${end}`), ...name.endsWith("*") ? [] : [`.*${name.slice(1)}`, `.*${name.slice(1)}[0-9s_ -]*`]]).map((name) => `//**/${name}`);
/** The words of a text as a shell takes them, without their quotes: a name may have a blank in it. */
const wordsOf = (text: string): string[] => (text.match(/(?:[^\s'"\\]|\\[^]|'[^']*'|"(?:[^"\\]|\\[^])*")+/g) ?? []).map((word) => word.replace(/'([^']*)'|"((?:[^"\\]|\\[^])*)"|\\([^])/g, (_, plain?: string, quoted?: string, one = "") => plain ?? quoted?.replace(/\\([^])/g, "$1") ?? one));
/** Whether it names one of them. */
const isSecret = (text: string): boolean => SECRET.test(text) || (/^[~/]/.test(text) && isKeyName(text)) || wordsOf(text).some((one) => isKeyName(one)) || text.split(/[\s'"=:;|&<>(),]+/).some((one) => isKeyName(one)) || text.split(/[/'"\n]/).some((one) => NAMES.test(one)) || text.split(/[\s/'"=:;|&<>(),]+/).some((one) => NAMES.test(one)) || (/_history/i.test(text) && text.split("/").some(isHistory));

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
  try {
    // by the name it is asked for, and by that of what a link leads to
    if ([path, place].some((one) => isKeyName(one, true)) && !statSync(place).isDirectory()) return null;
    return elsewhere().some((link) => place === link || place.startsWith(`${link}/`)) ? null : place;
  } catch { return null; }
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
  // a file by the name it is asked for, and by that of what a link leads to
  const files = [path, told("notebook_path")].filter(Boolean).flatMap((one) => [one, placeOf(one) ?? one]);
  if ([...names, ...files].some(isClosed) || files.some((one) => isKeyName(one, true))) return null;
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
