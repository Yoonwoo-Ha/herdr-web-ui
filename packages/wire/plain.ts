import type { Question } from "./v1.ts";
import { OWN_CHROME } from "./v1-first.ts";

const YES = /^(?:(?:yes|allow|approve)(?: once)?|yes, (?:proceed|run (?:it|command)|accept this change|allow(?: once| creation)?))$/;
const NO = /^(?:no|deny|reject|no, (?:cancel|reject(?: this change)?|deny(?: creation)?|and tell \w+ what to do differently))$/;
/** What stands behind a no and only says how to give it. Any other addition changes what the word grants. */
const HOW = / \((?:esc|type to add feedback)\)$/;

/**
 * The answers of a question that is only a yes or a no, where there are such: `yes` grants what is asked this once and
 * nothing more, `no` grants nothing. For the places that show these two and not the whole card. Read off the words the
 * agents use and never guessed: any others, two of a kind, or a question that takes more than one word have none. Nor has
 * one that comes without the command or the file it is about: nobody can say yes to what is not told.
 */
export function plain({ about, options, many, write }: Question): { yes: string; no: string } | null {
  if (about === null || many || write) return null;
  // what stands under a "Yes" may grant more than the word does
  const said = options.filter(({ detail }) => detail === null).map(({ id, label }) => ({ id, words: label.trim().toLowerCase().replace(HOW, "") }));
  const [yes, ...others] = said.filter(({ words }) => YES.test(words)), [no, ...more] = said.filter(({ words }) => NO.test(words));
  return yes && no && others.length + more.length === 0 ? { yes: yes.id, no: no.id } : null;
}

/** What a yes or a no to an agent grants: this once, every time from now on, or nothing. Read off its own words and never guessed: any others have none. */
export type Grant = "once" | "always" | "deny";
export function grants(labels: readonly string[]): (Grant | null)[] {
  const said = labels.map((label): Grant | "yes" | null => {
    const words = label.replace(/\s*[([][^)\]]*[)\]]\s*$/u, "").trim().toLowerCase();
    if (/^(?:(?:no|deny|reject|block)\b|always (?:deny|reject|block)\b)/u.test(words)) return "deny";
    if (!/^(?:yes|allow|approve|always)\b/u.test(words)) return null;
    if (/\balways\b|\b(?:don'?t|do not|never) ask(?: me)? again\b|\ballow all\b|\b(?:for|during) (?:the rest of )?this (?:session|project)\b|\bfrom now on\b/u.test(words)) return "always";
    if (/\bonce\b|\bone time\b|\bthis time\b|\bjust this\b/u.test(words)) return "once";
    return /^(?:yes|allow|approve)(?:,? (?:proceed|allow|approve|run (?:it|command)))?$/u.test(words) ? "yes" : null;
  });
  // a bare yes means this once where another one keeps allowing, and says nothing by itself
  return said.map((grant) => grant !== "yes" ? grant : said.includes("always") ? "once" : null);
}
/** Whether a pane that is `blocked` waits only for the page that its agent handed over: its screen asks nothing. */
export const onlyForPage = ({ since, handed }: { readonly since?: number | undefined; readonly handed?: { readonly at: number } | undefined }): boolean => handed !== undefined && since === handed.at;
/** Not only what to do: whether it may. */
export const asksToAllow = ({ options }: Pick<Question, "options">): boolean => grants(options.map(({ label }) => label)).includes("deny");
/**
 * What a question asks, to the letter. The first 16 signs of its SHA-256 in base64url are its `Alert.mark`, by which an alert is known again: its id
 * is another one after a new start of Ovis. One that Ovis asks itself does not outlast that, and another one of the same page is of another conversation.
 */
export const askedIn = ({ id, tool, text, about, options }: Question): string => JSON.stringify([text, about, options.map(({ label }) => label), ...tool === OWN_CHROME ? [id] : []]);
