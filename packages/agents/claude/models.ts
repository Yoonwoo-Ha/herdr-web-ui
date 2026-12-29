import type { Runs } from "../../wire/v1.ts";
import type { Screen } from "../agent.ts";
import { askProgram, jsonOf, keptList, literal, type ModelChoice } from "../models.ts";
import { modeOf, press, question } from "./screen.ts";

/** Asks what it offers: no message, no session, and neither hooks nor servers of the person's are started. */
const ASK = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--strict-mcp-config", "--settings", '{"disableAllHooks":true}'];

/** `claude-opus-5-6` is Opus 5.6, and `[1m]` behind it one with the greater context. Another provider's names stay as they are. */
export const modelOf = (id: string): NonNullable<Runs["model"]> => {
  const [, family, major, minor, large] = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/.exec(id) ?? [];
  return { id, name: family ? `${family[0]!.toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}${large ? " (1M context)" : ""}` : id };
};
/** The other way, for where Claude Code writes only the name. */
const named = (name: string): NonNullable<Runs["model"]> | undefined => {
  const [, family, version] = /^([A-Z][a-z]+) (\d{1,2}(?:\.\d{1,2})?)(?: \(.*\))*$/.exec(name) ?? [];
  return family ? modelOf(`claude-${family.toLowerCase()}-${version!.replace(".", "-")}${name.includes("(1M context)") ? "[1m]" : ""}`) : /^[\w.:/[\]-]+$/.test(name) ? modelOf(name) : undefined;
};

/** What the answer to `/model` or `/effort` sets. Any other answer, as that it stays with what it has, sets nothing. */
export function runsAfter(answer: string): Runs | null {
  const [, quoted, bare, effort] = /^\s*Set model to (?:`([^`]+)`|(.+?)(?= and saved | for this session| with |$))(?:.* with `(\w+)` effort)?/m.exec(answer) ?? [];
  const model = named(quoted ?? bare ?? "");
  if (model) return { model, ...effort && { effort } };
  const level = /^\s*(?:Set effort level to (\w+)|Effort level set to (auto))/m.exec(answer);
  return level ? { effort: level[1] ?? null } : null;
}

/** Its record says it with every answer. Before the first one there is only what stands beside its sign, from when it began. The mode is another one before the record says so. */
export function runs(screen: Screen, recorded: Runs | null): Runs {
  const mode = modeOf(screen), now = mode === undefined ? {} : { plans: mode === "plan mode" };
  if (!recorded || recorded.model) return { ...recorded, ...now };
  const [, name = "", effort] = [...Bun.stripANSI(screen).matchAll(/^▝▜█+▀\s+(\S.*?)(?: with (\w+) effort)? · /gm)].at(-1) ?? [], model = named(name);
  return { ...model && { model, ...effort && { effort } }, ...recorded, ...now };
}

export const models: ModelChoice = {
  list: keptList(() => askProgram(ASK, `${JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } })}\n`, jsonOf((line) => {
    if (line.type !== "control_response") return undefined;
    // `default` runs one the list names again. An alias may be another model where Claude was started with other settings
    const listed = (line.response.response.models as any[]).filter(({ value, resolvedModel }) => value !== "default" && resolvedModel);
    return [...new Map(listed.map(({ resolvedModel: id, supportedEffortLevels }) => [id as string, { ...modelOf(id), efforts: (supportedEffortLevels ?? []) as string[], usual: null }])).values()];
  }))),
  keeps: true,
  change(to) {
    if ("effort" in to) return { words: `/effort ${to.effort}`, done: new RegExp(`⎿ Set effort level to ${to.effort}\\b`) };
    // one with the greater context is another choice, and is called so
    const large = to.model.endsWith("[1m]"), { id, name } = modelOf(to.model.replace(/\[1m\]$/, "")), called = `(?:${(large ? [to.model, `${name} (1M context)`] : [id, name]).map(literal).join("|")})`;
    return {
      words: `/model ${to.model}`,
      // with much said already it asks once more. Somebody at the terminal may have asked for another one
      press: (screen) => {
        const asked = question(screen);
        return asked?.text.startsWith("Switch model?") && new RegExp(`^Yes, switch to ${called}(?![\\w.-]| \\(1M)`).test(asked.options[0]?.label ?? "") ? press(screen, { options: ["1"], text: null }) : null;
      },
      done: new RegExp(`⎿ Set model to \`?${called}(?![\\w-]|\\.\\w| \\(1M)`),
    };
  },
};
