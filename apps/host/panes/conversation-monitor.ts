import { createHash, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { PREVIEW_REPLAY_MS } from "../../../packages/protocol/conversation.ts";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { ConversationNotStarted, ConversationUnavailable } from "./conversation.ts";
import { paneTranscript, type NativeTranscript } from "./transcript-paths.ts";
import { type ClaudePreviewTarget, claudePreviewTarget, codexPreviewTarget, forgets, forgottenSince, rebound } from "./transcript-state.ts";
import { CodexPreview } from "./codex-preview.ts";
import type { ConversationDeltaMessage } from "../agents/common/conversation-delta.ts";
import { claudeWriteTarget, foregroundChoice } from "../agents/claude/claude-selection.ts";
import { type ClaudePreview, claudePreviewSnapshot } from "../agents/claude/claude-preview-screen.ts";
import { withKnownClaudePane } from "../agents/claude/transcript-claude.ts";
import { agyDatabasePath } from "../agents/agy/agy.ts";
import { servedStatus } from "../approvals/codex.ts";
import { rolloutThread } from "../agents/codex/codex.ts";
import { herdrSocketPath, paneRead, sessionSnapshot, snapshotProcessInfo } from "../herdr/client.ts";

const STAT_INTERVAL_MS = 250;
const RESOLVE_INTERVAL_MS = 5000;
const INACTIVE_PREVIEW_MS = 1500;
const MISSING_RESOLVE_INTERVAL_MS = 2000;
const RETAINED_MAX = 16;
const RETAINED_TTL_MS = 60_000;

interface WatchedConversation {
  transcript: NativeTranscript | null;
  unavailable?: string;
  observed?: string;
  nextResolve: number;
  resolving: boolean;
  readingScreen?: boolean;
  preview?: { target: ClaudePreviewTarget; snapshot?: ClaudePreview; sent: number; next: number };
  codex?: CodexPreview;
}

interface RetainedTranscript {
  transcript: NativeTranscript;
  retainedAt: number;
  forgetsAt: number;
  socket: string;
}

function fileIdentity(path: string): string {
  try {
    const stat = statSync(path);
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch { return "missing"; }
}

export class ConversationMonitor {
  private readonly panes = new Map<string, WatchedConversation>();
  /** Small bounded LRU of recently resolved transcripts across unwatch/watch switches. */
  private readonly retained = new Map<string, RetainedTranscript>();
  private readonly salt = randomUUID();
  private timer?: ReturnType<typeof setInterval> | undefined;
  private snapshot: Promise<SessionSnapshot> | null = null;
  private stopped = false;

  constructor(
    private readonly changed: (paneId: string, signature: string) => void,
    private readonly codexHome?: string,
    private readonly devinDbPath?: string,
    private readonly opencodeDb?: string,
    private readonly hermesHome?: string,
    private readonly grokHome?: string,
    private readonly museData?: string,
    private readonly emitPreview?: (frame: ConversationDeltaMessage) => void,
  ) {}

  get size(): number { return this.panes.size; }
  get retainedSize(): number { return this.retained.size; }

  watch(paneId: string): void {
    if (this.stopped || this.panes.has(paneId)) return;
    const now = Date.now();
    const kept = this.retained.get(paneId);
    this.retained.delete(paneId);
    const reusable = kept !== undefined
      && now - kept.retainedAt < RETAINED_TTL_MS
      && kept.socket === herdrSocketPath()
      && !forgottenSince(paneId, kept.forgetsAt);
    this.panes.set(paneId, reusable
      ? { transcript: kept.transcript, nextResolve: now + RESOLVE_INTERVAL_MS, resolving: false }
      : { transcript: null, nextResolve: 0, resolving: false });
    if (!this.timer) {
      this.timer = setInterval(() => this.poll(), STAT_INTERVAL_MS);
      this.timer.unref();
    }
    this.poll();
  }

  unwatch(paneId: string): void {
    const state = this.panes.get(paneId);
    state?.codex?.close();
    this.panes.delete(paneId);
    if (state?.transcript !== null && state?.transcript !== undefined) {
      this.retained.delete(paneId);
      this.retained.set(paneId, {
        transcript: state.transcript,
        retainedAt: Date.now(),
        forgetsAt: forgets,
        socket: herdrSocketPath(),
      });
      if (this.retained.size > RETAINED_MAX) this.retained.delete(this.retained.keys().next().value!);
    }
    if (this.panes.size === 0) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  stop(): void {
    this.stopped = true;
    for (const state of this.panes.values()) state.codex?.close();
    this.panes.clear();
    this.retained.clear();
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private publish(paneId: string, state: WatchedConversation, observed: string): void {
    if (this.panes.get(paneId) !== state || observed === state.observed) return;
    state.observed = observed;
    delete state.preview;
    const signature = createHash("sha256").update(`${this.salt}\0${paneId}\0${observed}`).digest("base64url").slice(0, 22);
    this.changed(paneId, signature);
  }

  private read(paneId: string, state: WatchedConversation): boolean {
    const transcript = state.transcript;
    if (transcript === null) {
      // Codex can switch modes while its chat still shows the greeting, before it writes a rollout.
      if (state.unavailable !== undefined) {
        const settings = servedStatus(paneId)?.settings;
        const display = codexPreviewTarget(paneId);
        const revision = display && display.socket === herdrSocketPath() ? fileIdentity(display.path) : "";
        this.publish(paneId, state, `${state.unavailable}\0${settings === undefined ? "" : JSON.stringify(settings)}\0${revision}`);
      }
      return false;
    }
    const identity = fileIdentity(transcript.path);
    const database = transcript.source === "devin-transcript" || transcript.source === "opencode-transcript" || transcript.source === "hermes-transcript";
    const wal = database || (transcript.source === "grok-transcript" && transcript.grokDatabase) ? fileIdentity(`${transcript.path}-wal`) : "";
    const session = transcript.source === "hermes-transcript" ? transcript.sessionId : database ? transcript.session : "";
    const cwd = transcript.source === "devin-transcript" ? transcript.cwd : "";
    const catalog = transcript.source === "agy-transcript" ? agyDatabasePath(transcript.path) : null;
    const catalogIdentity = catalog === null ? "" : `${fileIdentity(catalog)}:${fileIdentity(`${catalog}-wal`)}`;
    // Settings-only changes do not touch the file. They still need to wake a chat using push
    // updates, but only for the thread this chat reads and not for every token-usage notification.
    const served = transcript.source === "codex-transcript" ? servedStatus(paneId) : null;
    const settings = served?.settings !== undefined && rolloutThread(transcript.path) === served.threadId.toLowerCase()
      ? JSON.stringify(served.settings) : "";
    const observed = `${transcript.source}\0${transcript.path}\0${session}\0${cwd}\0${identity}\0${wal}\0${catalogIdentity}\0${settings}`;
    if (identity === "missing" && observed !== state.observed) state.nextResolve = 0;
    this.publish(paneId, state, observed);
    if (transcript.source === "claude-transcript" && this.emitPreview && !state.readingScreen) {
      this.previewClaude(paneId, state, transcript, identity);
    }
    return identity !== "missing";
  }

  private previewClaude(paneId: string, state: WatchedConversation, transcript: NativeTranscript, file: string): void {
    const { path } = transcript;
    const target = claudePreviewTarget(paneId, path, file);
    if (!target || rebound(paneId, transcript)) {
      delete state.preview;
      return;
    }
    if (state.preview?.target !== target) state.preview = { target, sent: 0, next: 0 };
    const preview = state.preview;
    if (Date.now() < preview.next) return;
    const socket = herdrSocketPath();
    const guard = claudeWriteTarget(paneId, target.selection);
    state.readingScreen = true;
    preview.next = Date.now() + INACTIVE_PREVIEW_MS;
    const sample = async () => {
      if (!await guard.confirm()) return;
      const screen = await paneRead({ paneId, source: "detection", format: "text", timeoutMs: 1000 });
      const snapshot = claudePreviewSnapshot(screen.text, preview.snapshot);
      if (snapshot && (await foregroundChoice(paneId))?.selection !== target.selection) return;
      if (this.panes.get(paneId) !== state || state.preview !== preview || herdrSocketPath() !== socket
        || !guard.current() || rebound(paneId, transcript) || fileIdentity(path) !== file
        || claudePreviewTarget(paneId, path, file) !== target) return;
      const now = Date.now();
      if (/\besc to interrupt\b/iu.test(screen.text)) preview.next = now;
      if (!snapshot) return;
      const unchanged = preview.snapshot?.text === snapshot.text;
      preview.snapshot = snapshot;
      if (unchanged && now - preview.sent < PREVIEW_REPLAY_MS) return;
      preview.sent = now;
      this.emitPreview?.({ type: "conversation-delta", pane_id: paneId,
        claude_preview: { history_id: target.history_id, transcript_bytes: target.transcript_bytes, text: snapshot.text } });
    };
    void sample().catch(() => {}).finally(() => { state.readingScreen = false; });
  }

  private poll(): void {
    const now = Date.now();
    for (const [paneId, state] of this.panes) {
      this.read(paneId, state);
      if (this.emitPreview) {
        const target = codexPreviewTarget(paneId);
        if (state.codex?.target !== target) {
          state.codex?.close();
          delete state.codex;
          if (target) state.codex = new CodexPreview(paneId, target, () => fileIdentity(target.path) === target.file, this.emitPreview);
        }
        state.codex?.poll();
      }
      if (!state.resolving && state.nextResolve <= now) void this.resolve(paneId, state);
    }
  }

  private async resolve(paneId: string, state: WatchedConversation): Promise<void> {
    state.resolving = true;
    let present = false;
    try {
      this.snapshot ??= sessionSnapshot().finally(() => { this.snapshot = null; });
      const snapshot = await this.snapshot;
      if (this.panes.get(paneId) !== state) return;
      const pane = snapshot.panes.find((candidate) => candidate.pane_id === paneId);
      const known = pane ? snapshotProcessInfo(pane) : undefined;
      const transcript = await withKnownClaudePane(pane, () =>
        paneTranscript(paneId, this.codexHome, snapshot, this.devinDbPath, this.opencodeDb, this.hermesHome, this.grokHome, this.museData, known),
      );
      if (this.panes.get(paneId) !== state) return;
      state.transcript = transcript;
      delete state.unavailable;
      present = this.read(paneId, state);
    } catch (error) {
      if (this.panes.get(paneId) !== state) return;
      if (error instanceof ConversationUnavailable) {
        state.transcript = null;
        const pending = error instanceof ConversationNotStarted ? `:${error.sessionId}` : "";
        state.unavailable = `unavailable:${error.message}${pending}`;
        this.read(paneId, state);
      } else {
        // A transient herdr failure must not replace a known native file with scrollback.
        present = state.transcript !== null;
      }
    } finally {
      state.resolving = false;
      state.nextResolve = Date.now() + (present ? RESOLVE_INTERVAL_MS : MISSING_RESOLVE_INTERVAL_MS);
    }
  }
}
