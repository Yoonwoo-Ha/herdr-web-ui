/** The demo's /ws: the session, the terminal attach and its shell, and chat submits. */
import { isAgentAtRest } from "../../../../packages/protocol/agent-status.ts";
import { sessionBinding } from "../../../../packages/protocol/live-session.ts";
import { NO_AGENT_MESSAGE } from "../../../../packages/protocol/submit-outcome.ts";
import type { PendingMessage, ServerMessage } from "../../../../packages/protocol/protocol.ts";
import { insertTextProblem } from "../../../../packages/protocol/terminal-insert.ts";
import { DemoHistory } from "./history.ts";
import { screenAgent, screenFrame } from "./agentScreens.ts";
import terminalFixture from "./fixtures/terminal.json";
import { sockets, readSnapshot, local, paneOf, demoGrid, chats, heldCopyResends, heldReceipts, HELD_RECEIPT_MS, keyOfPane, terminalGrids, histories, redrawHistory, agentOf, MAX_FRAME_GAP_MS } from "./state.ts";
import { closeClaudePanel, closeAgentScreen, now, submitToChat, firstMessages, publishFirstMessage, deliverFirstMessage, promptOpen, drawAgentScreen, screenOf, firstRequesters, FIRST_MESSAGE_UNATTENDED } from "./turns.ts";
import { connectionLost } from "./pcRoutes.ts";

let nextPending = 1;
let nextConnection = 1;

function matchesTarget(paneId: string, target: unknown): boolean {
  const pane = paneOf(paneId);
  return !!pane && typeof target === "string" && sessionBinding(pane, local.snapshot?.herdr_lifetime) === target;
}

const PROMPT_TEXT = "\x1b[38;5;214mrelease\x1b[0m $ ";
const NOTICE_LINES = [
  "This is the demo.",
  "",
  "In the real app this view is the agent's own TUI,",
  "live through herdr terminal attach and shared with",
  "the herdr TUI on the PC. Switch back to Chat above.",
];
const NOTICE_BOX = (() => {
  const width = Math.max(...NOTICE_LINES.map((line) => line.length)) + 4;
  return [`┌${"─".repeat(width)}┐`, ...NOTICE_LINES.map((line) => `│  ${line.padEnd(width - 4)}  │`), `└${"─".repeat(width)}┘`];
})();
const NOTICE = (() => {
  const width = Math.max(...NOTICE_LINES.map((line) => line.length)) + 4;
  const amber = (text: string) => `\x1b[38;5;214m${text}\x1b[0m`;
  const rows = NOTICE_LINES.map((line) => `${amber("│")}  ${line.padEnd(width - 4)}  ${amber("│")}`);
  return ["\x1b[2J\x1b[H", amber(`┌${"─".repeat(width)}┐`), ...rows, amber(`└${"─".repeat(width)}┘`)].join("\r\n") + "\r\n";
})();

/**
 * The server hands the chord to herdr, which encodes it for the pane's program; the demo has only
 * this shell, so it takes what a plain terminal would send and the shell can use: Enter, Backspace,
 * a character, Shift's capital and Ctrl's control code (^C).
 */
const CHORD_KEYS = new Map([["enter", "\r"], ["backspace", "\x7f"], ["tab", "\t"], ["esc", "\x1b"], ["space", " "], ["plus", "+"]]);
function chordText(chord: string): string {
  const parts = chord.split("+");
  const name = parts.pop() ?? "";
  const held = new Set(parts.map((part) => part.toLowerCase()));
  const key = CHORD_KEYS.get(name.toLowerCase()) ?? ([...name].length === 1 ? name : "");
  if (key === "" || held.has("alt")) return "";
  if (held.has("ctrl") && /^[a-z]$/i.test(key)) return String.fromCharCode(key.toUpperCase().charCodeAt(0) & 0x1f);
  return held.has("shift") ? key.toUpperCase() : key;
}

