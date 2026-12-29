import type { Detail } from "../../../../packages/wire/v1.ts";

export interface Asked { header: string; question: string; many: boolean; options: { label: string; description: string; preview: string }[]; /** null where the answer does not say. */ answer: string[] | null }

/** What an agent asked with its tool for that, and what was answered: Claude Code writes `"question"="answer"`, Codex the answers by the id of each. */
export function askedIn(input: Detail["given"], answer: string): Asked[] | null {
  const list: unknown[] = Array.isArray(input["questions"]) ? input["questions"] : Array.isArray(input["choices"]) ? [{ question: input["question"], options: input["choices"] }] : [], text = (value: unknown): string => typeof value === "string" ? value : "";
  let byId: Record<string, { answers?: unknown } | undefined> = {};
  try { byId = Object(JSON.parse(answer)?.answers); } catch { /* words */ }
  const heads = list.map((one) => `"${text(Object(one).question)}"="`);
  const asked = list.map((one, i): Asked => {
    const { id, header, question, options, multiSelect } = Object(one), own = byId[text(id)]?.answers;
    return {
      header: text(header), question: text(question), many: multiSelect === true, answer: Array.isArray(own) ? own.map(String) : wordsAfter(answer, heads[i]!, heads.slice(i + 1)),
      options: (Array.isArray(options) ? options : []).map((option) => typeof option === "string" ? { label: option, description: "", preview: "" } : { label: text(option?.label), description: text(option?.description), preview: text(option?.preview) }),
    };
  });
  return asked.length > 0 && asked.every(({ question, options }) => question && options.every(({ label }) => label)) ? asked : null;
}

/** What stands behind `head`, up to the next question or the last quote: somebody's own words may have some in them. */
function wordsAfter(answer: string, head: string, others: readonly string[]): string[] | null {
  const at = answer.indexOf(head), from = at + head.length;
  if (at < 0) return null;
  const next = others.map((other) => answer.indexOf(`", ${other}`, from)).find((at) => at >= 0), rest = answer.slice(from, next === undefined ? undefined : next + 1);
  const noted = rest.search(NOTED), end = noted < 0 ? rest.lastIndexOf('"') : noted;
  return end < 0 ? null : [rest.slice(0, end)];
}
/** What Claude Code adds to an answer. */
export const NOTED = /" (?:user notes|selected preview):/;

/** The choices that an answer names, and what else it says. Where several could be chosen they stand in one, before somebody's own words. */
export function chosenIn({ options, many, answer }: Asked): { labels: readonly string[]; own: string } {
  const labels: string[] = [], own: string[] = [], all = options.map(({ label }) => label).sort((a, b) => b.length - a.length);
  for (let said of answer ?? []) {
    for (let label; (label = all.find((label) => said === label || (many && said.startsWith(`${label}, `)))) !== undefined; said = said.slice(label.length + 2)) labels.push(label);
    if (said) own.push(said.replace(/^user_note: /, ""));
  }
  return { labels, own: own.join(", ") };
}
