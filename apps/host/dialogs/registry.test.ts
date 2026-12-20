import { expect, test } from "bun:test";
import { readers } from "./index.ts";
import { readersFor, type DialogReader, type ReaderContext } from "./registry.ts";
import { onePerPass } from "./shared.ts";

const fallback = ["fallback-menu", "fallback-gjc-menu", "fallback-keys"];
const omoPrompts = ["omo-question", "omo-typing", "omo-review", "omo-pending"];
const order: Record<string, readonly string[]> = {
  "": ["omo-model", ...omoPrompts],
  agy: ["agy-question", "agy-approval", "agy-trust"],
  claude: ["claude-goal", "claude-question", "claude-submit", "claude-approval", "claude-plan", "claude-confirm", "claude-model", "claude-effort", "claude-held", "claude-scrolled", "omo-model", ...omoPrompts],
  cmd: ["cmd-question"],
  "dsh-tui": ["dsh-question"],
  devin: ["devin-trust"],
  codex: ["codex-menu", "codex-question", "codex-async-question", "codex-approval", "codex-model"],
  copilot: ["copilot-question"],
  kiro: ["kiro-approval"],
  letta: ["letta-model", "letta-effort"],
  hermes: ["hermes-question", "hermes-input", "hermes-approval", "hermes-status", "hermes-version", "hermes-profile", "hermes-reload-skills", "hermes-help"],
  omo: ["omo-model", "pi-question", "pi-confirm", "pi-input", ...omoPrompts],
  omp: ["omp-question", "omp-submit", "omp-form", "omp-approval", "omp-model", "omp-handoff"],
  opencode: ["opencode-question", "opencode-permission", "opencode-v1-question"],
  pi: ["pi-thinking", "pi-model", "omo-model", "pi-questionnaire-question", "pi-questionnaire-submit", "pi-ask-question", "pi-ask-submit", "pi-ask-user", "pi-question", "pi-confirm", "pi-input", ...omoPrompts],
};

test("registers every reader once, in each agent's order with the fallbacks last", () => {
  const agents = new Set(readers.flatMap((reader) => reader.agents));
  agents.delete("*");
  expect([...agents].sort()).toEqual(Object.keys(order).sort());
  const expected = new Set([...Object.values(order).flat(), ...fallback]);
  expect(readers.map((reader) => reader.id).sort()).toEqual([...expected].sort());
  for (const [agent, ids] of Object.entries(order)) {
    expect(readersFor(agent).map((reader) => reader.id), agent).toEqual([...ids, ...fallback]);
  }
  for (const agent of ["gjc", "grok", "unknown"]) {
    expect(readersFor(agent).map((reader) => reader.id), agent).toEqual(fallback);
  }
});

test("only the designated dialogs reread the screen or navigate a list", () => {
  const matching = (accept: (reader: DialogReader) => boolean) => readers.filter(accept).map((reader) => reader.id).sort();
  expect([...new Set(readers.map((r) => r.reread))].sort()).toEqual(["before-commit", "each-move", "none"]);
  expect([...new Set(readers.map((r) => r.list))].sort()).toEqual(["letter-window", "none", "slider"]);
  expect(matching((r) => r.reread !== "none")).toEqual([
    "agy-trust", "claude-confirm", "claude-effort", "claude-goal", "claude-model",
    "cmd-question", "codex-model", "copilot-question", "devin-trust", "dsh-question",
    "fallback-gjc-menu", "letta-effort", "letta-model", "omo-model", "omo-question",
    "omp-handoff", "omp-model", "opencode-permission", "opencode-question", "pi-ask-question",
    "pi-ask-submit", "pi-ask-user", "pi-model", "pi-questionnaire-question", "pi-questionnaire-submit",
    "pi-thinking",
  ]);
  expect(matching((r) => r.list !== "none")).toEqual([
    "claude-effort", "claude-model", "codex-model", "letta-model",
  ]);
  expect(matching((r) => r.reread === "each-move")).toEqual(["copilot-question", "omp-model", "pi-questionnaire-question", "pi-questionnaire-submit"]);
  expect(matching((r) => r.list === "slider")).toEqual(["claude-effort"]);
});

test("a parser several readers share runs once per screen and read pass", () => {
  let runs = 0;
  const read = onePerPass((screen) => { runs += 1; return screen.length; });
  const pass = (): ReaderContext => ({ agent: "claude", omoAsk: null, omoTrusted: true, omoOpen: [], sent: null, working: false });
  const first = pass();
  expect([read("menu", first), read("menu", first), read("menu", first)]).toEqual([4, 4, 4]);
  expect(runs).toBe(1);
  read("other", first);
  expect(runs).toBe(2);
  read("other", pass());
  expect(runs, "a new read pass parses again").toBe(3);
});
