import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import { inputRowState, screenFromAnsi } from "../../../packages/protocol/input-row.ts";
import { openCodeEditor } from "../../../packages/protocol/opencode-input.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { checkQueueEditor, type QueueAgent } from "../../../packages/protocol/submit.ts";
import { openCodeFlagVersion, openCodeInstalledVersion } from "../agents/opencode/opencode-service.ts";
import { opencodeSessionOnScreen } from "../agents/opencode/opencode.ts";
import { isCustomAgyStatusRow } from "../dialogs/agy.ts";
import { hermesInputLine } from "../dialogs/hermes.ts";
import { ompComposerPromptRow } from "../dialogs/omp.ts";
import { findLastIndex } from "../dialogs/shared.ts";
import { grokQueue } from "./grok-queue.ts";
import type { PendingContextRead } from "./pending-dispatch.ts";

const rule = /^─{10,}$/u;
const COPILOT_BUSY = /\bWorking +ctrl\+c interrupt\b/iu;
const COPILOT_IDLE = /\bInteractive\b.*\/ commands/u;
const AGY_STATUS = /^(?:esc to cancel|\? for shortcuts|Press up to edit queued messages)\b/iu;

function promptBetweenRules(rows: string[], mark: "❯" | ">"): string | null {
  const bottom = rows.length - 2;
  if (!rule.test(rows[bottom] ?? "")) return null;
  const top = findLastIndex(rows, (line, i) => i < bottom && rule.test(line));
  if (top < 0 || !rows[top + 1]?.trimStart().startsWith(mark)) return null;
  return rows.slice(top + 1, bottom).join("\n").trim().slice(1).trim();
}

/** herdr can report idle while Copilot 1.0.127 offers to enqueue the pasted message. */
export function copilotAfterPaste(screen: string): "idle" | "working" | "waiting" | null {
  const rows = screen.trimEnd().split(/\r?\n/u).map(line => line.trimEnd());
  const footer = rows.at(-1) ?? "";
  if (COPILOT_IDLE.test(footer)) return "idle";
  if (!COPILOT_BUSY.test(footer)) return null;
  const text = promptBetweenRules(rows, "❯");
  if (text === "") return "waiting";
  return text && /\bctrl\+(?:enter|q) enqueue\b/iu.test(footer) ? "working" : null;
}

export function queuePane(pane: HerdrPane, agent: string | null, screen: string): HerdrPane {
  if (!isAgentAtRest(pane.agent_status)) return pane;
  return queueEditorWorking(agent, screen) ? { ...pane, agent_status: "working" } : pane;
}

function queueEditorWorking(agent: string | null, screen: string): boolean {
  if (!checkQueueEditor(agent)) return false;
  const rows = screen.trimEnd().split(/\r?\n/u);
  if (agent === "copilot") return COPILOT_BUSY.test(rows.at(-1) ?? "");
  if (agent === "hermes") return /^☤ /u.test(rows[hermesInputLine(rows)] ?? "");
  const editor = findLastIndex(rows, row => /^╰─(?: |$)/u.test(row));
  return editor >= 2 && /^\s*⎋ \S/u.test(rows[editor - 2]!) && /^\s*[\u2801-\u28ff] \S+ > .+▶/u.test(rows[editor - 1]!);
}

export function nativeQueueInput(agent: QueueAgent, context: PendingContextRead, openCodeStateDir?: string): "ready" | "enter" | "draft" | "unknown" {
  const { pane, screen } = context;
  if (agent === "claude" || agent === "codex") return "ready";
  const rows = screen.trimEnd().split(/\r?\n/u).map(line => line.trimEnd());
  if (agent === "agy" && AGY_STATUS.test(rows.at(-2)?.trim() ?? "") && isCustomAgyStatusRow(rows.at(-1) ?? "")) rows.pop();
  const last = rows.at(-1)?.trim() ?? "";
  switch (agent) {
    case "pi": {
      const lower = findLastIndex(rows, line => rule.test(line));
      if (lower >= 2 && rows.length - lower <= 4 && /^── [\u2800-\u28FF] .+ ─+$/u.test(rows[lower - 2]!)) {
        return rows[lower - 1] === "" ? "ready" : "draft";
      }
      return inputRowState("pi", screenFromAnsi(screen)) === "ready" ? "ready" : "unknown";
    }
    case "omp":
      if (ompComposerPromptRow(rows.map(line => line.trim()), rows) !== null) return "ready";
      return /^ ?π > .*▶/u.test(rows.at(-2) ?? "") && /^╰─ +⇧⇥ to change thinking effort$/u.test(last) ? "ready" : "unknown";
    case "hermes": {
      const prompt = rows[hermesInputLine(rows)] ?? "";
      if (/^☤ (?:❯ )?type to queue a message for after this turn$/iu.test(prompt)) return "enter";
      return /^☤ (?:❯ )?type to (?:redirect|steer) this turn · Tab queues\b/iu.test(prompt) ? "ready" : "unknown";
    }
    case "gemini": {
      const prompt = findLastIndex(rows, line => /^\s*>(?: |$)/u.test(line));
      if (prompt < 1 || rows.length - prompt > 5) return "unknown";
      const framed = /^▄{10,}$/u.test(rows[prompt - 1]!) && /^▀{10,}$/u.test(rows[prompt + 1] ?? "");
      if (!framed && !rows.slice(prompt + 1).some(line => /\bworkspace .*\/model/u.test(line))) return "unknown";
      return /^\s*>(?:\s+Type your message(?: or @path\/to\/file)?)?$/u.test(rows[prompt]!) ? "ready" : "draft";
    }
    case "grok": {
      const queue = grokQueue(screen);
      if (!queue) return "unknown";
      if (queue.mode === "minimal") {
        if (rows.at(-2)?.startsWith("❯ ")) return "draft";
        return queue.responding && rows.at(-2) === "❯" ? "ready" : "unknown";
      }
      const state = inputRowState("grok", screenFromAnsi(screen));
      return state === "ready" || state === "draft" ? state : "unknown";
    }
    case "copilot":
    case "agy": {
      const known = agent === "copilot" ? COPILOT_BUSY.test(last) || COPILOT_IDLE.test(last) : AGY_STATUS.test(last);
      if (!known) return "unknown";
      const text = promptBetweenRules(rows, agent === "copilot" ? "❯" : ">");
      return text === null ? "unknown" : text ? "draft" : "ready";
    }
    case "opencode": {
      const editor = openCodeEditor(rows);
      if (!editor?.model.includes(" · ") || !/\bctrl\+p commands\b/u.test(last)) return "unknown";
      if (editor.state !== "empty") return "draft";
      const argv = context.processes?.foreground_processes?.find(entry => entry.pid === context.identity.processPid)?.argv;
      const v2 = openCodeFlagVersion(argv) === "2" || openCodeInstalledVersion(openCodeStateDir)?.startsWith("2.");
      return v2 && opencodeSessionOnScreen(pane) !== null && /\besc interrupt\b/u.test(last) ? "ready" : "unknown";
    }
  }
}
