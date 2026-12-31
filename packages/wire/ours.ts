/**
 * What Ovis itself writes on the card of a question read off a terminal, in English, by where it stands there. `Question.ours` names those that
 * a card has: its agent may use the very same words, and those stay as they are. One that begins with a blank stands behind the agent's words,
 * one that ends with a blank before them, and any other by itself.
 */
export interface Ours {
  text: " for this session" | "Model" | "Thinking level";
  about: "Now: ";
  label: "Show all choices" | "Allow once" | "Allow for this session" | "Allow for this project" | "Always allow";
  detail: "It may read them for as long as it runs" | "Shows first what that allows" | " It may allow more than you see here. Answer it in the terminal.";
}

/** The same in the words of one language. */
export type OwnWords = { [Where in keyof Ours]: Record<Ours[Where], string> };

/** What stands at `where` of a question, with that of it which is Ovis's as `own` says it, and each word of the agent as it is. */
export function inOwn(own: OwnWords, ours: readonly string[] = [], where: keyof Ours, words: string): string {
  for (const [one, said] of Object.entries(own[where])) {
    if (!ours.includes(one)) continue;
    if (words === one) return said;
    if (one.startsWith(" ") && words.endsWith(one)) return words.slice(0, -one.length) + said;
    if (one.endsWith(" ") && words.startsWith(one)) return said + words.slice(one.length);
  }
  return words;
}
