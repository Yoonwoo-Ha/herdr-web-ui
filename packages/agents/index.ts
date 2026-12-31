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
import { commandIn, isFed, isTypedTo } from "./program.ts";
import { begins, flat } from "./screen.ts";

/** Every agent with a folder here: a new one is its folder and its line. */
export const AGENTS: readonly Agent[] = [claude, codex, cursor, copilot, grok, agy, opencode, pi, omp, omo, hermes, devin, gjc, kimi, muse, gemini, dsh];

const byName = new Map(AGENTS.flatMap((agent) => [agent.id, ...agent.reportedAs ?? []].map((name) => [name, agent] as const)));

/** The folder of the agent a runtime calls `name`, where there is one. */
export const agentOf = (name: string): Agent | undefined => byName.get(name);

/** The agent that this command is, whoever installed it. npm gives its scripts an ending; any other file with one is somebody's own. */
function runBy(argv: readonly string[]): Agent | undefined {
  const { path } = commandIn(argv), file = path.slice(path.lastIndexOf("/") + 1).replace(/\.(?:exe|cmd)$/i, "").replace(path.includes("/node_modules/") ? /\.[cm]?js$/ : "", "");
  return byName.get(file.toLowerCase()) ?? AGENTS.find((agent) => agent.program?.test(path) || agent.isIt?.(argv));
}

/** What is seen of a pane: the runtime's word for who is there, the commands in front, the one of the pane itself first, and the title of its terminal. */
interface Seen { told: string | null; commands: readonly (readonly string[])[]; title?: string | null }
/**
 * Who has the terminal of a pane, null where nobody knows. This alone says so, for the list, the chat, the cards and what is
 * typed: a runtime's word may be that of a program which only works there for the one that has it. `by`: the command that proves it.
 */
export function whoIsIn({ told, commands, title }: Seen): { agent: string | null; by?: number } {
  const all = commands.map(runBy), by = all[0] ? 0 : all.findIndex((agent, at) => agent && isTypedTo(commands[at]!));
  if (by >= 0) return { agent: all[by]!.id, by };
  const known = told === null ? undefined : byName.get(told), its = commands.filter((_, at) => known && all[at] === known);
  const other = known && AGENTS.find(({ builtOn, alsoCalled, ownTitle }) => [builtOn, alsoCalled].includes(known.id) && ownTitle?.test(title ?? ""));
  if (other) return { agent: other.id };
  if (told !== null && !(its.length > 0 && its.every(isFed))) return { agent: known?.id ?? told };
  // where the runtime knows of nobody, one that prints an answer there, as in a script
  return { agent: all.find((agent, at) => agent && !isFed(commands[at]!))?.id ?? null };
}

/** Whether what a runtime says of the one that it calls `told` is of `agent`. */
export const isOf = (told: string, agent: string): boolean => { const known = byName.get(told); return !known || known.id === agent || byName.get(agent)?.builtOn === known.id; };

/** Which agent takes what is typed into a pane that herdr calls `agent`, by the commands in front there. null where another one may be called so, and none of them tells. */
export function whoRuns(agent: Agent, commands: readonly (readonly string[])[]): Agent | null {
  const { agent: id, by } = whoIsIn({ told: agent.id, commands });
  return by !== undefined ? byName.get(id!)! : AGENTS.some(({ alsoCalled }) => alsoCalled === agent.id) ? null : agent;
}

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
  const told = (text: string | null): string | null => text !== null && one.prose && other.prose ? flat(text) : text;
  const same = (one: string | null, other: string | null): boolean => { const a = told(one), b = told(other); return a === b || (a !== null && b !== null && (begins(a, b) || begins(b, a))); };
  const [folded, whole] = one.folded === undefined ? [other, one] : [one, other];
  if (folded.folded !== undefined && whole.folded === undefined) {
    // folded it does not say that it takes several: whoever chose one there has not seen that. Before the question stands its name
    return !(folded === one && whole.many) && (flat(folded.folded) === flat(whole.text) || flat(folded.folded).endsWith(flat(`- ${whole.text}`)))
      && folded.options.length === whole.options.length && folded.options.every(({ label }, at) => same(label, whole.options[at]!.label));
  }
  return told(one.text) === told(other.text) && told(one.about) === told(other.about) && one.command === other.command && (one.place ?? other.place) === (other.place ?? one.place) && (one.many === other.many || (other.writing === true && !one.writing && one.write)) && one.write === other.write && one.options.length === other.options.length
    && one.options.every(({ label, detail }, at) => same(label, other.options[at]!.label) && same(detail, other.options[at]!.detail));
}
