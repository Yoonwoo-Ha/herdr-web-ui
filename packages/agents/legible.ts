import type { Question } from "../wire/v1.ts";

/** The letters of these never become others by a sign behind them; those of Persian, Hindi and Mongolian do, and a picture made of several, and a name in Chinese letters. */
const PLAIN = ["ASCII", "Default_Ignorable_Code_Point", ...["Latin", "Greek", "Cyrillic", "Hangul", "Hiragana", "Katakana", "Inherited"].map((script) => `Script=${script}`)].map((of) => `\\p{${of}}`).join("");
/** What nobody sees: a key to a terminal, what turns around the words beside it, and what is drawn as nothing. A line break and a tab are none, nor what makes another letter or picture of the one before it. */
export const UNSEEN = new RegExp([
  String.raw`\r(?!\n)|(?![\t\n\r])\p{Cc}|(?![\u200c\u200d\p{Variation_Selector}])[\p{Default_Ignorable_Code_Point}\ufff9-\ufffb\p{Zl}\p{Zp}]`,
  String.raw`(?<!(?![${PLAIN}\p{Script=Han}])[\p{L}\p{M}\p{S}]\p{Variation_Selector}?)[\u200c\u200d]`,
  String.raw`(?<!(?![${PLAIN}])[\p{L}\p{N}\p{P}\p{S}]|[#*\d](?=\p{Variation_Selector}\u20e3))\p{Variation_Selector}`,
].join("|"), "gu");

/** With the number of each in its place: a command that has such a sign may run what it seems not to say. */
export const legible = (text: string): string => text.replace(UNSEEN, (sign) => `⟨U+${sign.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`);
/** Without them, for a name, by which nothing is allowed. */
export const seenOf = (text: string): string => text.replace(UNSEEN, "");

/** All that its agent wrote of a question as whoever reads it has to see it. What somebody answered it with stays: that is compared with what the terminal has. */
export function legibly(question: Question): Question {
  const { text, about, command, topic, options, screen } = question;
  return {
    ...question, text: legible(text), about: about && legible(about), ...command !== undefined && { command: legible(command) }, ...topic !== undefined && { topic: legible(topic) },
    options: options.map((option) => ({ ...option, label: legible(option.label), detail: option.detail && legible(option.detail) })), ...screen && { screen: { ...screen, text: legible(screen.text) } },
  };
}