const SHELL_COMMANDS: Record<string, string> = {
  "git status": "On branch main\r\nnothing to commit, working tree clean",
  "git log": "\x1b[33m*\x1b[0m \x1b[33mchore(release): 1.4.0 (HEAD -> main, tag: v1.4.0)\x1b[0m\r\n*   Merge branch feat/idempotency\r\n|\\  \r\n| * test(payments): concurrent retries\r\n| * feat(payments): replay the first response for a repeated key\r\n|/  \r\n* test: cover money helpers\r\n* feat: money helpers",
  "ls": "src  package.json",
  "ls src": "money.ts  money.test.ts",
  "bun test": "\x1b[1mbun test\x1b[0m v1.4.2\r\n\r\nsrc/money.test.ts:\r\n\x1b[32m✓\x1b[0m parses amounts to cents\r\n\x1b[32m✓\x1b[0m rounds half a cent\r\n\x1b[32m✓\x1b[0m formats cents\r\n\x1b[32m✓\x1b[0m formats zero\r\n\r\n\x1b[32m 4 pass\x1b[0m\r\n 0 fail\r\nRan 4 tests across 1 file. [28.00ms]",
  "pwd": "/tmp/herdr-demo/release",
  "whoami": "demo",
  "cat src/money.ts": "export const cents = (amount: string): number => Math.round(Number(amount) * 100);\r\nexport const format = (cents: number): string => (cents / 100).toFixed(2);",
};

export class DemoSocket extends EventTarget {
  readonly connection = `demo-connection-${nextConnection++}`;
  static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSING = 2; static readonly CLOSED = 3;
  readonly url: string;
  readyState = 0;
  binaryType = "blob";
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly attached = new Set<string>();
  /** whether this socket has the pane attached: the bridge's first message is told to, and typed through, such a socket */
  attachedTo(paneId: string): boolean { return this.attached.has(paneId); }
  private mode: "interact" | "observe" = "interact";
  /** Accepted messages belong to this live connection, never to a reconnect's empty queue. */
  private readonly pending = new Map<string, PendingMessage[]>();
  private readonly outcomes = new Map<string, { paneId: string; outcome: "sent" | "discarded" }>();
  private readonly requests = new Map<number, { signature: string; reply?: ServerMessage }>();
  private readonly conversationInterests = new Set<string>();
  private readonly lines = new Map<string, string>();

  constructor(url: string) {
    super();
    this.url = url;
    sockets.add(this);
    const opening = setTimeout(() => {
      this.timers.delete(opening);
      if (this.readyState !== 0 || connectionLost) return;
      this.readyState = 1;
      const open = new Event("open");
      this.onopen?.(open);
      this.dispatchEvent(open);
      this.push({ type: "snapshot", snapshot: readSnapshot(local)!, features: ["submit", "pending-input", "pending-hold", "secret-input", "input-ready", "conversation-watch", "ping", "terminal-insert", "agent-only", "session-target", "pending-target", "conversation-search"], connection: this.connection });
    }, 20);
    this.timers.add(opening);
  }

  private later(fn: () => void, ms: number): void {
    const timer = setTimeout(() => { this.timers.delete(timer); if (this.readyState === 1) fn(); }, ms);
    this.timers.add(timer);
  }

  push(message: ServerMessage): void {
    if (this.readyState !== 1) return;
    if ((message.type === "conversation-changed" || message.type === "conversation-delta")
      && (!this.attached.has(message.pane_id) || !this.conversationInterests.has(message.pane_id))) return;
    if (message.type === "pty-exit") {
      this.attached.delete(message.pane_id);
      this.conversationInterests.delete(message.pane_id);
    }
    if (message.type === "session-changed") {
      for (const paneId of this.attached) {
        if (!paneOf(paneId)) {
          this.attached.delete(paneId);
          this.conversationInterests.delete(paneId);
        }
      }
    }
    const event = new MessageEvent("message", { data: JSON.stringify(message) });
    this.onmessage?.(event);
    this.dispatchEvent(event);
  }

