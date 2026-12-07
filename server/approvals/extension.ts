/**
 * What the adapters of pi's line of agents (pi, server/approvals/pi.ts; OmO, server/approvals/omo.ts) share: their
 * hook is an extension Ovis writes for the launch (0600, in the hub's own folder) and adds with `-e <file>`, which loads
 * it for that run only, next to whatever the user installed; nothing of theirs is edited.
 *
 * The extension asks through the same relay as Claude's hook (`ovis-server approval-hook`, server/approvals/relay.ts),
 * one run per request with the request on its stdin, while the agent's own dialog for the request stays on the screen,
 * and whichever answers first wins. The dialog answered in the terminal ends the relay, which releases the held request
 * at once. A relay that gave no answer at all (it could not start, or found no hub) is run again a few times; a hub
 * that gives no decision (it does not take the request, or released it) is not asked again. A restarted Ovis knows no
 * earlier launch's key, so it answers no request of an agent started before it: that dialog is answered in the terminal,
 * or by its card's keys, as one of an agent Ovis did not start.
 *
 * The hub's events and answers are this file's own: `{ tool: "bash", command, description }` and `{ decision }`.
 */
import { settingsFile } from "../claude-settings-file.ts";
import type { ConversationDeltaEvent } from "../conversation-delta.ts";
import type { PaneContext } from "../../shared/protocol.ts";
import type { ApprovalAdapter, ApprovalDecision, ApprovalRequest, TurnEvent } from "./hub.ts";

/** Maximum UTF-8 bytes accepted in a single streamed delta chunk. */
const DELTA_CHUNK_MAX = 65_536;
/** Maximum length of a streamed item identifier. */
const DELTA_ITEM_ID_MAX = 128;

/** The options of the dialogs these extensions answer that are a decision; any other goes to the dialog as its keys. */
export const ALLOW_LABEL = "Allow once";
export const DENY_LABEL = "Deny";

/** How long the extension waits before running a relay that gave no answer again, attempt by attempt. */
export const RELAY_RETRY_MS = [250, 500, 1_000, 2_000, 4_000, 4_000, 4_000];

/**
 * `ask(event, signal)` in the extension: the hub's decision, "allow" or "deny", or null for none, after which the
 * agent's own dialog stands. Plain JavaScript, run by the agent: it may use only what the file imports.
 */
