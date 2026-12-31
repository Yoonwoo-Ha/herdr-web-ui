import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import type { Agent } from "../agents/agent.ts";
import type { Look } from "./questions.ts";
import type { Input, Runtime } from "./runtime.ts";

/** A word that may be the name of a skill, with the blanks before and behind it: a list of an agent's own opens only where one begins, and closes at a blank. That of a folder has no slash. */
const NAMED = /(?<!\s)(\s+|^)@([^\s\\/]+)(?=(\s+|$))/g;
/** With so many empty rows beside it such a name would be all that is in sight of a line, and nothing would tell what stands over them. */
const APART = /(?:\n[^\S\n]*){5}|[^\S\n]{60}/;
/** A block of code in a message, down to its other fence, or to the end without one. */
const BLOCK = /^[ \t>*+\-\d.)]*(`{3,}(?!.*`)|~{3,})[^]*?(?:^[ \t>]*\1[`~]*[ \t]*$|(?![^]))/gm;
/** How the path of a picture or the like ends: a paste of nothing but such paths a program takes for those files themselves. */
const ENDS = "\\.(?:avif|gif|jpe?g|m4v|mov|mp4|pdf|png|svg|webp)[\"']*", FILE = new RegExp(`${ENDS}(?=\\s|$)`, "i");
/** With so few letters no program folds a row. */
const SHORT = 75;
/** As much of a longer path as ends between two plain letters: no sign is cut there, and neither what is left begins with a name that may be a file by itself, nor is this one. */
const WITHIN = new RegExp(`^[^]*[!-.0-[\\]-~](?<!${ENDS})(?=[!-~])`, "i");
/** So many keys at most lead to a row in such a list. */
const ROWS = 10;

const hidden = (code: string): string => "-".repeat(code.length);
/** These words with signs in the place of their code, where a name is one of its own words: of its blocks, and of what stands between two runs of as many backticks in one paragraph. */
function withoutCode(words: string): string {
  const all = words.replace(BLOCK, hidden), runs = Array.from(all.matchAll(/`+|\n\s*\n/g)), next: number[] = [], last = new Map<number, number>();
  for (let at = runs.length - 1; at >= 0; at--) {
    const [run] = runs[at]!;
    if (run.startsWith("\n")) { last.clear(); continue; }
    next[at] = last.get(run.length) ?? at;
    last.set(run.length, at);
  }
  let text = "", from = 0;
  for (let at = 0; at < runs.length; at++) {
    const { index } = runs[at]!, end = runs[next[at] ?? at]!;
    if (end === runs[at]) continue;
    text += all.slice(from, index);
    from = end.index + end[0].length;
    text += hidden(all.slice(index, from));
    at = next[at]!;
  }
  return text + all.slice(from);
}
/** The names in these words that may be those of skills, and where they stand. */
const named = (words: string): { name: string; at: number }[] => Array.from(withoutCode(words.trimEnd()).matchAll(NAMED)).flatMap(({ 1: before = "", 2: name = "", 3: behind = "", index }) =>
  (index > 0 && APART.test(before)) || APART.test(behind) ? [] : [{ name, at: index + before.length }]);
/** Whether these words may name a skill that this agent takes only from a list of its own: which ones it has is certain once it runs. */
export const mayName = (words: string, agent: Agent | undefined): boolean => agent?.picks !== undefined && named(words).length > 0;
/** A Mac may keep the name of a folder in other letters than somebody writes it in, though both read the same. */
const isSame = (one: string, other: string): boolean => one.normalize("NFC") === other.normalize("NFC");
/** One as its agent has it, and all others that this one has. */
interface Skill { name: string; others: readonly string[] }
/** The skills that these words name, of an agent in this pane that takes one only from a list of its own. For words without such a name nothing is read, and on another PC nobody can. */
export async function skillsIn(words: string, agent: Agent | null | undefined, runtime: Pick<Runtime, "elsewhere" | "running">, pane: string): Promise<Skill[]> {
  const names = agent?.picks && !runtime.elsewhere ? named(words) : [];
  if (names.length === 0) return [];
  const { folder, processes } = await runtime.running(pane), commands = await agent!.commands?.(isAbsolute(folder) ? folder : homedir(), processes) ?? [];
  const all = commands.flatMap(({ name, sign }) => sign === "@" ? [name] : []);
  return all.filter((name) => names.some((one) => isSame(one.name, name))).map((name) => ({ name, others: all.filter((other) => other !== name) }));
}

/** What goes into a line at once; `skill`: a name that the agent then has to take from its list. */
export interface Part { text: string; skill?: Skill }
/**
 * Words in the parts in which they go in: each skill by itself, where it is named first, and as its agent has it. So do the blanks beside
 * one, as a program takes them off a paste that it folds; but for the first one before a name, which it then puts behind that itself.
 */