  send(raw: string): void {
    if (this.readyState !== 1) return;
    let message: { type: string; pane_id?: string; cols?: number; rows?: number; text?: string; payload?: string; keys?: string[]; id?: number; mode?: string; typed?: unknown; delivery?: unknown; clear_draft?: unknown; send_anyway?: unknown; resend_id?: unknown; resend_generation?: unknown; agent_only?: unknown; expected_target?: unknown; pending_target?: unknown; pending_id?: string; action?: unknown; enabled?: boolean; stop?: unknown; keep_size?: boolean };
    try { message = JSON.parse(raw); } catch { return; }
    if ((message.type === "submit" || message.type === "pending-action") && Number.isSafeInteger(message.id)) {
      const signature = JSON.stringify({ type: message.type, pane_id: message.pane_id, text: message.text, payload: message.payload, typed: message.typed, delivery: message.delivery, clear_draft: message.clear_draft, send_anyway: message.send_anyway, resend_id: message.resend_id, resend_generation: message.resend_generation, agent_only: message.agent_only, expected_target: message.expected_target, pending_target: message.pending_target, pending_id: message.pending_id, action: message.action });
      const previous = this.requests.get(message.id!);
      if (previous) {
        if (previous.signature !== signature) {
          if (message.type === "submit") this.push({ type: "submit-result", id: message.id!, pane_id: message.pane_id ?? "", ok: false, code: "invalid_submit_id", message: "This submit ID already belongs to another message." });
          else this.push({ type: "pending-result", id: message.id!, pane_id: message.pane_id ?? "", pending_id: message.pending_id ?? "", ok: false, code: "invalid_pending_action", message: "This request ID already belongs to another action." });
        }
        else if (previous.reply) {
          const reply = previous.reply;
          if (reply.type === "submit-result" && reply.pending) {
            const pendingId = reply.pending.id;
            const pending = this.pending.get(reply.pane_id)?.find((item) => item.id === pendingId);
            if (pending) this.push({ ...reply, pending: structuredClone(pending) });
            else this.push({ type: "submit-result", id: reply.id, pane_id: reply.pane_id, ok: true });
          } else {
            if (reply.type === "pending-result" && reply.ok) {
              const receipt = this.outcomes.get(reply.pending_id);
              if (receipt?.paneId === reply.pane_id) this.publishPending(receipt.paneId, [{ id: reply.pending_id, outcome: receipt.outcome }]);
            }
            this.push(reply);
          }
        }
        return;
      }
      this.requests.set(message.id!, { signature });
      if (this.requests.size > 128) this.requests.delete(this.requests.keys().next().value!);
    }
    switch (message.type) {
      case "machine-events":
        break;
      case "role":
        this.mode = message.mode === "observe" ? "observe" : "interact";
        if (this.mode === "observe") this.holdPending(undefined, "read_only", "This connection now only watches. Pending messages will not be sent automatically.");
        this.push({ type: "role-ack", mode: this.mode });
        break;
      case "presence":
        break;
      case "ping":
        if (Number.isSafeInteger(message.id)) this.push({ type: "pong", id: message.id! });
        break;
      case "attach":
        if (message.pane_id) {
          // keep_size (the chat lens) and an observer leave the shared grid alone and learn it instead
          const keepsSize = message.keep_size === true || this.mode === "observe";
          if (!keepsSize) this.resizeGrid(message.pane_id, message.cols, message.rows);
          this.attach(message.pane_id);
          const grid = demoGrid(message.pane_id);
          if (keepsSize && this.attached.has(message.pane_id)) this.push({ type: "pane-geometry", pane_id: message.pane_id, ...grid });
        }
        break;
      case "resize":
        if (message.pane_id && this.attached.has(message.pane_id) && this.mode === "interact") this.resizeGrid(message.pane_id, message.cols, message.rows);
        break;
      case "release-size":
        break;
      case "take-over":
        this.push({ type: "error", code: "unsupported", message: "The demo has no competing terminal attachments.", pane_id: message.pane_id });
        break;
      case "watch": if (message.pane_id) this.push({ type: "watch-end", pane_id: message.pane_id }); break;
      case "unwatch": break;
      case "detach":
        if (message.pane_id) {
          this.attached.delete(message.pane_id);
          this.holdPending(message.pane_id, "not_attached", "This pane was detached. Pending messages will not be sent automatically.");
          this.holdAsked(message.pane_id);
          this.conversationInterests.delete(message.pane_id);
        }
        break;
      case "conversation-watch":
        if (typeof message.pane_id !== "string" || message.pane_id.trim() === "" || typeof message.enabled !== "boolean") {
          this.push({ type: "error", code: "invalid_conversation_watch", message: "pane_id must be a nonempty string and enabled must be a boolean" });
        } else if (message.enabled) {
          if (!this.attached.has(message.pane_id)) {
            this.push({ type: "error", code: "not_attached", message: "conversation interest requires an attached pane", pane_id: message.pane_id });
          } else {
            this.conversationInterests.add(message.pane_id);
          }
        } else {
          this.conversationInterests.delete(message.pane_id);
        }
        break;
      case "input":
        if (message.pane_id && message.text !== undefined) {
          if (this.mode === "interact") { closeClaudePanel(message.pane_id, message.text); closeAgentScreen(message.pane_id, message.text); }
          this.typed(message.pane_id, message.text);
        }
        break;
      case "keys": if (message.pane_id) for (const key of message.keys ?? []) this.typed(message.pane_id, chordText(key)); break;
      case "secret":
        if (message.id !== undefined && message.pane_id) this.push({ type: "secret-result", id: message.id, pane_id: message.pane_id, ok: false, code: "prompt_changed" });
        break;
      case "insert": {
        if (!Number.isSafeInteger(message.id) || typeof message.pane_id !== "string" || !message.pane_id) {
          this.push({ type: "error", code: "invalid_insert", message: "id must be an integer and pane_id a string" });
          break;
        }
        const answer = (ok: boolean, code?: string, text?: string) => this.push({ type: "insert-result", id: message.id!, pane_id: message.pane_id!, ok, ...(code ? { code, message: text } : {}) });
        const problem = insertTextProblem(message.text);
        if (problem) { answer(false, problem.code, problem.message); break; }
        if (this.mode === "observe") { answer(false, "read_only", "this connection is in observe mode"); break; }
        if (!this.attached.has(message.pane_id)) { answer(false, "not_attached", "This connection has no terminal attached for the pane; nothing was typed"); break; }
        const target = paneOf(message.pane_id);
        if (!target || target.agent || chats.has(message.pane_id)) { answer(false, "input_not_ready", "The demo agent's terminal takes no inserted text; nothing was typed"); break; }
        this.typed(message.pane_id, message.text!);
        answer(true);
        break;
      }
      case "submit":
        if (!Number.isSafeInteger(message.id) || !message.pane_id || typeof message.text !== "string" || typeof message.payload !== "string") {
          this.push({ type: "error", code: "invalid_submit", message: "id, pane_id, text and payload are required." });
          break;
        }
        if (message.pane_id && message.text !== undefined && message.id !== undefined) {
          if (message.resend_id !== undefined && message.send_anyway !== undefined) {
            this.completeRequest({ type: "submit-result", id: message.id, pane_id: message.pane_id, ok: false, code: "invalid_delivery", message: "Use a held-copy resend id only for an immediate chat message" });
            break;
          }
          const queued = message.delivery === "queue" || message.delivery === "hold";
          if ((message.expected_target !== undefined && !matchesTarget(message.pane_id, message.expected_target))
            || (message.pending_target !== undefined && !matchesTarget(message.pane_id, message.pending_target))) {
            this.completeRequest({ type: "submit-result", id: message.id, pane_id: message.pane_id, ok: false,
              code: "pending_target_changed", message: "The selected demo conversation changed." });
            break;
          }
          for (const [key, receipt] of heldCopyResends) if (Date.now() - receipt.at >= 60_000) heldCopyResends.delete(key);
          const text = message.text.replace(/[\r\n]+$/, "").replace(/\r\n?/g, "\n");
          // an immediate submit's framing, as the bridge checks it (apps/host/core/composer.ts submitFraming):
          // before a held-copy receipt is replayed or reserved, so a refusal never claims its resend id
          const body = text.replace(/\n/g, "\r");
          const framingLimit = message.typed === true ? 32_768 : 20_000;
          const badFraming = !queued && (text.length > framingLimit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text)
            || (message.payload !== body && message.payload !== `\u001b[200~${body}\u001b[201~`));
          const resendKey = message.resend_id === undefined ? null : JSON.stringify([message.pane_id, message.resend_id, message.resend_generation ?? 0]);
          if (typeof message.resend_id === "string") heldReceipts.delete(message.resend_id);
          const previous = resendKey === null || badFraming ? undefined : heldCopyResends.get(resendKey);
          if (previous && this.mode !== "observe" && message.clear_draft === undefined) {
            this.push(previous.text === text ? { ...previous.reply, id: message.id }
              : { type: "submit-result", id: message.id, pane_id: message.pane_id, ok: false, code: "invalid_submit_id", message: "This resend id already belongs to another message." });
            break;
          }
          let code: string | null = null;
          if ((message.delivery !== undefined && message.delivery !== "immediate" && !queued) || (queued && message.typed !== undefined && message.typed !== false)) code = "invalid_delivery";
          else if (message.clear_draft !== undefined && (typeof message.clear_draft !== "string" || !message.clear_draft
            || queued || (message.typed !== undefined && message.typed !== false))) code = "invalid_delivery";
          else if (message.send_anyway !== undefined && (message.send_anyway !== true || queued || message.clear_draft !== undefined
            || (message.typed !== undefined && message.typed !== false))) code = "invalid_delivery";
          else if (message.agent_only !== undefined && (message.agent_only !== true || message.typed === true)) code = "invalid_delivery";
          else if (this.mode === "observe") code = "read_only";
          // a message for an agent alone (#511), as the bridge refuses it: nothing typed where no agent is
          else if (message.agent_only === true && !paneOf(message.pane_id)?.agent) code = "agent_not_ready";
          else if (message.clear_draft !== undefined || message.send_anyway !== undefined) code = "unsupported";
          else if (message.resend_id !== undefined && (typeof message.resend_id !== "string" || !message.resend_id || message.resend_id.length > 128 || queued || message.typed === true)) code = "invalid_delivery";
          else if (message.resend_generation !== undefined && (typeof message.resend_generation !== "number" || !Number.isSafeInteger(message.resend_generation) || message.resend_generation < 0 || message.resend_id === undefined)) code = "invalid_delivery";
          else if (resendKey !== null && heldCopyResends.size >= 256) code = "pending_limit";
          else if (queued && (text.trim().length === 0 || text.length > 20_000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text))) code = "invalid_submit_text";
          else if (badFraming) code = "invalid_submit_text";
          else if (queued) code = this.pendingTargetError(message.pane_id);
          if (code) {
            const framingRefused = badFraming && code === "invalid_submit_text";
            const reply: Extract<ServerMessage, { type: "submit-result" }> = { type: "submit-result", id: message.id, pane_id: message.pane_id, ok: false, code,
              message: framingRefused ? `A message must be at most ${framingLimit} characters, without terminal control characters or paste markers, and sent as the composer shapes it; nothing was typed` : code === "agent_not_ready" ? NO_AGENT_MESSAGE : "The demo agent cannot take this submission." };
            if (resendKey !== null && this.mode !== "observe" && code !== "pending_limit" && !framingRefused && !previous) heldCopyResends.set(resendKey, { text, reply, at: Date.now() });
            this.completeRequest(reply);
            break;
          }
          if (queued && (message.delivery === "hold" || paneOf(message.pane_id)?.agent_status === "working")) {
            const pending: PendingMessage = { id: `demo-pending-${nextPending++}`, request_id: message.id, text, state: message.delivery === "hold" ? "held" : "queued", created_at: now(), ...(message.agent_only === true ? { agent_only: true as const } : {}) };
            if (typeof message.pending_target === "string") pending.pending_target = message.pending_target;
            this.pending.set(message.pane_id, [...(this.pending.get(message.pane_id) ?? []), pending]);
            const reply: ServerMessage = { type: "submit-result", id: message.id, pane_id: message.pane_id, ok: true, pending: structuredClone(pending) };
            this.rememberRequest(reply);
            this.publishPending(message.pane_id);
            this.push(reply);
          } else {
            submitToChat(message.pane_id, text);
            const reply: Extract<ServerMessage, { type: "submit-result" }> = { type: "submit-result", id: message.id, pane_id: message.pane_id, ok: true };
            if (resendKey !== null) heldCopyResends.set(resendKey, { text, reply, at: Date.now() });
            this.rememberRequest(reply);
            this.push(queued ? { ...reply, typed_now: true } : reply);
          }
        }
        break;
      case "pending-action":
        if (message.id !== undefined && message.pane_id && message.pending_id) {
          const result = (ok: boolean, code?: string) => this.completeRequest({ type: "pending-result", id: message.id!, pane_id: message.pane_id!, pending_id: message.pending_id!, ok, ...(code ? { code, message: "The demo pending message was not changed." } : {}) });
          if (message.action !== "steer" && message.action !== "discard") { result(false, "invalid_pending_action"); break; }
          if (message.resend_generation !== undefined && (typeof message.resend_generation !== "number" || !Number.isSafeInteger(message.resend_generation) || message.resend_generation < 0)) {
            result(false, "invalid_pending_action"); break;
          }
          if (this.mode === "observe") { result(false, "read_only"); break; }
          const first = firstMessages.get(message.pane_id);
          if (first && first.id === message.pending_id && this.attached.has(message.pane_id)) {
            // the pane's first message is every attached socket's to discard or send now
            if (message.action === "discard") {
              firstMessages.delete(message.pane_id);
              publishFirstMessage(message.pane_id, [{ id: first.id, outcome: "discarded" }]);
              result(true);
            } else if (!isAgentAtRest(paneOf(message.pane_id)?.agent_status)) result(false, "agent_blocked");
            else result(deliverFirstMessage(message.pane_id, this));
            break;
          }
          const pending = this.pending.get(message.pane_id)?.find((item) => item.id === message.pending_id);
          if (!pending) {
            const receipt = this.outcomes.get(message.pending_id);
            if (receipt?.paneId === message.pane_id) {
              this.publishPending(message.pane_id, [{ id: message.pending_id, outcome: receipt.outcome }]);
              result(true);
            } else result(false, "pending_not_found");
            break;
          }
          if (pending.state === "sending") { result(false, "pending_busy"); break; }
          if (message.action === "discard") {
            this.removePending(message.pane_id, pending.id, "discarded");
            result(true);
          } else {
            const key = JSON.stringify([message.pane_id, pending.id, message.resend_generation ?? 0]);
            for (const [id, receipt] of heldCopyResends) if (Date.now() - receipt.at >= 60_000) heldCopyResends.delete(id);
            const previous = heldCopyResends.get(key);
            if (previous) {
              if (previous.text !== pending.text) { result(false, "invalid_submit_id"); break; }
              if (previous.reply.ok) this.removePending(message.pane_id, pending.id, "sent");
              result(previous.reply.ok, previous.reply.code);
              break;
            }
            if (heldCopyResends.size >= 256) { result(false, "pending_limit"); break; }
            const resendResult = (ok: boolean, code?: string) => {
              heldCopyResends.set(key, { text: pending.text, at: Date.now(), reply: {
                type: "submit-result", id: message.id!, pane_id: message.pane_id!, ok, ...(code ? { code } : {}),
              } });
              result(ok, code);
            };
            const code = this.pendingTargetError(message.pane_id);
            if (code) { resendResult(false, code); break; }
            if (pending.state === "uncertain") { result(false, "pending_uncertain"); break; }
            const sent = this.deliverPending(message.pane_id, pending);
            resendResult(sent, sent ? undefined : pending.error?.code ?? "pending_changed");
          }
        }
        break;
      default:
    }
  }

  private rememberRequest(message: Extract<ServerMessage, { type: "submit-result" | "pending-result" }>): void {
    const request = this.requests.get(message.id);
    if (request) request.reply = structuredClone(message);
  }

  private completeRequest(message: Extract<ServerMessage, { type: "submit-result" | "pending-result" }>): void {
    this.rememberRequest(message);
    this.push(message);
  }

  private publishPending(paneId: string, removed?: { id: string; outcome: "sent" | "discarded" }[]): void {
    this.push({ type: "pending-messages", pane_id: paneId, messages: this.pending.get(paneId) ?? [], ...(removed ? { removed } : {}) });
  }

  /** A lost claim never becomes input merely because this pane becomes ready again. */
  holdPending(paneId?: string, code = "disconnected", message = "The connection closed. Pending messages will not be sent automatically."): void {
    for (const [pane, pending] of this.pending) {
      if (paneId !== undefined && pane !== paneId) continue;
      for (const item of pending) if (item.state === "queued" || item.state === "sending") {
        item.state = "held";
        item.error = { code, message };
      }
      this.publishPending(pane);
    }
  }

  private keepHeldReceipts(): void {
    for (const [pane, pending] of this.pending) for (const item of pending) if (item.state === "held") heldReceipts.set(item.id, { paneId: pane, at: Date.now() });
  }

  private tellHeldReceipts(paneId: string): void {
    const now = Date.now();
    for (const [id, receipt] of heldReceipts) if (now - receipt.at >= HELD_RECEIPT_MS) heldReceipts.delete(id);
    const held = [...heldReceipts].filter(([, receipt]) => receipt.paneId === paneId);
    if (held.length === 0) return;
    this.push({ type: "pending-messages", pane_id: paneId, messages: [], held: held.map(([id]) => id),
      held_ms: Object.fromEntries(held.map(([id, receipt]) => [id, receipt.at + HELD_RECEIPT_MS - now])),
      held_until: Object.fromEntries(held.map(([id, receipt]) => [id, receipt.at + HELD_RECEIPT_MS])), server_time: now });
  }

  private pendingTargetError(paneId: string): string | null {
    if (this.readyState !== 1) return "disconnected";
    if (this.mode === "observe") return "read_only";
    if (!this.attached.has(paneId)) return "not_attached";
    const pane = paneOf(paneId);
    if (!pane) return "pane_not_found";
    if (!(pane.agent ?? pane.agent_session?.agent)) return "agent_not_ready";
    if (keyOfPane.get(paneId) === "web" && promptOpen) return "agent_blocked";
    if (pane.agent_status === "blocked") return "agent_blocked";
    if (pane.agent_status !== "working" && !isAgentAtRest(pane.agent_status)) return "agent_not_ready";
    return null;
  }

  private removePending(paneId: string, pendingId: string, outcome: "sent" | "discarded"): void {
    this.pending.set(paneId, (this.pending.get(paneId) ?? []).filter((item) => item.id !== pendingId));
    this.outcomes.set(pendingId, { paneId, outcome });
    if (this.outcomes.size > 1024) this.outcomes.delete(this.outcomes.keys().next().value!);
    this.publishPending(paneId, [{ id: pendingId, outcome }]);
  }

  private deliverPending(paneId: string, pending: PendingMessage): boolean {
    pending.state = "sending";
    delete pending.error;
    this.publishPending(paneId);
    // A close, detach or role change can land in the sending notification itself.
    // Revalidate the same claim before the mock turn receives any of its text.
    if (pending.state !== "sending") return false;
    const code = pending.pending_target !== undefined && !matchesTarget(paneId, pending.pending_target)
      ? "pending_target_changed" : this.pendingTargetError(paneId);
    if (code !== null) {
      pending.state = "held";
      pending.error = { code, message: "The pane changed before delivery. This message will not be sent automatically." };
      this.publishPending(paneId);
      return false;
    }
    submitToChat(paneId, pending.text);
    this.removePending(paneId, pending.id, "sent");
    return true;
  }

  pendingOrder(paneId: string): number {
    const first = this.pending.get(paneId)?.find((item) => item.state === "queued");
    return first ? Number(first.id.split("-").at(-1)) : Infinity;
  }

  /** Only a live owner can drain one queued item at a real completion edge. */
  drainPending(paneId: string): boolean {
    if (this.pendingTargetError(paneId) !== null || !isAgentAtRest(paneOf(paneId)?.agent_status)) return false;
    const pending = this.pending.get(paneId)?.find((item) => item.state === "queued");
    return pending !== undefined && this.deliverPending(paneId, pending);
  }

  /** herdr's pane.clear: the screen goes blank with the cursor at home; what the program writes next shows again */
  clearScreen(paneId: string): void {
    if (this.attached.has(paneId)) this.push({ type: "pty-data", pane_id: paneId, data: "\x1b[2J\x1b[H" });
  }

  private resizeGrid(paneId: string, cols: number | undefined, rows: number | undefined): void {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols! < 2 || rows! < 1 || cols! > 1000 || rows! > 1000) return;
    const before = terminalGrids.get(paneId);
    terminalGrids.set(paneId, { cols: cols!, rows: rows! });
    if (before?.cols !== cols || before?.rows !== rows) {
      for (const socket of sockets) if (socket === this || socket.attached.has(paneId)) socket.push({ type: "pane-geometry", pane_id: paneId, cols: cols!, rows: rows! });
    }
    if (histories.get(paneId)?.resize(cols!, rows!)) redrawHistory(paneId);
    // like herdr: its own frame of the pane for the new grid first (the screen it holds, reflowed),
    // then the agent's redraw; the browser takes no screen change from the first (apps/web/src/lib/inputRow.ts FrameGate)
    else if (before?.cols !== cols || before?.rows !== rows) { drawAgentScreen(paneId); drawAgentScreen(paneId); }
  }

  drawScreen(paneId: string, replay = false): void {
    const agent = screenAgent(agentOf(paneId));
    if (agent === null || !this.attached.has(paneId) || histories.has(paneId)) return;
    const grid = demoGrid(paneId);
    const screen = screenOf(paneId);
    this.push({ type: "pty-data", pane_id: paneId, data: screenFrame(agent, NOTICE_BOX, screen.printed, screen.open, grid.cols, grid.rows), ...(replay ? { replay: true as const } : {}) });
  }

  renderHistory(paneId: string, replay = false): void {
    const history = histories.get(paneId);
    if (history && this.attached.has(paneId)) this.push({ type: "pty-data", pane_id: paneId, data: history.render(), ...(replay ? { replay: true as const } : {}) });
  }

  /** The first messages this socket asked for, in `paneId` or every pane, that have not gone: held for an explicit send, as the bridge holds them when their page leaves. */
  private holdAsked(paneId?: string): void {
    for (const [pane, requester] of firstRequesters) {
      const first = firstMessages.get(pane);
      if (requester !== this.connection || (paneId !== undefined && pane !== paneId) || first?.state !== "queued") continue;
      first.state = "held"; first.error = { ...FIRST_MESSAGE_UNATTENDED };
      firstRequesters.delete(pane);
      publishFirstMessage(pane);
    }
  }

  private attach(paneId: string): void {
    const pane = paneOf(paneId);
    if (!pane) {
      this.attached.delete(paneId);
      this.conversationInterests.delete(paneId);
      this.push({ type: "error", code: "pane_not_found", message: "no such pane", pane_id: paneId });
      return;
    }
    this.attached.add(paneId);
    if ([...heldReceipts.values()].some((receipt) => receipt.paneId === paneId)) this.later(() => { if (this.attached.has(paneId)) this.tellHeldReceipts(paneId); }, 0);
    this.publishPending(paneId);
    this.push({ type: "input-ready", pane_id: paneId });
    // On its own tick: an attach sent in the open handler is answered here before this socket's snapshot goes out,
    // and the client takes pending messages only after the snapshot, as a real bridge sends them
    this.later(() => {
      const first = firstMessages.get(paneId);
      if (!first || !this.attached.has(paneId)) return;
      this.push({ type: "pending-messages", pane_id: paneId, messages: [structuredClone(first)] });
      if (isAgentAtRest(paneOf(paneId)?.agent_status)) deliverFirstMessage(paneId);
    }, 0);
    const key = keyOfPane.get(paneId);
    if (histories.has(paneId)) { this.renderHistory(paneId, true); return; }
    if (key === "shell") {
      let at = 0;
      let previous = 0;
      for (const frame of terminalFixture.frames) {
        at += Math.min(MAX_FRAME_GAP_MS, frame.at - previous);
        previous = frame.at;
        this.later(() => { if (this.attached.has(paneId) && !histories.has(paneId)) this.push({ type: "pty-data", pane_id: paneId, data: frame.data }); }, at);
      }
      return;
    }
    if (pane && !pane.agent && !chats.has(paneId)) {
      this.later(() => { if (this.attached.has(paneId) && !histories.has(paneId)) this.push({ type: "pty-data", pane_id: paneId, data: "\x1b[2J\x1b[H" + PROMPT_TEXT, replay: true }); }, 60);
      return;
    }
    if (screenAgent(agentOf(paneId)) !== null) this.later(() => this.drawScreen(paneId, true), 60);
    else this.later(() => this.push({ type: "pty-data", pane_id: paneId, data: NOTICE, replay: true }), 60);
  }

  private typed(paneId: string, text: string): void {
    const pane = paneOf(paneId);
    if (!pane || pane.agent || chats.has(paneId) || this.mode === "observe") return;
    let history = histories.get(paneId);
    // The terminal sends SGR wheel reports once demo history has enabled mouse reporting.
    text = text.replace(/\x1b\[<(\d+);\d+;\d+[Mm]/g, (_report, value: string) => {
      const button = Number(value);
      if (history && (button & 64) !== 0) history.setOffset(history.offset + ((button & 1) === 0 ? 3 : -3));
      return "";
    });
    let line = this.lines.get(paneId) ?? "";
    let out = "";
    for (const ch of text) {
      if (ch === "\r" || ch === "\n") {
        const command = line.trim();
        line = "";
        if (command === "demo logs") {
          const grid = demoGrid(paneId);
          const revision = (history?.revision ?? 0) + 2;
          history = new DemoHistory(grid.cols, grid.rows);
          history.revision = revision;
          histories.set(paneId, history);
          out = "";
          continue;
        }
        const answer = command ? (SHELL_COMMANDS[command] ?? SHELL_COMMANDS[command.replace(/\s+--.*$/, "")] ?? (command.startsWith("git log") ? SHELL_COMMANDS["git log"] : `bash: ${command.split(" ")[0]}: command not found`)) : "";
        if (history) {
          history.append([...(answer ? answer.replace(/\x1b\[[0-9;]*m/g, "").split("\r\n") : []), "release $ "]);
        } else out += "\r\n" + (answer ? answer + "\r\n" : "") + PROMPT_TEXT;
      } else if (ch === "\x7f" || ch === "\b") {
        if (line.length > 0) { line = line.slice(0, -1); out += "\b \b"; history?.setPrompt("release $ " + line); }
      } else if (ch === "\x03") {
        line = ""; out += "^C\r\n" + PROMPT_TEXT;
        if (history) { history.setPrompt("release $ ^C"); history.append(["release $ "]); }
      } else if (ch >= " ") {
        line += ch; out += ch;
        history?.setPrompt("release $ " + line);
      }
    }
    this.lines.set(paneId, line);
    if (history) redrawHistory(paneId);
    else if (out) this.push({ type: "pty-data", pane_id: paneId, data: out });
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    this.holdPending();
    this.keepHeldReceipts();
    this.holdAsked();
    for (const timer of this.timers) clearTimeout(timer);
    sockets.delete(this);
    this.attached.clear();
    this.conversationInterests.clear();
    const event = new CloseEvent("close", { code, reason, wasClean: true });
    this.onclose?.(event);
    this.dispatchEvent(event);
  }
}