const ASK = `
const RETRY_MS = ${JSON.stringify(RELAY_RETRY_MS)};

function relayOnce(event, signal) {
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    const finish = (decision) => {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", stop);
      resolve(decision);
    };
    const child = spawn(HOOK.command, HOOK.args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const stop = () => child.kill();
    signal.addEventListener("abort", stop, { once: true });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stdin.on("error", () => {});
    // no answer at all (undefined) is a failure, and the relay is run again; {"decision":null} is the hub's own
    child.on("error", () => finish(undefined));
    child.on("close", () => {
      let answer;
      try { answer = JSON.parse(out); } catch { return finish(undefined); }
      const decision = answer?.decision;
      finish(decision === "allow" || decision === "deny" || decision === null ? decision : undefined);
    });
    child.stdin.end(JSON.stringify(event));
  });
}

const pause = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

async function ask(event, signal) {
  for (let attempt = 0; attempt <= RETRY_MS.length && !signal.aborted; attempt++) {
    if (attempt > 0) await pause(RETRY_MS[attempt - 1], signal);
    if (signal.aborted) break;
    const decision = await relayOnce(event, signal);
    if (decision !== undefined) return decision;
  }
  return null;
}

/** The hub's decision, or a promise that never settles where it gives none: the dialog's answer is then the only one. */
const hubDecision = (event, signal) => ask(event, signal).then((decision) => decision ?? new Promise(() => {}));

let telling = Promise.resolve();

/**
 * Tells the hub what asks nothing (a run of the agent's began or ended): one relay run, its answer not read, each after
 * the one told before it, so that the hub hears them in their order. One that fails, or takes longer than TELL_MS, is not
 * told again; nor does one keep the agent from exiting.
 */
const TELL_MS = 5000;
function tell(event) {
  telling = telling.then(() => new Promise((resolve) => {
    const child = spawn(HOOK.command, HOOK.args, { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
    const timer = setTimeout(() => child.kill(), TELL_MS);
    timer.unref?.();
    child.unref();
    const done = () => { clearTimeout(timer); resolve(); };
    child.on("error", done);
    child.on("close", done);
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(event));
  }));
}

/**
 * The live session knows both the used tokens and the current model's window. OmO can know the window but not the
 * used tokens after compacting: tell that as unknown, not zero, so an earlier exact sample stops taking precedence.
 */
function tellContext(_event, ctx) {
  if (typeof ctx?.getContextUsage !== "function") return;
  let usage;
  try { usage = ctx.getContextUsage(); } catch { return; }
  tell({ contextUsage: usage?.tokens == null ? null : { used: usage.tokens, window: usage.contextWindow } });
}

/**
 * Registers multiple local handlers per extension event name behind a single pi.on(name, ...) call,
 * isolating each handler's exceptions so context/delta/approval hooks cannot break one another.
 */
function createListener(pi) {
  const byEvent = new Map();
  return (name, handler) => {
    let list = byEvent.get(name);
    if (list === undefined) {
      list = [];
      byEvent.set(name, list);
      pi.on(name, (event, ctx) => {
        for (const fn of list) {
          try { fn(event, ctx); } catch {}
        }
      });
    }
    list.push(handler);
  };
}

function hookOption(name) {
  const at = HOOK.args.indexOf(name);
  return at >= 0 && typeof HOOK.args[at + 1] === "string" && HOOK.args[at + 1] !== "" ? HOOK.args[at + 1] : null;
}

const STREAM_SOCKET = hookOption("--socket");
const STREAM_LAUNCH_FILE = hookOption("--launch-file");
const STREAM_COALESCE_MS = 25;
const STREAM_MAX_BYTES = 16_384;
const STREAM_HIGH_WATER = 65_536;
const STREAM_IDLE_MS = 15_000;
const STREAM_HEALTHY_MS = 1_000;
const STREAM_REUSED_CONFIRM_MS = 15;
const STREAM_CHUNK_UNITS = 12_000;
const STREAM_BACKOFF_MS = [250, 1000, 3000, 5000];

/**
 * Streams live assistant text/thinking deltas directly over a persistent sealed connection to the approval hub,
 * avoiding per-token process spawns. Never keeps the agent process alive on exit and drops silently on failure.
 */
function attachDeltaStream(on, isMain) {
  if (STREAM_SOCKET === null || STREAM_LAUNCH_FILE === null) return;
  let activeConn = null;
  let idleTimer = null;
  let flushTimer = null;
  let backoffIndex = 0;
  let nextConnectAt = 0;
  let msgSeq = 0;
  let activeMsg = false;
  let settlingTurn = false;
  let messageBroken = false;
  let trackReused = false;
  let lastTextIndex = null;
  let lastThinkingIndex = null;
  let pending = null;
  let lastFlushAt = 0;

  const clearIdle = () => {
    if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null; }
  };
  const clearFlush = () => {
    if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
  };
  const noteFailure = () => {
    const wait = STREAM_BACKOFF_MS[Math.min(backoffIndex, STREAM_BACKOFF_MS.length - 1)];
    backoffIndex += 1;
    nextConnectAt = Date.now() + wait;
  };
  const loadCreds = () => {
    try {
      const key = readFileSync(STREAM_LAUNCH_FILE, "utf8");
      if (key === "") return null;
      return {
        digest: createHash("sha256").update(key).digest("hex"),
        sealKey: createHmac("sha256", key).update("ovis approvals seal").digest(),
      };
    } catch {
      return null;
    }
  };
  const closeSocket = () => {
    clearIdle();
    const conn = activeConn;
    activeConn = null;
    if (conn === null) return;
    if (conn.confirmTimer !== null) { clearTimeout(conn.confirmTimer); conn.confirmTimer = null; }
    conn.selfClosed = true;
    conn.reusedWrites = [];
    if (conn.connected && Date.now() - conn.openedAt >= STREAM_HEALTHY_MS) {
      backoffIndex = 0;
      nextConnectAt = 0;
    }
    if (!conn.sock.destroyed) conn.sock.end();
  };
  const scheduleIdle = () => {
    clearIdle();
    if (activeConn === null || activeConn.sock.destroyed) return;
    idleTimer = setTimeout(() => { idleTimer = null; closeSocket(); }, STREAM_IDLE_MS);
    idleTimer.unref?.();
  };
  const sealEnvelope = (activeCreds, payload) => {
    const nonce = randomBytes(16).toString("hex");
    const pid = Number.isSafeInteger(process.pid) && process.pid > 0 ? process.pid : undefined;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", activeCreds.sealKey, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(JSON.stringify(pid === undefined ? ["request", nonce] : ["request", nonce, pid])));
    const body = Buffer.concat([cipher.update(JSON.stringify({ conversationDelta: payload }), "utf8"), cipher.final()]);
    const sealed = Buffer.concat([iv, body, cipher.getAuthTag()]).toString("base64");
    return JSON.stringify(pid === undefined
      ? { launch: activeCreds.digest, nonce, sealed }
      : { launch: activeCreds.digest, nonce, pid, sealed }) + "\\n";
  };
  const ensureConn = (bypassBackoff = false) => {
    if (activeConn !== null && !activeConn.sock.destroyed) return { conn: activeConn, fresh: false };
    if (!bypassBackoff && Date.now() < nextConnectAt) return null;
    const loaded = loadCreds();
    if (loaded === null) { noteFailure(); return null; }
    let sock;
    try {
      sock = connect(STREAM_SOCKET);
    } catch {
      noteFailure();
      return null;
    }
    sock.unref?.();
    sock.resume();
    const conn = {
      sock,
      creds: loaded,
      openedAt: Date.now(),
      connected: false,
      selfClosed: false,
      reusedWrites: [],
      reusedOverflow: false,
      retriedReused: false,
      confirmTimer: null,
    };
    activeConn = conn;
    sock.on("connect", () => { conn.connected = true; });
    const drop = () => {
      if (activeConn !== conn) return;
      activeConn = null;
      clearIdle();
      if (conn.confirmTimer !== null) { clearTimeout(conn.confirmTimer); conn.confirmTimer = null; }
      // If an idle socket closed right as a new message started (e.g. across a server restart
      // before EOF was polled), reopen once and replay the first buffered frame(s) unless the
      // burst overflowed the replay buffer (which must not send a truncated prefix).
      if (!conn.selfClosed && !conn.reusedOverflow && conn.reusedWrites.length > 0 && !conn.retriedReused) {
        const replay = conn.reusedWrites;
        conn.reusedWrites = [];
        const reopened = ensureConn(true);
        if (reopened !== null) {
          reopened.conn.retriedReused = true;
          try {
            for (const payload of replay) reopened.conn.sock.write(sealEnvelope(reopened.conn.creds, payload));
            if (!activeMsg) scheduleIdle();
            return;
          } catch {
            reopened.conn.sock.destroy();
          }
        }
      }
      if (activeMsg) messageBroken = true;
      if (!conn.selfClosed) {
        if (!conn.connected || Date.now() - conn.openedAt < STREAM_HEALTHY_MS) noteFailure();
        else { backoffIndex = 0; nextConnectAt = 0; }
      }
    };
    sock.on("error", () => { drop(); sock.destroy(); });
    sock.on("close", drop);
    return { conn, fresh: true };
  };
  const sendPayload = (payload) => {
    clearIdle();
    const entry = ensureConn(false);
    if (entry === null) return false;
    const { conn, fresh } = entry;
    if (conn.sock.writableLength > STREAM_HIGH_WATER) {
      conn.reusedWrites = [];
      conn.sock.destroy();
      return false;
    }
    if (conn.connected && Date.now() - conn.openedAt >= STREAM_HEALTHY_MS) {
      backoffIndex = 0;
      nextConnectAt = 0;
    }
    if (!fresh && trackReused && !conn.retriedReused) {
      if (!conn.reusedOverflow && conn.reusedWrites.length < 4) {
        conn.reusedWrites.push(payload);
      } else {
        conn.reusedOverflow = true;
        conn.reusedWrites = [];
      }
      if (conn.confirmTimer === null) {
        conn.confirmTimer = setTimeout(() => {
          conn.confirmTimer = null;
          conn.reusedWrites = [];
          conn.reusedOverflow = false;
          trackReused = false;
        }, STREAM_REUSED_CONFIRM_MS);
        conn.confirmTimer.unref?.();
      }
    } else if (fresh) {
      trackReused = false;
    }
    try {
      conn.sock.write(sealEnvelope(conn.creds, payload));
      return true;
    } catch {
      conn.sock.destroy();
      return false;
    }
  };
  const flushPending = () => {
    clearFlush();
    if (pending === null) return true;
    const batch = pending;
    pending = null;
    lastFlushAt = Date.now();
    const ok = sendPayload({ kind: batch.kind, delta: batch.delta, itemId: batch.itemId });
    if (!ok) {
      messageBroken = true;
      return false;
    }
    return true;
  };
  const queuePiece = (kind, itemId, piece) => {
    if (messageBroken || piece === "") return;
    activeMsg = true;
    settlingTurn = false;
    if (pending !== null && (pending.kind !== kind || pending.itemId !== itemId)) {
      if (!flushPending()) return;
    }
    const addedBytes = Buffer.byteLength(piece);
    if (pending !== null && pending.bytes + addedBytes > STREAM_MAX_BYTES) {
      if (!flushPending()) return;
    }
    if (pending === null) pending = { kind, itemId, delta: piece, bytes: addedBytes };
    else { pending.delta += piece; pending.bytes += addedBytes; }
    const elapsed = Date.now() - lastFlushAt;
    if (pending.bytes >= STREAM_MAX_BYTES || elapsed >= STREAM_COALESCE_MS) {
      flushPending();
      return;
    }
    if (flushTimer === null) {
      flushTimer = setTimeout(() => { flushTimer = null; flushPending(); }, Math.max(1, STREAM_COALESCE_MS - elapsed));
      flushTimer.unref?.();
    }
  };
  const emitReset = (final) => {
    if (final) {
      if (!activeMsg) return;
      const ok = !messageBroken && flushPending();
      activeMsg = false;
      messageBroken = false;
      lastTextIndex = null;
      lastThinkingIndex = null;
      if (ok) {
        if (sendPayload({ reset: true, final: true })) settlingTurn = true;
        scheduleIdle();
      } else {
        pending = null;
        clearFlush();
        sendPayload({ reset: true });
        settlingTurn = false;
        scheduleIdle();
      }
      return;
    }
    pending = null;
    clearFlush();
    const hadState = activeMsg || settlingTurn;
    activeMsg = false;
    settlingTurn = false;
    messageBroken = false;
    lastTextIndex = null;
    lastThinkingIndex = null;
    if (hadState) {
      sendPayload({ reset: true });
      scheduleIdle();
    }
  };

  on("agent_start", (event, ctx) => {
    if (!isMain(event, ctx)) return;
    msgSeq += 1;
    trackReused = true;
    emitReset(false);
  });
  on("message_start", (event, ctx) => {
    if (!isMain(event, ctx) || event?.message?.role !== "assistant") return;
    if (activeMsg) emitReset(false);
    msgSeq += 1;
    activeMsg = false;
    messageBroken = false;
    trackReused = true;
    lastTextIndex = null;
    lastThinkingIndex = null;
    pending = null;
    clearFlush();
  });
  on("message_update", (event, ctx) => {
    if (!isMain(event, ctx)) return;
    const ame = event?.assistantMessageEvent;
    if (!ame || typeof ame !== "object") return;
    if (ame.type === "error") {
      emitReset(false);
      messageBroken = true;
      return;
    }
    if (ame.type !== "text_delta" && ame.type !== "thinking_delta") return;
    const delta = ame.delta;
    if (typeof delta !== "string" || delta === "") return;
    const idx = Number.isSafeInteger(ame.contentIndex) && ame.contentIndex >= 0 ? ame.contentIndex : 0;
    const kind = ame.type === "text_delta" ? "text" : "thinking";
    const itemId = "m" + msgSeq + (kind === "text" ? ":t" : ":r");
    // Separate distinct content blocks of the same kind within one assistant message so a later
    // block extends instead of replacing earlier streamed text in the live overlay.
    let text = delta;
    if (kind === "text") {
      if (lastTextIndex !== null && lastTextIndex !== idx) text = "\\n\\n" + text;
      lastTextIndex = idx;
    } else {
      if (lastThinkingIndex !== null && lastThinkingIndex !== idx) text = "\\n\\n" + text;
      lastThinkingIndex = idx;
    }
    if (text.length <= STREAM_CHUNK_UNITS) {
      queuePiece(kind, itemId, text);
      return;
    }
    let offset = 0;
    while (offset < text.length && !messageBroken) {
      let end = Math.min(text.length, offset + STREAM_CHUNK_UNITS);
      if (end < text.length) {
        const code = text.charCodeAt(end - 1);
        if (code >= 0xd800 && code <= 0xdbff) end += 1;
      }
      queuePiece(kind, itemId, text.slice(offset, end));
      offset = end;
    }
  });
  on("message_end", (event, ctx) => {
    if (!isMain(event, ctx) || event?.message?.role !== "assistant") return;
    const stop = event?.message?.stopReason;
    if (stop === "error" || stop === "aborted") emitReset(false);
    else emitReset(true);
  });
  on("agent_end", (event, ctx) => {
    if (!isMain(event, ctx)) return;
    if (event?.willRetry === true || event?.aborted === true) emitReset(false);
    else if (activeMsg) emitReset(true);
    if (event?.willRetry !== true) closeSocket();
  });
  on("agent_settled", (event, ctx) => {
    if (!isMain(event, ctx)) return;
    if (event?.aborted === true) emitReset(false);
    else if (activeMsg) emitReset(true);
    closeSocket();
  });
  for (const name of ["session_start", "session_switch", "session_branch", "session_tree", "session_compact", "session_abort"]) {
    on(name, (event, ctx) => {
      if (!isMain(event, ctx)) return;
      emitReset(false);
    });
  }
  on("session_shutdown", (event, ctx) => {
    if (!isMain(event, ctx)) return;
    emitReset(false);
    closeSocket();
  });
}
`;

