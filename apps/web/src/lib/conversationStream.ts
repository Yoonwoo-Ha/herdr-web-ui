import type { ConversationPart, ConversationResponse, ConversationTurn, ServerMessage } from "../../../../packages/protocol/protocol.ts";
import { awaitingClaudeReply, awaitingCodexReply } from "../../../../packages/protocol/conversation.ts";
import { endedOnAnswer } from "./workBlocks.ts";

export type ConversationDeltaFrame = Extract<ServerMessage, { type: "conversation-delta" }>;

interface PreviewBinding {
  readonly field: "claude_preview" | "codex_preview";
  readonly bytes: number;
}

export interface LiveStreamOverlay {
  readonly historyId: string | undefined;
  readonly baseTurnCount: number;
  readonly preview?: PreviewBinding;
  readonly baseAssistantPartCount?: number;
  /** Number of earlier tool-separated messages in this assistant turn. The disk read can lag the socket. */
  readonly step?: number;
  readonly baseAssistantText?: string;
  readonly baseAssistantThinking?: string;
  readonly baseLastEnded?: boolean;
  readonly baseLastTs?: string | null;
  readonly baseLastEndTs?: string;
  readonly text: string;
  readonly thinking: string;
  readonly textItemId?: string | undefined;
  readonly thinkingItemId?: string | undefined;
  readonly retired?: Partial<Record<"text" | "thinking", readonly string[]>> | undefined;
  readonly settling: boolean;
  readonly recoverText?: boolean | undefined;
  readonly recoverThinking?: boolean | undefined;
}

function previewFits(conversation: ConversationResponse | null | undefined, historyId: string, preview: PreviewBinding): boolean {
  if (!conversation || conversation.history_id !== historyId || conversation.transcript_bytes !== preview.bytes) return false;
  const turn = conversation.turns.at(-1);
  return preview.field === "codex_preview"
    ? conversation.source === "codex-transcript" && awaitingCodexReply(turn)
    : conversation.source === "claude-transcript" && awaitingClaudeReply(turn);
}

function recordedToolSteps(turn: ConversationTurn | undefined): number {
  return turn?.role === "assistant"
    ? turn.parts.reduce((n, p, i, parts) => n + Number(p.kind === "tool" && parts[i - 1]?.kind !== "tool"), 0) : 0;
}

function baseContextOf(lastTurn: ConversationTurn | undefined, stepFloor = 0) {
  const baseAssistant = lastTurn?.role === "assistant" ? lastTurn : undefined;
  if (baseAssistant === undefined) return stepFloor > 0 ? { step: stepFloor } : {};
  const step = Math.max(stepFloor, endedOnAnswer(baseAssistant) ? 0 : recordedToolSteps(baseAssistant));
  return {
    ...(step > 0 ? { step } : {}),
    baseAssistantPartCount: baseAssistant.parts.length,
    baseAssistantText: assistantTailText(baseAssistant, "text"),
    baseAssistantThinking: assistantTailText(baseAssistant, "thinking"),
    baseLastEnded: endedOnAnswer(baseAssistant),
    baseLastTs: baseAssistant.ts,
    ...(baseAssistant.end_ts !== undefined ? { baseLastEndTs: baseAssistant.end_ts } : {}),
  };
}

// IDs are opaque. Keep only recent replacements within this stream, separately for text and reasoning.
const RETIRED_PER_KIND = 32;
function retire(prior: readonly string[] = [], id?: string): readonly string[] {
  return id === undefined ? prior : [id, ...prior.slice(0, RETIRED_PER_KIND - 1)];
}

