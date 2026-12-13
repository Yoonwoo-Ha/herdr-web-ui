/**
 * Claude Code's model and effort in a terminal. Claude takes no change as data, so a change is its own `/model <id>` or
 * `/effort <level>`, typed safely into a pane at rest (type-command.ts), and it counts only once Claude wrote it back:
 * the model and effort the transcript reader takes from Claude's own answer to the command (conversation-metadata.ts
 * claudeSetting), within CONFIRM_MS. What the transcript reports already is not typed again: a value that stood before
 * the command could not tell its answer apart. Recorded on Claude Code 2.1.330 in
 * apps/host/fixtures/claude-model-2.1.330.jsonl, a refusal ("model not changed") included.
 *
 * What it offers is Claude's own list: the `models` of its SDK `initialize` answer
 * (apps/host/fixtures/claude-initialize-2.1.330.json), asked of a headless Claude that sends no prompt and saves no
 * session, with every hook and MCP server of the user's off (each of them ran otherwise, measured), in the home folder,
 * through hc as Ovis starts every agent. Each model there is named by the id the transcript reports (`resolvedModel`),
 * which is the choice's id here and what `/model` is given: an alias may name another model in a pane started with
 * other settings, an id names one. Claude's `default` is left out: it runs a model the list names again, and its answer
 * ("Default (recommended)") names no model to confirm.
 */
import { homedir } from "node:os";
import type { PaneModelChoice, PaneModelState } from "../../../packages/protocol/pane-model.ts";
import { coreConnection } from "../herdr-core/runtime.ts";
import { ModelChangeFailed, type CommandRefusal, type ModelChange, type ModelControl } from "../agents/common/model-control.ts";

/** One model of Claude's `initialize` answer, as much of it as is read here. */
export interface ClaudeModelInfo {
  value: string;
  resolvedModel?: string;
  displayName?: string;
  description?: string;
  supportedEffortLevels?: string[];
}

/** how long Claude has to write a change back before the picker says it is not confirmed */
const CONFIRM_MS = 8_000;
const POLL_MS = 250;
/** how long a list Claude gave is kept, and one it did not give: settings or an update may change it */
const KEPT_MS = 10 * 60_000, MISSED_MS = 30_000;
const ASK_SECONDS = 20;
/** hc's own wait for the answer, past the program's: its default (10 s) would give up before the program does */
const ASK_CALL_MS = (ASK_SECONDS + 5) * 1000;

/** why nothing was typed, in the words of the person who picked */
const NOT_TYPED: Record<string, string> = {
  busy: "Claude Code is busy: pick again once it is at its prompt",
  waiting_human: "Claude Code waits for an answer in its terminal",
  taken_over: "Claude Code's input box holds text: send or clear it first",
};

/** The name a model is listed by: the head of Claude's description where it names the model ("Opus 5.5 · …"), else its display name. */
function nameOf(model: ClaudeModelInfo, id: string): string {
  const head = model.description?.split(" · ")[0]?.trim();
  const display = model.displayName?.trim();
  return head && display && head.startsWith(display) ? head : display || id;
}

/** The choices of Claude's list, each by the id the transcript reports, with its levels. */
export function claudeChoices(listed: readonly ClaudeModelInfo[]): Map<string, { choice: PaneModelChoice; levels: readonly string[] }> {
  const choices = new Map<string, { choice: PaneModelChoice; levels: readonly string[] }>();
  for (const model of listed) {
    const id = model.resolvedModel;
    if (model.value === "default" || !id || choices.has(id)) continue;
    choices.set(id, { choice: { id, label: nameOf(model, id) }, levels: model.supportedEffortLevels ?? [] });
  }
  return choices;
}

/** The `models` of Claude's answer to `initialize` on stream-json `stdout`, or null where it gave none. */
export function initializeModels(stdout: string): ClaudeModelInfo[] | null {
  for (const line of stdout.split("\n")) {
    let message: unknown;
    try { message = JSON.parse(line); } catch { continue; }
    const answer = message as { type?: unknown; response?: { response?: { models?: unknown } } } | null;
    if (answer?.type !== "control_response") continue;
    const models = answer.response?.response?.models;
    return Array.isArray(models) ? models.flatMap(modelInfo) : null;
  }
  return null;
}

/** One model of Claude's answer with only the fields of the shape read here: a field of another shape is left out, a model without a `value` too. */
function modelInfo(model: unknown): ClaudeModelInfo[] {
  const { value, resolvedModel, displayName, description, supportedEffortLevels } = (model ?? {}) as Record<string, unknown>;
  if (typeof value !== "string") return [];
  return [{
    value,
    ...typeof resolvedModel === "string" && { resolvedModel },
    ...typeof displayName === "string" && { displayName },
    ...typeof description === "string" && { description },
    ...Array.isArray(supportedEffortLevels) && { supportedEffortLevels: supportedEffortLevels.filter((level): level is string => typeof level === "string") },
  }];
}

