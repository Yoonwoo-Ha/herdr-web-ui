import type { ReactNode, RefObject } from "react";
import { ArrowLeft, Eye, SendHorizontal, SquareTerminal, Trash2, TriangleAlert } from "lucide-react";
import { useWindowPaused } from "../lib/headerConnection.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { draftIsEmpty, type InputDraft } from "../lib/draft.ts";
import type { TerminalPeek } from "../lib/terminalPeek.ts";
import { useT } from "../lib/i18n.ts";
import { useAnnouncedText } from "../lib/useAnnouncedText.ts";
import { useOwnPcRow } from "./PagePcs.tsx";
import { pcWordText } from "./relayPcState.tsx";
import { StoppedPaneBanner } from "./StoppedSessionsNotice.tsx";
import { PausedPaneBanner } from "./TooManyWindowsNotice.tsx";
import { Button } from "./ui/Button.tsx";

function TerminalInputStatus({ waiting, resumeHeld, showPcFailure }: { waiting: boolean; resumeHeld: boolean; showPcFailure: boolean }) {
  const t = useT();
  const row = useOwnPcRow(useMachineId());
  const failed = showPcFailure && (row?.word === "off" || row?.word === "failed") ? row : null;
  const words = useAnnouncedText(
    failed ? pcWordText(failed.word, t)
      : resumeHeld ? t("Holding keys until the terminal is ready…")
        : waiting ? t("Waiting for terminal input…")
          : null,
  );
  return <div className={!failed && words === null ? "visually-hidden" : failed?.retryOpen ? "terminal-banner terminal-banner-interactive" : "terminal-banner"}>
    <span role="status" aria-live="polite">{words}</span>
    {failed?.retryOpen && <Button size="bar" className="terminal-banner-action" onClick={failed.retryOpen}>{t("Check again")}</Button>}
  </div>;
}

/** What the stack shows with no pane: herdr's reason it could not restore one, or the ask to pick one. */
export function PanePlaceholder({ restoreError }: { restoreError: string | null }) {
  const t = useT();
  return <>
      {restoreError !== null && (
        <div className="terminal-placeholder is-restore-error" role="status">
          <div className="terminal-placeholder-inner">
            <div className="terminal-placeholder-badge" aria-hidden="true">
              <TriangleAlert aria-hidden="true" />
            </div>
            <span>{t("herdr could not restore this pane")}</span>
            <span className="terminal-placeholder-detail">{restoreError}</span>
          </div>
        </div>
      )}
      {restoreError === null && (
        <div className="terminal-placeholder">
          <div className="terminal-placeholder-inner">
            <div className="terminal-placeholder-badge" aria-hidden="true">
              <SquareTerminal strokeWidth={1.5} aria-hidden="true" />
            </div>
            <span>{t("Select a pane to open its terminal")}</span>
          </div>
        </div>
      )}
  </>;
}

export interface PaneTerminalBannersProps {
  children?: ReactNode;
  paneId: string | null;
  chatView: boolean;
  presented: boolean;
  shown: boolean;
  noticesDocked: boolean;
  held: boolean;
  observing: boolean;
  viewOnly: boolean;
  canTakeOver: boolean;
  onOpenHere: (pane: string) => void;
  unsupported: boolean;
  outputError: string | null;
  reattachRef: RefObject<() => void>;
  inputError: string | null;
  setInputError: (error: string | null) => void;
  connected: boolean;
  connectedBefore: boolean;
  connectionShown: boolean;
  inputReady: boolean;
  ended: boolean;
  released: boolean;
  watching: boolean;
  idleView: boolean;
  resumeHeld?: boolean;
  draft: InputDraft;
  sendDraft: () => void;
  discardDraft: () => void;
  secretActive: boolean;
  peek: TerminalPeek | null;
  autoPeek: unknown;
  onEndPeek?: ((peek: TerminalPeek) => void) | undefined;
  onOpenTerminal?: (() => void) | undefined;
  clipboardNote: string | null;
  pendingCopy?: { copy: () => void; dismiss: () => void } | null;
  /** the selection's row (Quote in message, Copy, Select text), drawn among the banners */
  selectionRow: ReactNode;
}

