import type { Agent, Asked } from "./agent.ts";
import { agy } from "./agy/agent.ts";
import { claude } from "./claude/agent.ts";
import { codex } from "./codex/agent.ts";
import { copilot } from "./copilot/agent.ts";
import { cursor } from "./cursor/agent.ts";
import { devin } from "./devin/agent.ts";
import { dsh } from "./dsh-tui/agent.ts";
import { gemini } from "./gemini/agent.ts";
import { gjc } from "./gjc/agent.ts";
import { grok } from "./grok/agent.ts";
import { hermes } from "./hermes/agent.ts";
import { kimi } from "./kimi/agent.ts";
import { muse } from "./muse/agent.ts";
import { omo } from "./omo/agent.ts";
import { omp } from "./omp/agent.ts";
import { opencode } from "./opencode/agent.ts";
import { pi } from "./pi/agent.ts";

/** Every agent with a folder here: a new one is its folder and its line. */
export const AGENTS: readonly Agent[] = [claude, codex, cursor, copilot, grok, agy, opencode, pi, omp, omo, hermes, devin, gjc, kimi, muse, gemini, dsh];

const byName = new Map(AGENTS.flatMap((agent) => [agent.id, ...agent.reportedAs ?? []].map((name) => [name, agent] as const)));

/** The word by which the agent goes whose program is in front, before that says anything of itself. */
export function inFront({ name, argv }: { name?: string | null | undefined; argv?: readonly string[] | null | undefined }): string | null {
  if (name && byName.has(name)) return name;
  const file = argv?.[0]?.split(/[\\/]/).at(-1);
  return file ? AGENTS.find(({ program }) => program?.test(file))?.id ?? null : null;
}

/** The folder of the agent a runtime calls `name`, where there is one. */
export const agentOf = (name: string): Agent | undefined => byName.get(name);

/**
 * Which agent takes what is typed into a pane that herdr calls `agent`, by the programs in front there, the one that has the
 * terminal first: another one may be called so, as OmO is "claude" while it asks that. null where that may be, and no program tells.
 */
export function whoRuns(agent: Agent, programs: readonly (readonly string[])[]): Agent | null {
  const other = AGENTS.find(({ alsoCalled }) => alsoCalled?.id === agent.id);
  if (!other) return agent;
  for (const argv of programs) {
    if (other.builtOn!.runs(argv)) return other;
    if (other.alsoCalled!.owns(argv)) return agent;
  }
  return null;
}

/** The agent that these words of a terminal's title are of, where its program tells no runtime of itself: only what runs there proves it. */
export const titledAs = (title: string): Agent | undefined => AGENTS.find(({ unreported }) => unreported?.says(title) !== undefined);
/** The agent that runs by this command, where its program tells no runtime of itself. */
export const unreportedIn = (argv: readonly string[]): Agent | undefined => AGENTS.find(({ unreported }) => unreported?.runs(argv));

const isRun = (agent: Agent | null | undefined, text: string): boolean => (agent?.signs ?? /^\s*!/).test(text);
/** Whether that agent might run it itself, whatever is put before it. */
export const mayRun = (agent: Agent | null | undefined, text: string): boolean => agent?.shell === undefined && isRun(agent, text);
/** A message for that agent as it is typed: one that begins with "!" is words as well, and no command for the shell. */
export const asWords = (agent: Agent | null | undefined, text: string): string => agent?.shell && isRun(agent, text) ? agent.shell + text.trimStart() : text;

/** The agent a runtime calls `name`; one without a folder keeps the runtime's word. */
export function agentNamed(name: string): { id: string; name: string } {
  const agent = byName.get(name);
  return agent ? { id: agent.id, name: agent.name } : { id: name, name };
}

/**
 * Whether two readings of a pane are of one question. A program may show only the answer at its pointer whole and end the
 * others with `…`: its words then change with the pointer, and the question does not. Nor does one where the pane got
 * another width, and a line of its Markdown reads as one more point of a list, or as none.
 */
export function sameQuestion(one: Asked, other: Asked): boolean {
  const same = (a: string | null, b: string | null): boolean => a === b || (a !== null && b !== null && (begins(a, b) || begins(b, a)));
  const flat = (text: string | null): string | null | undefined => one.prose && other.prose ? text?.replace(/\s+/g, " ") : text;
  return flat(one.text) === flat(other.text) && flat(one.about) === flat(other.about) && one.command === other.command && (one.place ?? other.place) === (other.place ?? one.place) && (one.many === other.many || (other.writing === true && !one.writing && one.write)) && one.write === other.write && one.options.length === other.options.length
    && one.options.every(({ label, detail }, at) => same(label, other.options[at]!.label) && same(detail, other.options[at]!.detail));
}

/** Whether `cut` was cut, and is the beginning of `text`. */
const begins = (cut: string, text: string): boolean => cut.endsWith("…") && text.startsWith(cut.slice(0, -1).trimEnd());
