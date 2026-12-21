import type { ClientMessage, ServerFeature, ServerMessage } from "./socket-frames.ts";

type SubmitFrame = Extract<ClientMessage, { type: "submit" }>;
type SubmitResult = Extract<ServerMessage, { type: "submit-result" }>;
type PendingMessages = Extract<ServerMessage, { type: "pending-messages" }>;
export type SubmitDelivery = NonNullable<SubmitFrame["delivery"]>;

// The host gives a submit 45s to start and two more 10s RPCs to finish.
export const SUBMIT_TIMEOUT_MS = 90_000;

/** Fixed explanations the SDK can show without forwarding an arbitrary host message. */
export const CODEX_BUSY_MESSAGE = "Codex is busy. Wait for the current turn to finish, then send again. Nothing was sent.";
const needsTerminal = (kind: string) =>
  `This ${kind} needs the Codex terminal, which cannot verify the selected conversation. Nothing was sent.`;
export const CODEX_TARGET_REFUSALS = {
  slash: needsTerminal("slash command"),
  shell: needsTerminal("shell command"),
  image: needsTerminal("image attachment"),
  mention: needsTerminal("file mention"),
  skill: needsTerminal("skill"),
  server: "Codex's server could not start a turn in the selected conversation. Terminal input cannot verify that target. Nothing was sent.",
} as const;

export const NATIVE_QUEUE_KEYS = {
  claude: ["Enter"], agy: ["Enter"], grok: ["Enter"],
  codex: ["Tab"], gemini: ["Tab"], hermes: ["Tab"],
  pi: ["alt+enter"], omp: ["ctrl+q"], copilot: ["ctrl+q"],
  opencode: ["ctrl+x", "Enter"],
} as const;
export type QueueAgent = keyof typeof NATIVE_QUEUE_KEYS;

export function isQueueAgent(agent: unknown): agent is QueueAgent {
  return typeof agent === "string" && Object.hasOwn(NATIVE_QUEUE_KEYS, agent);
}

/** These CLIs can show a running turn while herdr still reports idle. */
export function checkQueueEditor(agent: string | null): agent is "copilot" | "omp" | "hermes" {
  return agent === "copilot" || agent === "omp" || agent === "hermes";
}

/** Tab can accept an autocomplete candidate. Slash and shell commands can run immediately. */
export function canQueueText(agent: string | null, text: string, codexTextPaths = true): agent is QueueAgent {
  if (!isQueueAgent(agent) || /^\s*[!/]/u.test(text)) return false;
  if (agent === "codex") return isPlainCodexText(text, codexTextPaths);
  if (agent === "omp" && /^\s*(?:->|=>)/u.test(text)) return false;
  return agent === "claude" || !/(?:^|\s)[@$]/u.test(text);
}

/**
 * Codex parses commands at the front. Its slash parser exempts names containing another slash
 * (chat_composer/slash_input.rs). Mentions and skills can be inline. The TUI probes a pasted path
 * for an image, so keep possible path endings, including quoted names and paths containing spaces.
 */