export function partsOf(words: string, skills: readonly Skill[]): Part[] {
  const parts: Part[] = [], left = new Set(skills);
  let from = 0;
  const put = (text: string): void => {
    const start = parts.length === 0 ? 0 : text.length - text.trimStart().length, end = Math.max(start, text.trimEnd().length), own = text[end] === " " ? end + 1 : end;
    const words = text.slice(start, own), isFiles = words.trim().split(/\s*\n\s*/).every((row) => FILE.test(row.split(/\s/).at(-1)!)), first = words.search(FILE);
    // such paths stay words as well, as they do beside others: parted before the end that tells what the first one is. A whole row may be one, as names have blanks too
    const cut = !isFiles ? 0 : first < SHORT ? first : WITHIN.exec(words.slice(0, SHORT))?.[0].length ?? 0;
    for (const part of [text.slice(0, start), words.slice(0, cut), words.slice(cut), text.slice(own)]) if (part) parts.push({ text: part });
  };
  for (const { name, at } of skills.length > 0 ? named(words) : []) {
    const skill = [...left].find((one) => isSame(one.name, name)), before = words.slice(from, at);
    if (skill === undefined) continue;
    left.delete(skill);
    // nobody can see whether nothing but blanks stands in a line
    const isFirst = parts.length === 0 && !before.trim();
    if (!isFirst) put(before);
    parts.push({ text: `${isFirst ? before : ""}@${skill.name}`, skill });
    from = at + 1 + name.length;
  }
  // without one all of it is one paste: only so an agent takes a picture that goes alone for one
  if (parts.length === 0) return [{ text: words }];
  put(words.slice(from));
  return parts;
}

interface Seen { seen: boolean; look: Look | null }
type Wanted = (now: Look | null) => boolean;
/** How somebody types there: `type` is false where nothing may go in any more, and `see` looks until it sees what is wanted. */
interface Hands { type(input: Input): Promise<boolean>; see(wanted: Wanted): Promise<Seen> }

/** Whether the list stands there, with or without the skill that is wanted. */
const isOpen = (to: ReturnType<NonNullable<Agent["picks"]>>): to is Exclude<typeof to, "taken" | null> => to !== null && to !== "taken";
/**
 * Has the agent take a skill whose name has opened its list. `isTaken`: whether it did; the name stays a word where that list does not have it, or
 * never came. It is not `seen` where something else came up, or somebody closed the list. A key goes in only for what the last look has shown, where
 * the line is `ready` still, and none after it before something has come of it.
 */
async function takes({ name, others }: Skill, ready: Wanted, hands: Hands): Promise<Seen & { isTaken: boolean }> {
  const next = (now: Look | null) => (ready(now) && now?.agent?.picks?.(now.screen, name, others)) || null;
  let last: { at: string; last?: true } | undefined, wasOpen = false;
  for (let keys = 0; ; keys++) {
    const { seen, look } = await hands.see((now) => {
      const to = next(now);
      wasOpen ||= isOpen(to);
      return to === "taken" || (isOpen(to) && to !== "open" && !last?.last && to.at !== last?.at);
    }), to = next(look);
    if (!seen || to === null || typeof to === "string" || keys === ROWS) return { seen: ready(look) && (to !== null || !wasOpen), look, isTaken: to === "taken" };
    last = to;
    if (!await hands.type({ key: to.key })) return { seen: false, look: null, isTaken: false };
  }
}

/** What stands in the line, as far as that is in sight. */
const lineOf = (now: Look | null): string => now?.agent?.typed?.(now.screen) ?? "";
/**
 * Types all parts behind the first, which went in after the look at `start`: `pastes` has the words that did, and `ready` tells whether they stand
 * there and nothing else. Nothing goes in behind what does not: then it is not `seen`. Words without a skill are one part, and nobody has looked at that yet.
 */
export async function typesRest(parts: readonly Part[], pastes: string[], start: Look, ready: Wanted, hands: Hands): Promise<Seen> {
  // `open`: the last name, where it stays a word: its list stands over the line until the blank behind it is in, and Enter would take a row of that
  let all: Seen = { seen: true, look: start }, isTaken = false, open: Skill | undefined;
  for (const [at, { text: words, skill }] of parts.entries()) {
    if (parts.length === 1 && skill === undefined) break;
    // the agent puts a blank behind what it has taken. Nobody can see one at an end, or what has no width
    const text = isTaken ? words.replace(/^ /, "") : words, hasSigns = /[^\s\p{Cf}]/u.test(text), before = lineOf(all.look), last = open;
    if (at > 0 && text) {
      if (hasSigns) pastes.push(text);
      if (!await hands.type({ text })) return { seen: false, look: null };
    }
    // the words alone do not tell that it is in: what fills the line may read the same without it
    const isIn = (now: Look | null): boolean => ready(now) && (lineOf(now) !== before || !(hasSigns || text.includes("\n")));
    isTaken = false;
    if (skill !== undefined) {
      const did = await takes(skill, isIn, hands);
      ({ isTaken } = did);
      open = isTaken ? undefined : skill;
      all = did;
    } else {
      all = await hands.see((now) => isIn(now) && (last === undefined || !isOpen(now?.agent?.picks?.(now.screen, last.name, last.others) ?? null)));
      open = undefined;
    }
    if (!all.seen) return all;
  }
  return all;
}
