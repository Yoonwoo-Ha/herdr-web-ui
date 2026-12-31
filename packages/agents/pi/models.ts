import type { Runs } from "../../wire/v1.ts";
import type { Screen } from "../agent.ts";
import { askProgram, jsonOf, keptList, literal, type ModelChoice } from "../models.ts";

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** `anthropic/claude-opus-5-6`: the same model may be had from several. */
export const modelOf = (provider: unknown, id: unknown): Runs["model"] =>
  typeof provider === "string" && typeof id === "string" && provider && id ? { id: `${provider}/${id}`, name: id } : undefined;

/** Fill gaps only for the same model. The last frame can still show the one that was just replaced. */
export function withFooter(recorded: Runs, provider: string | undefined, id: string, level: string | undefined): Runs {
  const model = modelOf(provider, id) ?? { id, name: id };
  if (recorded.model && (provider ? model.id !== recorded.model.id : id !== recorded.model.name)) return recorded;
  return { ...recorded, model: recorded.model ?? model, effort: recorded.effort ?? level ?? null };
}

/** In so many lines at the end stands what it says of itself, with those of its extensions. */
const FOOT = 6;
const SIZES: Readonly<Record<string, number>> = { "": 1, K: 1e3, M: 1e6, B: 1e9 };
/** How full a conversation is that has so many percent of a window of `128k`, `1.5M` or, in OmO and omp, `128K`; null where one of the two is not known. */
export function fullOf(percent: string | undefined, window = ""): Runs["context"] {
  const size = Math.round(parseFloat(window) * SIZES[window.replace(/[\d.]+/, "").toUpperCase()]!);
  return percent !== undefined && size > 0 ? { used: Math.round(Number(percent) / 100 * size), window: size } : null;
}
/**
 * Its record says the model and the effort, but only once there is an answer. Under its box stands `1.0%/200k (auto)`, with a `?`
 * for what is used until it knows that, and `(stub) stub-large • medium`, or without whom it is from; a model that does not
 * reason has no level. In a narrow pane it is cut from its end.
 */
export function runs(screen: Screen, recorded: Runs | null): Runs {
  const foot = Bun.stripANSI(screen).trimEnd().split("\n").slice(-FOOT).join("\n");
  // what cannot be read any more is not what it was
  const [, used, window] = [...foot.matchAll(/^(?:.* )?(?:([\d.]+)%|\?)\/([\d.]+[kM]?)(?: |$)/gm)].at(-1) ?? [], context = fullOf(used, window);
  const [, provider, id, level] = [...foot.matchAll(/^(?:.* )?(?:[\d.]+%|\?)\/[\d.]+[kM]? .* {2,}(?:\(([^() ]+)\) )?(\S+)(?: • (?:thinking )?(off|minimal|low|medium|high|xhigh|max))?\s*$/gm)].at(-1) ?? [];
  return { ...id && recorded ? withFooter(recorded, provider, id, level) : recorded, context };
}

/** What pi and the programs made from it are asked, and what they do for it. */
export const modelsOf = (program: string): ModelChoice => ({
  // without the person's extensions, which would run
  list: keptList(() => askProgram([program, "--mode", "rpc", "--no-session", "--no-extensions"], `${JSON.stringify({ type: "get_available_models" })}\n`, jsonOf((said) =>
    said.command !== "get_available_models" ? undefined : (said.data.models as any[]).flatMap(({ provider, id, name, reasoning, thinkingLevelMap: map, supportedThinkingLevels: levels }) => {
      const model = modelOf(provider, id);
      return model ? [{ id: model.id, name: name || id, usual: null, efforts: levels ?? (reasoning ? LEVELS.filter((level) => map?.[level] !== null && (map?.[level] !== undefined || !/^(?:xhigh|max)$/.test(level))) : []) }] : [];
    })))),
  change: (to) => "effort" in to ? { words: `/thinking ${to.effort}`, done: new RegExp(` Thinking level: ${to.effort}(?!\\S)`) }
    : { words: `/model ${to.model}`, done: new RegExp(` Model: ${literal(to.model.slice(to.model.indexOf("/") + 1))}(?!\\S)`) },
});

export const models: ModelChoice = { ...modelsOf("pi"), late: true };