export function codexTerminalRefusal(text: string): string | null {
  const value = text.trim();
  if (value.startsWith("!")) return CODEX_TARGET_REFUSALS.shell;
  if (/^\/[^/\s]*(?:\s|$)/u.test(value)) return CODEX_TARGET_REFUSALS.slash;
  if (/\.(?:a?png|jpe?g|jfif|gif|webp|bmp|ico|tiff?|heic|heif|svg)["']?$/iu.test(value)) return CODEX_TARGET_REFUSALS.image;
  if (/(?:^|\s)@/u.test(value)) return CODEX_TARGET_REFUSALS.mention;
  if (/(?:^|\s)\$/u.test(value)) return CODEX_TARGET_REFUSALS.skill;
  return null;
}

/** A page can pin only forms its connected host will accept on the thread-bound route. */
export function isPlainCodexText(text: string, codexTextPaths = true): boolean {
  if (!codexTextPaths && (/(?:^|\s)[!/]/u.test(text)
    || /\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|svg)(?![\p{L}\p{N}_])/iu.test(text))) return false;
  return codexTerminalRefusal(text) === null;
}

interface SubmitOptions {
  delivery?: SubmitDelivery | undefined;
  queueAgent?: QueueAgent | undefined;
  agentOnly?: boolean;
  expectedTarget?: string | undefined;
  pendingTarget?: string | undefined;
  typed?: boolean;
  payload?: string;
  clearDraft?: string | undefined;
  sendAnyway?: boolean;
  resendId?: string | undefined;
  generation?: number | undefined;
  commandKey?: string | undefined;
  withheld?: "send" | "take_back" | undefined;
}

export function submitFrame(id: number, paneId: string, text: string, options: SubmitOptions): SubmitFrame {
  return {
    type: "submit", id, pane_id: paneId, text,
    payload: options.payload ?? text.replace(/\r?\n/g, "\r"),
    ...(options.delivery !== undefined ? { delivery: options.delivery } : {}),
    ...(options.queueAgent ? { queue_agent: options.queueAgent } : {}),
    ...(options.agentOnly ? { agent_only: true } : {}),
    ...(options.expectedTarget !== undefined ? { expected_target: options.expectedTarget } : {}),
    ...(options.pendingTarget !== undefined ? { pending_target: options.pendingTarget } : {}),
    ...(options.typed ? { typed: true } : {}),
    ...(options.clearDraft !== undefined ? { clear_draft: options.clearDraft } : {}),
    ...(options.sendAnyway ? { send_anyway: true } : {}),
    ...(options.resendId !== undefined ? { resend_id: options.resendId, resend_generation: options.generation ?? 0 } : {}),
    ...(options.commandKey !== undefined ? { command_key: options.commandKey } : {}),
    ...(options.withheld !== undefined ? { withheld: options.withheld } : {}),
  };
}

export function missingSubmitFeature(
  features: ReadonlySet<ServerFeature>,
  options: Pick<SubmitOptions, "delivery" | "agentOnly" | "expectedTarget" | "pendingTarget">,
  requireReady = false,
): ServerFeature | undefined {
  if (!features.has("submit")) return "submit";
  if (options.agentOnly && !features.has("agent-only")) return "agent-only";
  if (options.expectedTarget !== undefined && !features.has("session-target")) return "session-target";
  if (options.pendingTarget !== undefined && !features.has("pending-target")) return "pending-target";
  if (options.delivery === "queue" && !features.has("pending-input")) return "pending-input";
  if (options.delivery === "hold" && !features.has("pending-hold")) return "pending-hold";
  if (requireReady && !features.has("input-ready")) return "input-ready";
  return undefined;
}

/** Only a known older bridge can signal readiness by sending terminal output. */
export function inputReady(
  frame: Extract<ServerMessage, { type: "input-ready" | "pty-data" }>,
  features?: ReadonlySet<ServerFeature>,
): boolean {
  if (frame.type === "pty-data") return features !== undefined && !features.has("input-ready");
  return frame.ready === undefined || frame.ready === true;
}

interface Request {
  type: ClientMessage["type"];
  paneId: string;
  queued?: boolean;
}

/** Look up requests on this connection only. A live queue row confirms acceptance of a
 * queue or hold request. An empty list says nothing about delivery of earlier rows. */
export function submitReceipts(
  frame: SubmitResult | PendingMessages,
  lookup: (id: number) => Request | undefined,
): SubmitResult[] {
  if (frame.type === "submit-result") {
    const request = lookup(frame.id);
    if (request?.type !== "submit" || request.paneId !== frame.pane_id || typeof frame.ok !== "boolean") return [];
    // A command replay can carry a copy from a previous connection with its original request id.
    if (frame.replayed !== true && frame.pending?.request_id !== undefined && frame.pending.request_id !== frame.id) return [];
    return [frame];
  }
  if (!Array.isArray(frame.messages)) return [];
  const receipts: SubmitResult[] = [];
  for (const pending of frame.messages) {
    if (!pending?.id || pending.state === "uncertain") continue;
    const request = lookup(pending.request_id);
    if (request?.type !== "submit" || !request.queued || request.paneId !== frame.pane_id) continue;
    receipts.push({ type: "submit-result", id: pending.request_id, pane_id: frame.pane_id, ok: true, pending });
  }
  return receipts;
}