async function askClaude(): Promise<ClaudeModelInfo[] | null> {
  const request = `${JSON.stringify({ type: "control_request", request_id: "ovis-models", request: { subtype: "initialize" } })}\n`;
  const ran = await coreConnection().call("machine.exec", {
    argv: ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
      "--strict-mcp-config", "--settings", JSON.stringify({ disableAllHooks: true })],
    cwd: homedir(), input: Buffer.from(request).toString("base64"), timeout: ASK_SECONDS,
  }, ASK_CALL_MS).catch(() => null);
  return ran && !ran.timed_out ? initializeModels(Buffer.from(ran.stdout, "base64").toString("utf8")) : null;
}

let asked: { ask: typeof askClaude; at: number; until: number; list: Promise<ClaudeModelInfo[] | null> } | null = null;
/** Claude's list, asked once and kept a while (KEPT_MS; a missed answer only MISSED_MS). */
export function claudeModelList(now = Date.now(), ask = askClaude): Promise<ClaudeModelInfo[] | null> {
  if (asked?.ask === ask && asked.at <= now && now < asked.until) return asked.list;
  const list: Promise<ClaudeModelInfo[] | null> = ask().then((answer) => {
    // no answer is asked again sooner
    if (answer === null && asked?.list === list) asked.until = now + MISSED_MS;
    return answer;
  });
  asked = { ask, at: now, until: now + KEPT_MS, list };
  return list;
}

export interface ClaudeModelSources {
  /** Claude's list of models (claudeModelList) */
  offered(): Promise<readonly ClaudeModelInfo[] | null>;
  /** the model and effort the pane's transcript reports now */
  reported(): Promise<{ model: string | null; effort: string | null }>;
  /** types one line of Claude's own into the pane, or the refusal where it is not at rest at an empty prompt */
  type(text: string, change: ModelChange): Promise<CommandRefusal | null>;
  /**
   * Answers Claude's confirmation of a switch to `label` through its prompt card, only the dialog `card` (any, while
   * null): the card answered and whether that answer was final, or null where no such dialog shows (prompt.ts
   * confirmClaudeModelSwitch).
   */
  confirm?(label: string, card: string | null): Promise<{ card: string; answered: boolean } | null>;
  readonly confirmMs?: number;
}

/** The model controls of the Claude Code in a terminal pane, from its sources. */
export function claudeModelControl(sources: ClaudeModelSources): ModelControl {
  // a transcript read that is not ready yet (ConversationReadPending) says nothing of the change, nor takes back what
  // the last read that answered gave (a change it confirmed, read again right after)
  let last: { model: string | null; effort: string | null } | null = null;
  const reported = () => sources.reported().then((now) => (last = now), () => null);
  return {
    read: async (): Promise<PaneModelState | null> => {
      const listed = await sources.offered();
      // a list Claude did not give (it did not start, or did not answer in time) leaves its terminal the place to pick:
      // Claude is asked again once MISSED_MS passed, and the pill reads again as the pane moves
      if (listed === null) return null;
      const offered = claudeChoices(listed);
      // a transcript not read yet names no model in force: the list stands without one
      const now = await reported() ?? last ?? { model: null, effort: null };
      const levels = now.model === null ? [] : offered.get(now.model)?.levels ?? [];
      if (offered.size < 2 && levels.length === 0) return null;
      return { via: "claude", models: [...offered.values()].map(({ choice }) => choice), efforts: levels.map((level) => ({ id: level, label: level })), current: now };
    },
    change: async (change: ModelChange): Promise<void> => {
      const choice = "model" in change ? claudeChoices(await sources.offered() ?? []).get(change.model) : undefined;
      if ("model" in change && choice === undefined) throw new ModelChangeFailed("Claude Code does not offer that model now");
      const asked = "model" in change ? change.model : change.effort;
      const says = (now: { model: string | null; effort: string | null } | null) => now !== null && ("model" in change ? now.model : now.effort) === asked;
      // a value read after the command can confirm it only against one read before it
      const before = await reported();
      if (before === null) throw new ModelChangeFailed("Claude Code's conversation could not be read: pick again in a moment");
      if (says(before)) return;
      const refused = await sources.type("model" in change ? `/model ${change.model}` : `/effort ${change.effort}`, change);
      if (refused) throw new ModelChangeFailed(NOT_TYPED[refused.code] ?? refused.message);
      const deadline = Date.now() + (sources.confirmMs ?? CONFIRM_MS);
      // the confirmation dialog this pick saw first, and whether it is settled: answered, or gone unanswered (the
      // person answered it in the terminal: a dialog that shows after that is theirs, not this pick's)
      let card: string | null = null;
      let settled = false;
      // the last look found the dialog still open, unanswered: only then does the terminal still ask
      let asking = false;
      for (;;) {
        if (says(await reported())) return;
        if (!settled && choice && sources.confirm) {
          const seen = await sources.confirm(choice.choice.label, card);
          settled = seen === null ? card !== null : seen.answered;
          asking = seen !== null && !seen.answered;
          if (seen !== null) card = seen.card;
          if (seen?.answered) continue; // delivery is not proof that Claude applied the change
        }
        if (Date.now() >= deadline) throw new ModelChangeFailed(asking
          ? "Claude Code asks you to confirm the model switch in its terminal"
          : "Claude Code did not confirm the change; check its terminal");
        await Bun.sleep(POLL_MS);
      }
    },
  };
}
