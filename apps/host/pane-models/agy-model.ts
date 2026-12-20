/**
 * Antigravity's (`agy`) model and reasoning effort in a terminal. A running Agy takes no change as data, so a change
 * is its own `/model <slug>` or `/effort <level>` (typed-model.ts), and it counts once the status row under Agy's
 * input box names it (`Gemini 4 Carbon · medium`: start-screen.ts). Recorded on Agy 1.5.32 in
 * apps/host/fixtures/agy-model-1.5.32-*.txt: it answers `Model set to …` or `Effort set to …` and redraws that row, or
 * says why not (`Invalid model …`, `… has no "xhigh" effort`) and leaves the row as it was.
 *
 * What it offers is Agy's own list, `agy models` (apps/host/fixtures/agy-models-1.5.32.txt): one row per model and
 * level, `gemini-4-carbon-high<TAB>Gemini 4 Carbon (High)`. Agy's picker and its status row name the model apart from
 * the level, so the rows of one model are one choice here: its id the slug those rows share (`gemini-4-carbon`), which
 * is what `/model` is given (taken since Agy 1.3.4), its label the name the status row gives it, and the levels its
 * rows list. Agy then sets the level itself, as its own picker does when the model changes. A name is never typed: Agy
 * runs what follows a model's name as a prompt (`/model <name> <prompt>`). Agy also saves a pick as its default for
 * new sessions.
 */
import type { AgentModelChoice } from "../../../packages/protocol/agent-models.ts";
import { cliModelLists } from "../agents/agent-model-cli.ts";
import type { ModelControl } from "../agents/common/model-control.ts";
import { askCli, keptList, typedModelControl, type TypedChoice, type TypedModelSources } from "./typed-model.ts";

/** the levels Agy names, from the least reasoning to the most: a model's are listed in this order */
const LEVELS = ["none", "minimal", "extra-low", "low", "medium", "high", "xhigh", "max"];
const LEVELLED = /^(.*\S)\s+\(([A-Za-z-]+)\)$/u;

/**
 * The choices of Agy's list, each by the slug `/model` takes. A row counts as a level of a model only where its name
 * and its slug both end in that level. A name that rows with different slugs share is left out, as is a slug two names
 * share: the status row could not tell which of them runs, or `/model` which of them is meant.
 */
export function agyChoices(listed: readonly AgentModelChoice[]): Map<string, TypedChoice> {
  const nameBySlug = new Map<string, string | null>();
  const found = new Map<string, { slug: string; levels: Set<string> } | null>();
  for (const { id, label } of listed) {
    const [, head, tail] = LEVELLED.exec(label) ?? [];
    const level = tail?.toLowerCase();
    const levelled = head !== undefined && level !== undefined && LEVELS.includes(level) && id.endsWith(`-${level}`);
    const name = levelled ? head : label;
    const slug = levelled ? id.slice(0, -level.length - 1) : id;
    const previous = nameBySlug.get(slug);
    nameBySlug.set(slug, previous === undefined || previous === name ? name : null);
    const known = found.get(name);
    if (known === null || (known !== undefined && known.slug !== slug)) { found.set(name, null); continue; }
    const model = known ?? { slug, levels: new Set<string>() };
    if (levelled) model.levels.add(level);
    found.set(name, model);
  }
  const choices = new Map<string, TypedChoice>();
  for (const [label, model] of found) {
    if (model === null || nameBySlug.get(model.slug) !== label) continue;
    choices.set(model.slug, { choice: { id: model.slug, label }, levels: LEVELS.filter((level) => model.levels.has(level)) });
  }
  return choices;
}

async function askAgy(): Promise<AgentModelChoice[] | null> {
  const { args, parse } = cliModelLists.agy;
  const answer = await askCli([...args]);
  const models = answer === null ? [] : parse(answer);
  // a signed-out Agy lists nothing, and says so on its other output
  return models.length > 0 ? models : null;
}

const kept = keptList(askAgy);
/** Agy's list, asked once and kept a while (typed-model.ts keptList). */
export function agyModelList(now?: number, ask?: typeof askAgy): Promise<AgentModelChoice[] | null> {
  return kept(now, ask);
}

/** `reported`: the model and level Agy's status row names now; it rejects where the row names none. */
export interface AgyModelSources extends Pick<TypedModelSources, "reported" | "type" | "confirmMs"> {
  /** Agy's list of models (agyModelList) */
  offered(): Promise<readonly AgentModelChoice[] | null>;
}

/** The model controls of the Agy in a terminal pane, from its sources. */
export function agyModelControl(sources: AgyModelSources): ModelControl {
  const offered = async () => {
    const listed = await sources.offered();
    return listed === null ? null : agyChoices(listed);
  };
  return typedModelControl({
    ...sources, via: "agy", agent: "Antigravity", reportsAtOnce: true, offered,
    unread: "Ovis could not read Antigravity's status row: change the model in its terminal with /model",
    // the row names a model as Agy's list does: the choice of that name, or the name itself where the list has none
    reported: async (choices) => {
      const now = await sources.reported();
      const listed = [...choices?.values() ?? []].find(({ choice }) => choice.label === now.model);
      return { model: listed?.choice.id ?? now.model, effort: now.effort };
    },
  });
}