/**
 * `args` with `-e` and the extension written for this launch: `glue`, which hooks the agent and answers its dialog
 * with `hubDecision(event, signal)`, and may `tell(event)` of its runs, after the relay it runs (`HOOK`) and `ask`.
 */
export function extensionArgs(args: readonly string[] | undefined, hook: { command: string; args: string[] }, dir: string, glue: string): string[] {
  const source = [
    "// Ovis's approval hook for one launch of this agent (server/approvals/extension.ts). Written by Ovis, read once at start.",
    'import { spawn } from "node:child_process";',
    'import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";',
    'import { readFileSync } from "node:fs";',
    'import { connect } from "node:net";',
    `const HOOK = ${JSON.stringify(hook)};`,
    ASK,
    glue,
  ].join("\n");
  return ["-e", settingsFile(source, dir, ".js"), ...args ?? []];
}

/** A shell command's request, as the extension sends it, or null for anything else. */
function toCard(event: unknown): ApprovalRequest | null {
  const input = event as { tool?: unknown; command?: unknown; description?: unknown } | null;
  if (typeof input !== "object" || input === null || input.tool !== "bash" || typeof input.command !== "string" || input.command.trim() === "") return null;
  return { command: input.command, description: typeof input.description === "string" && input.description.trim() !== "" ? input.description : null };
}

