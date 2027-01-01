import { join, resolve } from "node:path";
import { listedAs } from "../../wire/models.ts";
import type { Runs } from "../../wire/v1.ts";
import type { Press, Screen } from "../agent.ts";
import { homedir, inHome } from "../homes.ts";
import { askProgram, jsonOf, keptList, literal, type ModelChoice } from "../models.ts";
import { joined, linesOf } from "../screen.ts";
import { chosen, press, question } from "./screen.ts";

/** An effort as the menu calls it. The last two stand in a menu of their own. */
const LEVELS: Readonly<Record<string, string>> = { minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", persistent: "Persistent", max: "Max", ultra: "Ultra" };

/** `gpt-6.2-astra` is GPT-6.2-Astra. */
export const modelOf = (id: string): NonNullable<Runs["model"]> =>
  ({ id, name: /^gpt-[\w.-]+$/.test(id) ? id.replace(/^gpt/, "GPT").replace(/-([a-z])/g, (_, letter: string) => `-${letter.toUpperCase()}`) : id });

/** What it runs, at the beginning of that line. A menu says there what its keys do: `enter default · esc back`. */
const RUNS = /^ {2}(?!enter )([^\s·][^·]*?) (default|none|minimal|low|medium|high|xhigh|max|ultra|persistent)(?: [Ff]ast)? ·/;
/** The line under its box says it at once, its record only with the next turn. It begins with the first of the lowest rows, and goes on in the next ones where it has no room: what looks alike there is another item of it. */
export function runs(screen: Screen, recorded: Runs | null): Runs {
  // behind a `│` stands a side chat, which has a line of its own
  const lines = linesOf(screen).map((line) => line.replace(/│.*/, "").trimEnd()), end = lines.findLastIndex(Boolean);
  // above these stands an empty row, a rule, the `↓` of a list or a box with nothing in it; right under a draft, as in a low pane, they are more of that
  const [first = "", ...rest] = lines.slice(lines.slice(0, end).findLastIndex((line) => /^(?:\s*(?:─*|↓)|[›»] Ask Codex to do anything)$/.test(line)) + 1, end + 1);
  const [, name, effort] = RUNS.exec(`${first} ${joined(rest)}`) ?? [];
  if (!name) return recorded ?? {};
  const id = name.toLowerCase().replaceAll(" ", "-");
  return { ...recorded, model: { id, name: modelOf(id).name === id ? name : name.replace(/^gpt/, "GPT") }, effort: effort === "default" ? null : effort! };
}

/** A row's name, without what stands behind it. */
const NOTES = /(?: \((?:default|current)\))+$/;
const AWAY: Press = { at: "none", key: "esc" };
/** The key that takes a row for this conversation alone, by the line of keys; any other Enter there makes it the default for all. */
const take = (keys: string): string | null => /^enter session\b/.test(keys) ? "enter" : /\bs session\b/.test(keys) ? "s" : null;
const KEYS = /^enter (?:select|default|session|apply|confirm)(?: · s session)? · esc back$/;
/** The line of keys at the end of the screen, which a narrow pane wraps. */
function keysOf(lines: readonly string[]): { at: number; keys: string } {
  const at = lines.findLastIndex((line) => /^ {2}enter \S/.test(line));
  return { at, keys: at < 0 ? "" : joined(lines.slice(at)) };
}

/**
 * The list of models, with its keys as the last thing on the screen: the one at `›`, and those in sight. Past the ninth they
 * have no numbers. For a model that has one effort only it is the last list, whose keys then say so.
 */
function pick(screen: Screen, wanted: (label: string) => boolean): Press | null {
  const lines = linesOf(screen), top = lines.findLastIndex((line) => /^ {2}Select Model and Effort$/.test(line)), { at: keysAt, keys } = keysOf(lines);
  if (top < 0 || keysAt < top || !KEYS.test(keys)) return null;
  const rows = lines.slice(top + 1, keysAt).flatMap((line) => { const [, mark, label] = /^([› ]) {1,5}(?:\d+\. )?(\S.*?)(?: {2,}\S.*)?$/.exec(line) ?? []; return label ? [{ on: mark === "›", label }] : []; });
  const at = rows.findIndex(({ on }) => on), to = rows.findIndex(({ label }) => wanted(label));
  if (at < 0) return null;
  const key = keys.startsWith("enter select ") ? "enter" : take(keys);
  return to === at && !key ? AWAY : { at: `models ${rows[at]!.label}`, key: to === at ? key! : to >= 0 && to < at ? "up" : "down" };
}

/**
 * The list of `model`'s efforts, and that of the two greatest behind its last row. Without a wanted one, the row it stands at.
 * The second does not say whose it is, so only where the first one led to it: `opened`.
 */
function choose(screen: Screen, model: string | undefined, effort: string | null, opened: boolean): { press: Press; opens: boolean } | null {
  const asked = question(screen) || null, { keys } = keysOf(linesOf(screen));
  const [first, of] = /^Select Reasoning Level for (.+)$/.exec(asked?.text ?? "") ?? [];
  // somebody at the terminal may have gone on to another model
  if (!asked || !KEYS.test(keys) || (first ? model && of !== model : !opened || !asked.text.startsWith("Advanced Reasoning"))) return null;
  const at = (label: string): string | undefined => asked.options.find((option) => option.label.replace(NOTES, "") === label)?.id;
  const more = at("More reasoning…"), to = (effort ? at(LEVELS[effort] ?? effort) : chosen(screen)) ?? more, next = to && press(screen, { options: [to], text: null });
  if (!next) return { press: AWAY, opens: false };
  if (!("last" in next) || to === more) return { press: next, opens: "last" in next };
  const key = take(keys);
  return { press: key ? { at: next.at, key, last: true } : AWAY, opens: false };
}

const lists = new Map<string, () => ReturnType<ModelChoice["list"]>>();
const listFrom = (env: Record<string, string | undefined>): (() => ReturnType<ModelChoice["list"]>) => keptList(() => askProgram(["codex", "app-server"], [
    { id: 1, method: "initialize", params: { clientInfo: { name: "ovis", title: "Ovis", version: "0" }, capabilities: { experimentalApi: true } } },
    { method: "initialized" }, { id: 2, method: "model/list", params: { limit: 100 } },
  ].map((message) => `${JSON.stringify(message)}\n`).join(""), jsonOf((line) => line.id !== 2 ? undefined
    // a part of the list is none
    : line.result.nextCursor ? null : (line.result.data as any[]).filter(({ hidden }) => !hidden).map(({ id: entry, model: id = entry, displayName, supportedReasoningEfforts, defaultReasoningEffort }) =>
      ({ id: id as string, name: (displayName || modelOf(id).name) as string, efforts: supportedReasoningEfforts.map(({ reasoningEffort }: any) => reasoningEffort) as string[], usual: (defaultReasoningEffort ?? null) as string | null }))), env));

export const models: ModelChoice = {
  async list(home) {
    const usual = join(homedir(), ".codex"), ours = process.env["CODEX_HOME"] || undefined, at = resolve(home ?? ours ?? usual);
    let read = lists.get(at);
    if (!read) lists.set(at, read = listFrom(inHome({ at, given: ours && at === resolve(ours) ? ours : at === usual ? undefined : at }, "CODEX_HOME", /^(?:OPENAI|CODEX)_/)));
    return read();
  },
  change(to, runs, listed) {
    const { effort } = runs, model = "model" in to ? listed.find(({ id }) => id === to.model) : undefined;
    const now = listedAs(listed, runs);
    // another model keeps the effort, where it has that one
    const level = "effort" in to ? to.effort : effort && model!.efforts.includes(effort) ? effort : null;
    let opened = false;
    return {
      words: "/model",
      press: (screen) => {
        const row = pick(screen, model ? (label) => label.replace(NOTES, "") === model.name : (label) => label.includes(" (current)"));
        if (row) { opened = false; return row; }
        const next = choose(screen, (model ?? now)?.name, level, opened);
        if (next) opened ||= next.opens;
        return next?.press ?? null;
      },
      done: new RegExp(`• Model changed to ${model ?? now ? literal((model ?? now)!.id) : "\\S+"} ${"effort" in to ? `${to.effort} ` : ""}`),
    };
  },
};