/** The terminal lens's status rows over the grid: what holds the pane, the connection, a peek, held input. */
export function PaneTerminalBanners({ children, paneId, chatView, presented, shown, noticesDocked, held, observing, viewOnly, canTakeOver, onOpenHere, unsupported, outputError, reattachRef, inputError, setInputError, connected, connectedBefore, connectionShown, inputReady, ended, released, watching, idleView, resumeHeld = false, draft, sendDraft, discardDraft, secretActive, peek, autoPeek, onEndPeek, onOpenTerminal, clipboardNote, pendingCopy = null, selectionRow }: PaneTerminalBannersProps) {
  const t = useT();
  // TooManyWindowsNotice or PausedPaneBanner says it, and has the button
  const paused = useWindowPaused(useMachineId());
  return (
      <div className="terminal-banners">
        {children}
        {paneId !== null && !observing && <StoppedPaneBanner paneId={paneId} />}
        {paneId !== null && held && !noticesDocked && (
          <div className="terminal-banner terminal-banner-interactive terminal-banner-warning" role="status">
            <span>{t("Another app has this pane open. It connects here as soon as that app lets go.")}</span>
            {!observing && canTakeOver && (
               <Button size="bar" className="terminal-banner-action" title={t("Take this pane from another web app or terminal attach. That connection will close.")} onClick={() => { if (paneId !== null) onOpenHere(paneId); }}>{t("Open here")}</Button>
            )}
          </div>
        )}
        {paneId !== null && !chatView && unsupported && (
          <div className="terminal-banner terminal-banner-interactive terminal-banner-soon" role="status">
            <span>{t("Live terminal is coming to Windows PCs: herdr cannot attach a terminal there yet. The chat lens works now.")}</span>
          </div>
        )}
        {/* hidden cached tabs and zoomed-out split siblings share the socket's 4008 state; only visible panes draw the banner */}
        {presented && shown && paneId !== null && outputError && !noticesDocked && (
          <div className="terminal-banner terminal-banner-interactive terminal-banner-warning terminal-banner-output-error" role="status">
            <span>{outputError}</span>
            <Button size="bar" className="terminal-banner-action" onClick={() => reattachRef.current()}>{t("Reconnect")}</Button>
          </div>
        )}
        {!chatView && inputError && <div className="terminal-banner terminal-banner-interactive" role="status"><span>{inputError}</span><Button size="bar" className="terminal-banner-action" onClick={() => setInputError(null)}>{t("Dismiss")}</Button></div>}
        <TerminalInputStatus waiting={paneId !== null && !chatView && !observing && connected && !inputReady && !held && !ended && !released}
          resumeHeld={paneId !== null && !chatView && !observing && connected && !held && !ended && !released && resumeHeld}
          showPcFailure={presented && shown && !inputReady && !held && !released && !paused} />
        {paneId !== null && !chatView && released && <div className="terminal-banner" role="status">{t(watching ? idleView ? "View only while you are not typing here · type or click to type" : "View only while you use another window · click to type" : "Paused while you use another window")}</div>}
        {paneId !== null && !chatView && ended && !outputError && (
          <div className="terminal-banner" role="status">
            {t("Terminal ended")}
          </div>
        )}
        {paneId !== null && !ended && <PausedPaneBanner />}
        {paneId !== null && !chatView && !ended && !connectionShown && (!paused || draft.text.length > 0) && (
          <div className="terminal-banner terminal-banner-warning" role="status">
            {!paused && t(connectedBefore ? "Reconnecting to Ovis…" : "Connecting to Ovis…")}
            {draft.text.length > 0 && <span className="draft-held" title={draft.text}> {t("Input held:")} <code>“{draft.text}”</code></span>}
          </div>
        )}
        {paneId !== null && peek !== null && (
          <div className="terminal-banner terminal-banner-interactive terminal-banner-command" role="status">
            <span className="terminal-command-label">
              <SquareTerminal aria-hidden="true" />
              <span className="terminal-command-words">
                <span title={peek.command}>{t("{command} ran", { command: peek.command })}</span>
                {autoPeek !== null && <span className="terminal-command-note">{t("Chat may come back when you close it")}</span>}
              </span>
            </span>
            <span className="terminal-command-actions">
              <Button variant="ghost" size="bar" onClick={() => onEndPeek?.(peek)}><ArrowLeft aria-hidden="true" />{t("Back to Chat")}</Button>
              {onOpenTerminal && <Button variant="ghost" size="bar" onClick={onOpenTerminal}>{t("Keep Terminal")}</Button>}
            </span>
          </div>
        )}
        {paneId !== null && !ended && connected && !draftIsEmpty(draft) && !noticesDocked && (
          <div className="terminal-banner terminal-banner-interactive terminal-banner-draft" role="status">
            <span className="visually-hidden">{t("Input held:")}</span>
            {draft.text.length > 0 && <code className="draft-text" title={draft.text}>{draft.text}</code>}
            <span className="draft-actions">
              <button type="button" className="icon-button draft-send" aria-label={t("Send held input")} title={t("Send held input")} disabled={draft.text.length === 0 || observing || secretActive || held} onClick={sendDraft}>
                <SendHorizontal aria-hidden="true" />
              </button>
              <button type="button" className="icon-button draft-discard" aria-label={t("Discard held input")} title={t("Discard held input")} onClick={discardDraft}>
                <Trash2 aria-hidden="true" />
              </button>
            </span>
            {draft.truncated && <span className="draft-truncated">{t("Some input could not be held and was left out.")}</span>}
            {draft.leftOut && <span className="draft-truncated">{t("An Enter or line break was left out: Send never presses Enter.")}</span>}
          </div>
        )}
        {paneId !== null && !ended && (observing || (!chatView && viewOnly)) && (
          <div className="terminal-banner terminal-banner-observe" role="status">
            <Eye aria-hidden="true" />
            {t("View only")}
          </div>
        )}
        {selectionRow}
        {pendingCopy && !noticesDocked && (
          <div className="terminal-banner terminal-banner-interactive" role="status">
            <span>{t("Copy terminal text to this device?")}</span>
            <Button size="bar" className="terminal-banner-action" onClick={pendingCopy.copy}>{t("Copy")}</Button>
            <Button size="bar" variant="ghost" className="terminal-banner-action" onClick={pendingCopy.dismiss}>{t("Dismiss")}</Button>
          </div>
        )}
        {clipboardNote && !noticesDocked && (
          <div className="terminal-banner" role="status">
            {clipboardNote}
          </div>
        )}
      </div>
  );
}