/** A run of the agent's an extension told began or ended (`tell({ run })`), or null for any other event. */
export function runTurn(event: unknown): TurnEvent | null {
  const run = (event as { run?: unknown } | null)?.run;
  return run === "began" || run === "ended" ? { turn: run, prompt: null } : null;
}

/** Undefined is not a context event; null is a report that the agent cannot measure its context yet. */
export function contextUsage(event: unknown): PaneContext | null | undefined {
  if (typeof event !== "object" || event === null || !("contextUsage" in event)) return undefined;
  const usage = event.contextUsage;
  if (usage === null) return null;
  if (typeof usage !== "object" || !("used" in usage) || !("window" in usage)) return undefined;
  const { used, window } = usage;
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0
    || typeof window !== "number" || !Number.isFinite(window) || window <= 0) return undefined;
  return { used, window };
}

/** A live assistant text/thinking delta or reset (`{ conversationDelta }`), or null for any other event. */
export function deltaEvent(event: unknown): ConversationDeltaEvent | null {
  if (typeof event !== "object" || event === null || Array.isArray(event)) return null;
  const keys = Object.keys(event);
  if (keys.length !== 1 || keys[0] !== "conversationDelta") return null;
  const payload = (event as { conversationDelta?: unknown }).conversationDelta;
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const { reset, final, kind, delta, itemId } = payload as Record<string, unknown>;
  if (reset === true) {
    if (kind !== undefined && kind !== "text" && kind !== "thinking") return null;
    if (final !== undefined && typeof final !== "boolean") return null;
    return {
      reset: true,
      ...(kind !== undefined ? { kind } : {}),
      ...(final === true ? { final: true as const } : {}),
    };
  }
  if (reset !== undefined) return null;
  if (kind !== "text" && kind !== "thinking") return null;
  if (typeof delta !== "string" || delta === "" || Buffer.byteLength(delta) > DELTA_CHUNK_MAX) return null;
  if (itemId !== undefined && (typeof itemId !== "string" || itemId === "" || itemId.length > DELTA_ITEM_ID_MAX)) return null;
  return { kind, delta, ...(itemId !== undefined ? { itemId } : {}) };
}

export function permissionDecision(label: string): ApprovalDecision | null {
  return label === ALLOW_LABEL ? "allow" : label === DENY_LABEL ? "deny" : null;
}

/** The adapter of an agent of pi's line whose extension is `glue`, for the versions `supports` takes. */
export function extensionApprovals(kind: string, supports: (version: string) => boolean, glue: string): ApprovalAdapter {
  return {
    kind,
    supports,
    launchArgs: (args, hook, dir) => extensionArgs(args, hook, dir, glue),
    toCard,
    delta: deltaEvent,
    decision: permissionDecision,
    toAnswer: (decision) => JSON.stringify({ decision }),
  };
}