export function applyConversationDelta(
  previous: LiveStreamOverlay | null,
  frame: ConversationDeltaFrame,
  context: {
    readonly historyId: string | undefined;
    readonly conversation?: ConversationResponse | null;
    readonly turnCount: number;
    readonly lastTurn?: ConversationTurn | undefined;
  },
): LiveStreamOverlay | null {
  const field = frame.codex_preview === undefined ? "claude_preview" : "codex_preview";
  const snapshot = frame[field];
  if (snapshot !== undefined) {
    const { history_id, transcript_bytes, text } = snapshot;
    const preview = { field, bytes: transcript_bytes } as const;
    if (history_id !== context.historyId || !previewFits(context.conversation, history_id, preview)) return previous;
    if (previous?.historyId === history_id && !previous.preview && (previous.text || previous.thinking)) return previous;
    const same = previous?.historyId === history_id && previous.preview?.field === field && previous.preview.bytes === transcript_bytes;
    if (text === "") return same ? null : previous;
    if (same && previous.text === text) return previous;
    return {
      historyId: history_id, baseTurnCount: context.turnCount, preview,
      ...baseContextOf(context.lastTurn), text, thinking: "", settling: false,
    };
  }
  const current = previous?.preview === undefined && previous?.historyId === context.historyId ? previous : null;
  if (frame.reset === true) {
    // A socket drop may omit any part of either item. Keep each suffix off screen
    // until a snapshot supplies its prefix; a normal lifecycle reset still clears it.
    if (frame.resync === true) return {
      historyId: context.historyId, baseTurnCount: context.turnCount,
      ...baseContextOf(context.lastTurn),
      text: "", thinking: "", settling: false, recoverText: true, recoverThinking: true,
      retired: current?.retired, textItemId: current?.textItemId, thinkingItemId: current?.thinkingItemId,
    };
    if (current === null) return null;
    if (frame.final === true) {
      if (current.text === "" && current.thinking === "") return null;
      return current.settling ? current : {
        ...current, settling: true,
        retired: {
          text: retire(current.retired?.text, current.textItemId),
          thinking: retire(current.retired?.thinking, current.thinkingItemId),
        },
      };
    }
    if (frame.kind === undefined) return null;
    const remaining = { ...current.retired };
    delete remaining[frame.kind];
    if (frame.kind === "text") {
      return current.thinking === "" ? null : { ...current, retired: remaining, text: "", textItemId: undefined };
    }
    return current.text === "" ? null : { ...current, retired: remaining, thinking: "", thinkingItemId: undefined };
  }

  const delta = frame.delta;
  const kind = frame.kind;
  if (typeof delta !== "string" || delta === "" || (kind !== "text" && kind !== "thinking")) return current;

  const follows = current?.settling && frame.item_id !== undefined
    && (context.lastTurn?.role !== "user" || context.turnCount === current.baseTurnCount);
  const retired = current?.settling && !follows ? undefined : current?.retired;
  if (frame.item_id !== undefined && retired?.[kind]?.includes(frame.item_id)) return current;
  if (current === null || current.settling) {
    return {
      historyId: context.historyId,
      baseTurnCount: context.turnCount,
      retired,
      ...baseContextOf(context.lastTurn, follows ? (current.step ?? 0) + 1 : 0),
      text: kind === "text" ? delta : "",
      thinking: kind === "thinking" ? delta : "",
      ...(kind === "text" && frame.item_id !== undefined ? { textItemId: frame.item_id } : {}),
      ...(kind === "thinking" && frame.item_id !== undefined ? { thinkingItemId: frame.item_id } : {}),
      settling: false,
    };
  }

  const active = kind === "text" ? current.textItemId : current.thinkingItemId;
  const newItem = frame.item_id !== undefined && active !== undefined && frame.item_id !== active;
  const text = newItem ? delta : current[kind] + delta;
  const id = frame.item_id ?? active;
  return {
    ...current,
    ...(newItem && { retired: { ...retired, [kind]: retire(retired?.[kind], active) } }),
    ...(kind === "text" ? { text, textItemId: id } : { thinking: text, thinkingItemId: id }),
  };
}

function assistantTailText(turn: ConversationTurn | undefined, kind: "text" | "thinking"): string {
  if (turn?.role !== "assistant") return "";
  const collected: string[] = [];
  for (let i = turn.parts.length - 1; i >= 0; i -= 1) {
    const part = turn.parts[i];
    if (part?.kind === "tool") break;
    if (part?.kind === kind) collected.push(part.text);
  }
  return collected.length <= 1 ? (collected[0] ?? "") : collected.reverse().join("\n\n");
}

function textCovers(authoritative: string, streamed: string): boolean {
  if (streamed === "") return true;
  if (authoritative === "") return false;
  return authoritative === streamed || authoritative.startsWith(streamed) || authoritative.endsWith(streamed);
}

function recordedBeforeTool(turn: ConversationTurn, overlay: LiveStreamOverlay): boolean {
  let step = 0, start = 0;
  for (let i = 0; i < turn.parts.length; i++) {
    if (turn.parts[i]?.kind !== "tool") continue;
    if (step === (overlay.step ?? 0)) {
      // Restrict coverage to this message, never search across an earlier tool boundary.
      const kind = overlay.text !== "" ? "text" : "thinking";
      const blocks = turn.parts.slice(start, i).flatMap((p) => p.kind === kind ? [p.text] : []);
      return blocks.length === 0 ? kind === "thinking" && overlay.settling && overlay.thinking !== ""
        : textCovers(blocks.join("\n\n"), overlay[kind]);
    }
    while (turn.parts[i + 1]?.kind === "tool") i++;
    start = i + 1;
    step++;
  }
  return false;
}

