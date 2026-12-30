import { expect, test } from "bun:test";
import { onlyForPage, plain } from "./plain.ts";
import type { Question } from "./v1.ts";

const asking = (labels: string[], more: Partial<Question> = {}): Question =>
  ({ kind: "question", id: "q", pane: "p", asked: 0, text: "", about: "git push", many: false, write: false, options: labels.map((label, i) => ({ id: String(i + 1), label, detail: null })), ...more });

test("only a yes for this once and a no are plain", () => {
  expect(plain(asking(["Yes", "Yes, and don't ask again for git push * commands", "No"]))).toEqual({ yes: "1", no: "3" });
  expect(plain(asking(["Yes, allow edits for this session", "Yes", "No, reject (type to add feedback)"]))).toEqual({ yes: "2", no: "3" });
  expect(plain(asking(["No", "Yes"]))).toEqual({ yes: "2", no: "1" });
  // grants more than this once, or says something else
  for (const labels of [["Yes, and always allow", "No"], ["Allow always", "Deny"], ["Yes, I trust this folder", "No, exit"], ["Trust", "Do not trust"], ["Yes (always allow)", "No"], ["Yes", "No (never ask again)"], ["Yes"], [], ["Yes, delete everything", "No"], ["Allow", "Approve", "Deny"]]) expect(plain(asking(labels))).toBeNull();
  expect(plain(asking(["Yes", "No"], { many: true }))).toBeNull();
  expect(plain(asking(["Yes", "No"], { write: true }))).toBeNull();
  expect(plain(asking(["Yes", "No"], { about: null }))).toBeNull();
  expect(plain(asking([], { options: [{ id: "1", label: "Yes", detail: "Always allow git push" }, { id: "2", label: "No", detail: null }] }))).toBeNull();
});

test("a pane waits for a page alone where it does so since that was handed over, and not where it names no time", () => {
  const handed = { at: 5 };
  expect([{ since: 5, handed }, { since: 7, handed }, { handed }, { since: 5 }, {}].map(onlyForPage)).toEqual([true, false, false, false, false]);
});

test("what the agents really asked: the yes grants once, wherever one is found", async () => {
  const found = new Map<string, string[]>();
  for await (const path of new Bun.Glob("*/recordings/*.json").scan(`${import.meta.dirname}/../agents`)) {
    const { question } = await Bun.file(`${import.meta.dirname}/../agents/${path}`).json() as { question?: Question | null };
    const answers = question && plain(question);
    if (!answers) continue;
    const label = (id: string): string => question.options.find((option) => option.id === id)!.label;
    const agent = path.split(/[\\/]/)[0]!;
    found.set(agent, [...new Set([...found.get(agent) ?? [], `${label(answers.yes)} / ${label(answers.no)}`])].sort((a, b) => a.localeCompare(b)));
  }
  expect(Object.fromEntries(found)).toEqual({
    agy: ["Yes, accept this change / No, reject this change", "Yes, allow creation / No, deny creation", "Yes, run command / No, cancel"],
    claude: ["Yes / No", "Yes / No, and tell Claude what to do differently"],
    codex: ["Yes, proceed / No, and tell Codex what to do differently"],
    grok: ["Yes, proceed / No, reject (type to add feedback)"],
    devin: ["Allow once / Deny"], gjc: ["Allow once / Deny", "Yes / No"],
    hermes: ["Allow once / Deny"], omo: ["Allow once / Deny"], omp: ["Approve / Deny", "Approve Once / Deny"], opencode: ["Allow once / Reject"], pi: ["Allow once / Deny"],
  });
});
