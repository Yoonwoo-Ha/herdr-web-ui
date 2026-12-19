import { PREVIEW_REPLAY_MS } from "../../../packages/protocol/conversation.ts";
import { OVIS_CODEX_SOURCE } from "../../../packages/protocol/live-session.ts";
import { previewPrefix, type ConversationDeltaMessage } from "../agents/common/conversation-delta.ts";
import { codexTranscriptPath } from "../agents/codex/codex.ts";
import { codexDisplayProcess, codexDisplayRollout } from "../agents/codex/codex-display.ts";
import { observeCodexReply } from "../agents/codex/codex-live.ts";
import { codexPreviewScreen } from "../agents/codex/codex-preview-screen.ts";
import { codexResumeObservation } from "../agents/codex/codex-resume-hint.ts";
import { withoutMemoryCitations } from "../agents/codex/codex-transcript-parser.ts";
import { servesCommands } from "../approvals/codex.ts";
import { herdrSocketPath, paneRead, sessionSnapshot } from "../herdr/client.ts";
import { hcMachine } from "../herdr-core/runtime.ts";
import { processStartIdentity } from "../platform/process-start.ts";
import { type CodexPreviewTarget, codexPreviewTarget, forgetCodexPreviewTarget } from "./transcript-state.ts";

type Owner = { pid: number; birth: number };

export class CodexPreview {
  private owner?: Owner;
  private dispose?: () => void;
  private closed = false;
  private reading = false;
  private native: string | null = null;
  private sent = "";
  private sentAt = 0;
  private checkedAt = 0;

  constructor(
    private readonly paneId: string,
    readonly target: CodexPreviewTarget,
    private readonly currentFile: () => boolean,
    private readonly emit: (frame: ConversationDeltaMessage) => void,
    private readonly verifyFile?: () => Promise<boolean>,
  ) {}

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.dispose?.();
  }

  private invalidate(): void {
    if (this.closed) return;
    forgetCodexPreviewTarget(this.paneId, this.target);
    this.close();
  }

  private current(): boolean {
    return !this.closed && codexPreviewTarget(this.paneId) === this.target && this.currentFile()
      && herdrSocketPath() === this.target.socket && !servesCommands(this.paneId) && hcMachine() === null;
  }

  private async currentAsync(): Promise<boolean> {
    if (!this.current()) return false;
    if (this.verifyFile && !(await this.verifyFile())) return false;
    return this.current();
  }

  private async selected(): Promise<Owner | null> {
    const { home, path, terminal, threadId } = this.target;
    const { panes } = await sessionSnapshot();
    const pane = panes.find(item => item.pane_id === this.paneId);
    if (!pane || !pane.cwd || pane.terminal_id !== terminal || pane.agent_session?.source === OVIS_CODEX_SOURCE
      || pane.agent !== "codex" || terminal.includes("/") || !(await this.currentAsync())) return null;
    const report = codexResumeObservation(this.paneId, terminal);
    if (report === null || (report && report.threadId !== threadId)) return null;
    const owner = await codexDisplayProcess(pane, home, { threadId, hint: report?.threadId ? report : null });
    if (!owner || (this.owner && (owner.pid !== this.owner.pid || owner.birth !== this.owner.birth))) return null;
    const match = await codexTranscriptPath(this.paneId, pane.cwd, home, panes);
    if (match ? match.path !== path || match.how === "served"
      : (await codexDisplayRollout(pane, report?.threadId ? report : null, home))?.path !== path) return null;
    return (await this.currentAsync()) && processStartIdentity(owner.pid) === owner.birth && codexResumeObservation(this.paneId, terminal) === report ? owner : null;
  }

  private changed = (text: string | null): void => {
    if (this.closed) return;
    this.native = text;
    if (text && !this.sent) this.poll();
  };

  poll(): void {
    if (this.reading || this.closed) return;
    if (this.native !== null && this.sent === this.native && Date.now() - this.sentAt < PREVIEW_REPLAY_MS) return;
    this.reading = true;
    void this.sample().catch(() => this.invalidate()).finally(() => { this.reading = false; });
  }

  private async sample(): Promise<void> {
    if (!(await this.currentAsync())) return this.invalidate();
    if (!this.dispose) {
      const owner = await this.selected();
      if (!owner) return;
      this.owner = owner;
      this.dispose = observeCodexReply(this.target, this.changed, () => this.current());
      return;
    }
    const { prompt, history_id, transcript_bytes } = this.target;
    let screen: string | null = null;
    if (!this.native && prompt) {
      const read = await paneRead({ paneId: this.paneId, source: "detection", format: "text", timeoutMs: 1000 });
      if (!read.truncated) screen = codexPreviewScreen(read.text, prompt);
    }
    if (!this.native && !screen && Date.now() - this.checkedAt < PREVIEW_REPLAY_MS) return;
    this.checkedAt = Date.now();
    if (!await this.selected()) return this.invalidate();
    const text = this.native ? withoutMemoryCitations(this.native) : screen && previewPrefix(screen);
    if (!text) return;
    const now = Date.now();
    if (this.sent === text && now - this.sentAt < PREVIEW_REPLAY_MS) return;
    this.sentAt = now;
    this.sent = text;
    this.emit({ type: "conversation-delta", pane_id: this.paneId, codex_preview: { history_id, transcript_bytes, text } });
  }
}