/**
 * True when an item-ID-less delta arrived while the trailing assistant turn already has visible
 * text/thinking whose prefix does not match the overlay (e.g. joining an ACP stream mid-reply),
 * so the caller should refresh the authoritative transcript before applying suffix deltas.
 */
export function needsLiveStreamSync(
  turns: readonly ConversationTurn[],
  overlay: LiveStreamOverlay | null,
  finishedBeforeSend: ConversationTurn | null = null,
): boolean {
  if (overlay === null || overlay.settling || overlay.preview) return false;
  const last = turns.at(-1);
  if (last === undefined || last.role !== "assistant" || last === finishedBeforeSend || endedOnAnswer(last)) return false;
  const tail = last.parts.at(-1);
  if (overlay.text !== "" && overlay.textItemId === undefined && tail?.kind === "text" && tail.text !== "") {
    if (!overlay.text.startsWith(tail.text) && !textCovers(tail.text, overlay.text)) return true;
  }
  if (overlay.thinking !== "" && overlay.thinkingItemId === undefined && tail?.kind === "thinking" && tail.text !== "") {
    if (!overlay.thinking.startsWith(tail.text) && !textCovers(tail.text, overlay.thinking)) return true;
  }
  return false;
}

/**
 * Reconciles an active or settling live WebSocket overlay against an authoritative
 * `/api/pane/conversation` snapshot so the handoff is atomic with zero flicker or duplicate text.
 */
export function reconcileLiveStreamOverlay(
  overlay: LiveStreamOverlay | null,
  context: {
    readonly historyId: string | undefined;
    readonly conversation?: ConversationResponse | null;
    readonly turns: readonly ConversationTurn[];
    readonly liveStatus: boolean;
  },
): LiveStreamOverlay | null {
  if (overlay === null) return null;
  if (overlay.historyId !== context.historyId) return null;
  if (overlay.preview !== undefined) {
    return context.historyId !== undefined && previewFits(context.conversation, context.historyId, overlay.preview) ? overlay : null;
  }

  const last = context.turns.at(-1);
  const authoritativeText = assistantTailText(last, "text");
  const authoritativeThinking = assistantTailText(last, "thinking");
  const textCaughtUp = textCovers(authoritativeText, overlay.text);
  const thinkingCaughtUp = textCovers(authoritativeThinking, overlay.thinking);
  const newAssistantLanded = context.turns.length > overlay.baseTurnCount && last?.role === "assistant";
  const sameBaseCompleted = last?.role === "assistant"
    && overlay.baseLastEnded === true
    && context.turns.length <= overlay.baseTurnCount
    && last.ts === overlay.baseLastTs
    && last.end_ts === overlay.baseLastEndTs;
  const freshAssistant = last?.role === "assistant" && !sameBaseCompleted;
  const confirmedCompletion = freshAssistant && endedOnAnswer(last);
  const partialPrefix = (overlay.text !== "" && authoritativeText !== "" && overlay.text.startsWith(authoritativeText) && authoritativeText.length < overlay.text.length)
    || (overlay.thinking !== "" && authoritativeThinking !== "" && overlay.thinking.startsWith(authoritativeThinking) && authoritativeThinking.length < overlay.thinking.length);

  if (overlay.settling) {
    if (overlay.step !== undefined && recordedToolSteps(last) < overlay.step && !confirmedCompletion) return overlay;
    if (freshAssistant && textCaughtUp && thinkingCaughtUp) {
      return null;
    }
    if (freshAssistant && recordedBeforeTool(last, overlay)) return null;
    if (confirmedCompletion && !partialPrefix) {
      return null;
    }
    return overlay;
  }

  if (!context.liveStatus && freshAssistant) {
    if (textCaughtUp && thinkingCaughtUp) {
      return null;
    }
    if (!partialPrefix && (confirmedCompletion || last.end_ts !== undefined || newAssistantLanded)) {
      return null;
    }
  }

  // A refresh that includes a recovered suffix gives it a complete prefix again.
  if (freshAssistant && !endedOnAnswer(last)) {
    let rebasedText = overlay.text;
    let rebasedThinking = overlay.thinking;
    let recoverText = overlay.recoverText;
    let recoverThinking = overlay.recoverThinking;
    if (
      overlay.text !== ""
      && (recoverText || overlay.textItemId === undefined)
      && authoritativeText.length >= overlay.text.length
      && authoritativeText.endsWith(overlay.text)
      && (overlay.baseAssistantText === undefined || authoritativeText.length > overlay.baseAssistantText.length)
    ) {
      rebasedText = authoritativeText;
      recoverText = undefined;
    }
    if (
      overlay.thinking !== ""
      && (recoverThinking || overlay.thinkingItemId === undefined)
      && authoritativeThinking.length >= overlay.thinking.length
      && authoritativeThinking.endsWith(overlay.thinking)
      && (overlay.baseAssistantThinking === undefined || authoritativeThinking.length > overlay.baseAssistantThinking.length)
    ) {
      rebasedThinking = authoritativeThinking;
      recoverThinking = undefined;
    }
    if (rebasedText !== overlay.text || rebasedThinking !== overlay.thinking
        || recoverText !== overlay.recoverText || recoverThinking !== overlay.recoverThinking) {
      return { ...overlay, text: rebasedText, thinking: rebasedThinking, recoverText, recoverThinking };
    }
  }

  return overlay;
}

/**
 * Merges a live WebSocket delta overlay into the displayed tail without touching history:
 * - Extends an already-running trailing assistant turn in place when one exists.
 * - Appends a synthetic live assistant turn when the authoritative transcript has not yet created it
 *   (or when the last turn in the transcript is the previous completed answer).
 */
export function mergeLiveStreamTail(
  last: ConversationTurn | undefined,
  overlay: LiveStreamOverlay | null,
  finishedBeforeSend: ConversationTurn | null,
): { readonly turn: ConversationTurn | undefined; readonly syntheticAssistant: boolean } {
  if (overlay === null) return { turn: last, syntheticAssistant: false };
  const streamedText = overlay.recoverText ? "" : overlay.text;
  const streamedThinking = overlay.recoverThinking ? "" : overlay.thinking;
  if (streamedText === "" && streamedThinking === "") return { turn: last, syntheticAssistant: false };
  if (last?.role === "assistant" && last !== finishedBeforeSend && !endedOnAnswer(last)
    && recordedBeforeTool(last, overlay)) return { turn: last, syntheticAssistant: false };

  const extendExisting = last !== undefined
    && last.role === "assistant"
    && last !== finishedBeforeSend
    && !endedOnAnswer(last);

  if (!extendExisting) {
    const parts: ConversationPart[] = [];
    if (streamedThinking !== "") parts.push({ kind: "thinking", text: streamedThinking });
    if (streamedText !== "") parts.push({ kind: "text", text: streamedText });
    return {
      turn: { role: "assistant", ts: null, parts },
      syntheticAssistant: true,
    };
  }

  const parts: ConversationPart[] = [...last.parts];
  let changed = false;

  if (streamedThinking !== "") {
    const tail = parts.at(-1);
    if (tail?.kind === "thinking") {
      if (streamedThinking.length > tail.text.length && streamedThinking.startsWith(tail.text)) {
        parts[parts.length - 1] = { ...tail, text: streamedThinking };
        changed = true;
      } else if (!textCovers(tail.text, streamedThinking) && overlay.thinkingItemId !== undefined) {
        parts.push({ kind: "thinking", text: streamedThinking });
        changed = true;
      }
    } else if (streamedText === "" && !textCovers(assistantTailText(last, "thinking"), streamedThinking)) {
      parts.push({ kind: "thinking", text: streamedThinking });
      changed = true;
    }
  }

  if (streamedText !== "") {
    const tail = parts.at(-1);
    if (tail?.kind === "text" && overlay.preview === undefined) {
      if (streamedText.length > tail.text.length && streamedText.startsWith(tail.text)) {
        parts[parts.length - 1] = { ...tail, text: streamedText };
        changed = true;
      } else if (!textCovers(tail.text, streamedText) && overlay.textItemId !== undefined) {
        parts.push({ kind: "text", text: streamedText });
        changed = true;
      }
    } else {
      parts.push({ kind: "text", text: streamedText });
      changed = true;
    }
  }

  return { turn: changed ? { ...last, parts } : last, syntheticAssistant: false };
}
