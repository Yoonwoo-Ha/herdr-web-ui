import { EMPTY_DRAFT, draftIsEmpty, holdBefore } from "./draft.ts";
import { demoBuild } from "./demo.ts";
import { fitLineHeight } from "./terminalLineHeight.ts";
import { adoptPaneGrid } from "./terminalViewport.ts";
import { VIEW_BUFFER_MAX, inUse, releaseViews } from "./paneTerminalShared.ts";
import { herdrUiKnown, loadHerdrUi } from "./herdrUi.ts";
import type { FrameStamp } from "./inputRow.ts";
import type { TerminalMount } from "./terminalMountContext.ts";

/**
 * Build-time constant: on only in the browser lane's demo build (lib/crashProbe.ts). Read it through
 * `typeof`: fixture bundles built with Bun.build (scripts/chat-history-fixture.tsx) do not define it.
 */
declare const __HERDR_TEST_HOOKS__: boolean;

/**
 * What the PC's connection says, made inside the terminal mount's effect: each server message for the pane shown
 * (its output, readiness, role, geometry and errors), the carrier's notices, and what a lost connection leaves held.
 */
export function createSessionListeners(m: TerminalMount) {
  const { host, term, fit, fold, session, socket, secretScreen, promptReads, waitList, syncInputViewport, adopted, followCursor, keyboardHolds, fitted, cancelCopy, writeOutput, watchedPrompt, showSecret, syncHistory, invalidateArrowModes, recovery, failResume, noteInputReady, refit, resume } = m;
  const { baseFontRef, cancelTouchRef, chatMountedRef, chatOutputRef, chatDeltaRef, chatViewRef, clearModifiers, commitPendingText, draftHeldForRef, draftPaneRef, fixedGridRef, frameGateRef, heldRef, keepWidthRef, modifyOtherKeysRef, observeRef, onChatSuggestion, onInputRowFrameRef, onRoleAckRef, onServerMessageRef, outputTargetRef, paneRef, pendingEpochRef, pendingScopeRef, presentedRef, reattachRef, redrawGreeting, releasedRef, retireOutputRef, secretRef, setChatInvalidation, setChatRefresh, setChatSent, setConnected, setConversationPushes, setDraft, setEnded, setHeld, setInputError, setInputReady, setObserving, setOutputError, setOutputReady, setParsedTarget, setUnsupported, setWatching, sharedGridRef, sizesPty, stalledRef, t, tRef, watchingRef } = m.deps;
  let rereadHerdrUi = false;
  let failedScreen: string | null = null;
  let gridRevision = 0;
  const syncStdin = (): void => {
    term.options.disableStdin = observeRef.current || heldRef.current || m.deps.endedRef.current || failedScreen === outputTargetRef.current;
  };
  /** the stream the pane's output comes in now (`flow.stream_id`), and every stream seen: a frame of an older one is no live output */
  let outputStream: string | undefined;
  const streams = new Set<string>();
  /** Numbers an output frame of the pane as it arrives: another stream, an older one, a replay or a watched view is no
   *  live output, which ends the guesses at once. */
  const numberOutput = (stream: string | undefined, maybeLive: boolean): number => {
    const newStream = stream !== undefined && !streams.has(stream);
    if (newStream) { streams.add(stream); outputStream = stream; }
    const seq = ++m.outputFramesReceived;
    term.noteOutputReceived(seq, maybeLive && (stream === undefined || stream === outputStream) && !(newStream && streams.size > 1));
    return seq;
  };
  let off: (() => void) | null = null;
  let offCarrier: (() => void) | null = null;
  let offDisconnect: (() => void) | null = null;
  let offInput: (() => void) | null = null;
  // a resume's carrier (DESIGN 2.5): back up with no frame of its own, or provisional, proven or given up for the wait list
  const attach = (): void => {
    off = session.on((message, sent) => {
      onServerMessageRef.current?.(message);
      if (rereadHerdrUi) {
        rereadHerdrUi = false;
        if (!herdrUiKnown()) void loadHerdrUi();
      }
      pendingScopeRef.current = session.scope;
      pendingEpochRef.current = session.epoch;
      if ("pane_id" in message && message.pane_id !== undefined && message.pane_id !== paneRef.current) return;
      if ((message.type === "features" || message.type === "snapshot") && syncHistory() && inUse()) refit();
      if ((message.type === "features" || message.type === "snapshot") && paneRef.current !== null && secretRef.current !== null) showSecret(paneRef.current, secretRef.current);
      if ((message.type === "snapshot" && stalledRef.current)
        || (message.type === "input-ready" && message.ready !== false && failedScreen === outputTargetRef.current
          && socket.connected && !releasedRef.current && term.failure === null)) {
        failedScreen = null;
        stalledRef.current = false;
        setOutputError(null);
        setEnded(false);
        syncStdin();
      }
      // A provisional watch must not strand an initial/reconnected pane on an older bridge.
      if (message.type === "snapshot" && m.deferredAttach && !socket.canWatch()) resume();
      if (message.type === "pending-messages" && sent) {
        redrawGreeting();
        onChatSuggestion(message.pane_id, null);
        setChatSent((current) => current + 1);
        setChatRefresh((current) => current + 1);
      }
      if (message.type === "conversation-changed" && message.pane_id === paneRef.current
        && chatMountedRef.current && document.visibilityState !== "hidden") {
        setChatInvalidation((current) => current + 1);
      }
      if (message.type === "conversation-delta" && message.pane_id === paneRef.current
        && chatMountedRef.current && document.visibilityState !== "hidden") {
        chatDeltaRef.current?.(message);
      }
      // numbered as it arrives, before the readiness it brings can send a held key (noteInputReady): only frames received
      // after a key can echo it (terminalInput/predict.ts). A paint's piece, and output the PC stamps as following another
      // writer's bytes, end the guesses as they arrive, as a replay does, and draw no prompt a line may start at
      const outputSeq = message.type === "pty-data" && message.pane_id === paneRef.current && !releasedRef.current
        ? numberOutput(message.flow?.stream_id, message.replay !== true && message.paint !== true
          && !(message.writes !== undefined && message.writes.unknown !== true))
        : message.type === "watch-data" && message.pane_id === paneRef.current && releasedRef.current && watchingRef.current && presentedRef.current ? numberOutput(undefined, false)
          : null;
      noteInputReady();
      // the attach an idle pane started for typing will not take it (held, stalled, failed, ended): the typing is
      // held as typing offline is, and never goes by itself when a later attach takes input
      if (waitList.pane !== null && (message.type === "pty-exit" || message.type === "error")
        && (message.pane_id === undefined || message.pane_id === waitList.pane)) failResume();
      if (message.type === "output-recovering" || (message.type === "input-ready" && message.ready === false)) {
        recovery.start(message.pane_id, message.type);
        setOutputReady(false);
        setParsedTarget(undefined);
      } else if (message.type === "input-ready") recovery.ready(message.pane_id);
      if (message.type === "pty-data") {
        if (message.pane_id !== paneRef.current || releasedRef.current) return;
        if (chatMountedRef.current) chatOutputRef.current?.();
        // raw pty bytes: append, never repaint, so xterm keeps the screen and selection
        const acknowledge = socket.outputAcknowledgement(message);
        const owner = message.pane_id;
        const seq = outputSeq!;
        if (message.replay === true) recovery.replay(owner);
        const generation = m.outputGeneration;
        const lifetime = recovery.lifetime;
        const target = outputTargetRef.current;
        const receivedGrid = gridRevision;
        const gridMatches = (): boolean => {
          if (receivedGrid !== gridRevision) return false;
          const shared = sharedGridRef.current;
          return shared === null || (shared.cols === term.cols && shared.rows === term.rows);
        };
        const data = message.data;
        let stamp: FrameStamp;
        m.onOutputGrid("stamp", () => {
          if (generation === m.outputGeneration) stamp = frameGateRef.current.enqueue(data, gridMatches());
        });
        writeOutput(data, message.replay === true, () => {
          if (m.disposed) return;
          term.noteOutputParsed(seq);
          if (paneRef.current !== owner || generation !== m.outputGeneration) {
            modifyOtherKeysRef.current = 0;
            return;
          }
          if (recovery.current(owner, lifetime)) {
            if (presentedRef.current) releaseViews();
            setOutputReady(true);
            setParsedTarget(target);
          }
          followCursor();
          const currentOutput = recovery.current(owner, lifetime);
          const frameGate = frameGateRef.current;
          const frameSettled = frameGate.settle(stamp, currentOutput && gridMatches());
          // A masked prompt does not close the grid: a desktop answers it there, as in any terminal,
          // and the masked input stands by for a phone (#1031). onData keeps what is typed then out
          // of every draft.
          // A boundary is enough to find a prompt, but only a settled redraw of this grid can dismiss it.
          // A herdr-core pane's stream is the program's own bytes, with no frame of herdr's to wait for: a program
          // that opened a synchronized update and never closed it (a TUI killed mid-draw, `cat` of a raw log)
          // would leave every later chunk inside one, and a later prompt unread
          const coreOutput = socket.hasTerminalHistory();
          if (stamp.boundary || coreOutput) {
            const live = !currentOutput || message.replay === true ? null : coreOutput ? "core" : demoBuild() ? "demo" : "terminal";
            const mayDismiss = frameGate.canDismissPrompt(stamp, live);
            const settled = mayDismiss || (frameGate.reflowing && "reflow");
            const readPrompt = (): void => {
              const prompt = secretScreen.read(owner, settled);
              secretRef.current = prompt;
              if (m.promptUnknownFor === owner && mayDismiss) m.promptUnknownFor = null;
              showSecret(owner, prompt);
            };
            // a flood of chunks with no prompt seen reads the screen a few times, not once a chunk, and never after its
            // pane or stream changed; once a prompt is seen every chunk is read, as the screens in between tell its answer
            if (coreOutput && secretScreen.idle()) promptReads.read(() => { if (!m.disposed && paneRef.current === owner && generation === m.outputGeneration) readPrompt(); });
            else {
              promptReads.now();
              readPrompt();
            }
          }
          syncStdin();
          if (frameSettled) {
            onInputRowFrameRef.current();
            if (typeof __HERDR_TEST_HOOKS__ === "boolean" && __HERDR_TEST_HOOKS__ && stamp.synchronized && message.flow) {
              // The write callback has parsed the complete synchronized update in this xterm grid.
              host.dispatchEvent(new CustomEvent("ovis:test-terminal-frame", { bubbles: true,
                detail: { pane: owner, cols: term.cols, rows: term.rows, replay: message.replay === true, stream: message.flow.stream_id } }));
            }
          }
        }, false, acknowledge, { pane: owner, generation, lifetime });
      } else if (message.type === "watch-data") {
        if (message.pane_id !== paneRef.current || !releasedRef.current || !watchingRef.current) return;
        if (!presentedRef.current) {
          if (m.viewBuffer !== null && m.viewBytes + message.data.length <= VIEW_BUFFER_MAX) {
            m.viewBuffer.push(message.data);
            m.viewBytes += message.data.length;
          } else {
            if (m.viewBuffer !== null) m.viewDropped = true;
            m.viewBuffer = null;
          }
          return;
        }
        const owner = message.pane_id;
        // a masked prompt drawn while the tab only watches: what is typed to take the pane back is not kept for it
        const stream = m.outputOwner;
        m.unreadWatched = m.unreadWatched?.pane === owner && m.unreadWatched.owner === stream ? { ...m.unreadWatched, frames: m.unreadWatched.frames + 1 } : { pane: owner, owner: stream, frames: 1 };
        const seq = outputSeq!;
        writeOutput(message.data, false, () => {
          term.noteOutputParsed(seq);
          if (m.unreadWatched?.pane === owner && m.unreadWatched.owner === stream) m.unreadWatched = m.unreadWatched.frames > 1 ? { ...m.unreadWatched, frames: m.unreadWatched.frames - 1 } : null;
          if (!m.disposed && paneRef.current === owner && releasedRef.current) secretRef.current = secretScreen.read(owner);
        });
      } else if (message.type === "watch-end") {
        if (message.pane_id === paneRef.current) setWatching(false);
      } else if (message.type === "attach-resumed") {
        if (message.pane_id === paneRef.current) {
          setHeld(false);
          syncStdin();
        }
      } else if (message.type === "pty-exit") {
        // an ended pane takes no input: a file dropped on it must not upload and paste either
        // held input stays: the server also says pty-exit when herdr restarts or an attach fails,
        // and the same pane comes back; only the user sends or discards it
        if (message.pane_id === paneRef.current) {
          socket.flushOutputAck(message.pane_id);
          failedScreen = null;
          setEnded(true);
          term.options.disableStdin = true;
        }
      } else if (message.type === "role-ack") {
        // the server is the authority on the role; only after this ack may an
        // interact client reclaim the shared grid it stopped owning (a tab out of use
        // reclaims it when the user comes back: the refit below)
        cancelTouchRef.current();
        const nowObserving = message.mode === "observe";
        // text still pending in the editor was composed without the role: it is committed while
        // observing still refuses it, so the next accepted key cannot carry it into the pane
        const promoted = observeRef.current && !nowObserving;
        if (promoted) commitPendingText();
        observeRef.current = nowObserving;
        if (nowObserving) cancelCopy();
        if (nowObserving) {
          term.options.fontSize = baseFontRef.current;
          fitLineHeight(term);
        }
        setObserving(nowObserving);
        syncInputViewport();
        syncStdin();
        onRoleAckRef.current?.(message.mode);
        const fitting = paneRef.current && socket.offersWindowsFit(paneRef.current);
        if (!nowObserving && (!fixedGridRef.current || (promoted && fitting)) && !chatViewRef.current && keepWidthRef?.current !== true && inUse() && !keyboardHolds(true)) {
          try {
            fit.fit();
            fitted();
          } catch {
          }
          const pane = paneRef.current;
          if (pane && sizesPty()) {
            if (promoted && fitting) socket.attach(pane, term.cols, term.rows, false, true);
            else socket.resize(pane, term.cols, term.rows, true);
          }
        }
        m.panned = false;
        fold.sync();
        followCursor();
      } else if (message.type === "pane-geometry") {
        // another client sized the pane: whoever drives it may type into it
        if (message.pane_id === paneRef.current && (message.cols !== term.cols || message.rows !== term.rows)) m.foreignGrids++;
        // observe clients adopt the pty's grid; interact clients drive it and ignore this,
        // unless the grid is fixed (nobody here drives it) or a herdr-core pty is kept at another size
        if (message.pane_id !== paneRef.current) return;
        if (message.windows_fit) m.nativeFitPane = message.pane_id;
        else if (message.fixed) m.nativeFitPane = null;
        const wasFixed = fixedGridRef.current;
        if (message.fixed === false && wasFixed) {
          fixedGridRef.current = false;
          syncInputViewport();
        }
        if (message.fixed) {
          fixedGridRef.current = true;
          term.options.fontSize = baseFontRef.current;
          fitLineHeight(term);
          syncInputViewport();
        }
        const before = sharedGridRef.current;
        sharedGridRef.current = { cols: message.cols, rows: message.rows };
        // the pty took a new size: herdr may draw the old screen reflowed before the agent redraws (lib/inputRow.ts FrameGate)
        if (before !== null && (before.cols !== message.cols || before.rows !== message.rows)) {
          gridRevision++;
          if (!message.fixed) frameGateRef.current.reflowed();
        }
        const drives = () => !adopted() && !chatViewRef.current;
        if (drives() && m.keyboardHeld) m.heldForce = true;
        const generation = m.outputGeneration;
        const applyGrid = () => {
          if (generation !== m.outputGeneration || !adoptPaneGrid(term, message, wasFixed, drives() && !m.keyboardHeld)) return false;
          m.panned = false;
          fold.sync();
          followCursor();
          return true;
        };
        if (drives() && !m.keyboardHeld) {
          if (!applyGrid()) return;
        } else m.onOutputGrid("resize", applyGrid);
      } else if (message.type === "error") {
        if (message.code === "input_not_ready" || message.code === "input_failed") {
          if (message.pane_id === paneRef.current) setInputError(message.message);
          return;
        }
        if (message.code === "attach_held") {
          if (message.pane_id !== undefined && message.pane_id !== paneRef.current) return;
          // not an end: the server attaches as soon as the other bridge lets go
          invalidateArrowModes();
          setHeld(true);
          setOutputReady(false);
          term.options.disableStdin = true;
          setConnected(socket.connected);
          return;
        }
        if (message.code === "attach_failed") {
          if (message.pane_id !== undefined && message.pane_id !== paneRef.current) return;
          invalidateArrowModes();
          failedScreen = null;
          setOutputError(t("herdr could not be started on the server, so this terminal cannot attach. Put herdr on the server's PATH or set OVIS_HERDR_BIN to its full path."));
          setEnded(true);
          term.options.disableStdin = true;
          setConnected(socket.connected);
          return;
        }
        if (message.code === "terminal_unsupported") {
          if (message.pane_id !== undefined && message.pane_id !== paneRef.current) return;
          invalidateArrowModes();
          failedScreen = null;
          setUnsupported(true);
          term.options.disableStdin = true;
          setConnected(socket.connected);
          return;
        }
        if (message.code === "output_stalled" || message.code === "attach_conflict" || message.code === "terminal_screen_unavailable") {
          if (message.pane_id !== undefined && message.pane_id !== paneRef.current) return;
          invalidateArrowModes();
          stalledRef.current = message.code === "output_stalled";
          failedScreen = message.code === "terminal_screen_unavailable" ? outputTargetRef.current : null;
          setOutputError(message.code === "terminal_screen_unavailable"
            ? t("This terminal could not be drawn. Reload the page to try again.") : message.message);
          setEnded(true);
          setConnected(false);
          term.options.disableStdin = true;
          // a frozen page reads the close after it is shown again, often after back() ran: the
          // stop belongs to the time it was put away, so attach again now (see back())
          if (message.code === "output_stalled" && socket.stoppedWhileHidden && inUse()) {
            queueMicrotask(() => {
              if (!m.disposed && stalledRef.current && socket.stoppedWhileHidden && inUse()) reattachRef.current();
            });
          }
          return;
        }
        writeOutput(`\r\n\u001b[31m[Ovis] ${message.code}: ${message.message}\u001b[0m\r\n`);
      }
      setConnected(socket.connected);
      setConversationPushes(socket.conversationPushes());
    });
    offCarrier = socket.onCarrier((notice) => { setConnected(socket.connected); if (notice.state !== "up") waitList.carrier(notice); });
    // an input frame left for the pane: only a pending guess needs the next frame to tell whether it was this page's typing, and erase it if not
    offInput = socket.onInputSent((pane) => { if (pane === paneRef.current && term.predictionPending()) term.refresh(); });
    offDisconnect = session.onDisconnect(() => {
      // the screen still shows what was parsed: its prompt decides what is kept of the typing the connection lost and
      // of what is typed while it is down. A watched prompt is asked for before retireOutput forgets which watched
      // frames were unread, and kept as the screen's prompt until the next connection's output is read
      promptReads.now();
      const watchedSecret = watchedPrompt(paneRef.current);
      if (watchedSecret) secretRef.current = secretScreen.peek();
      cancelTouchRef.current();
      rereadHerdrUi = true;
      clearModifiers();
      pendingScopeRef.current = session.scope;
      pendingEpochRef.current = session.epoch;
      m.outputGeneration++;
      recovery.retire(null);
      retireOutputRef.current();
      setOutputReady(false);
      m.inputWasReady = false;
      setInputReady(false);
      setConnected(false);
      setConversationPushes(false);
      // the reconnect attaches afresh: it says attach_held again if the other bridge still has
      // the pane, and a pane it gets straight away sends no attach-resumed to clear this
      setHeld(false);
      modifyOtherKeysRef.current = 0;
      // typing that waited for an idle pane's new attach is held for review, never sent after the reconnect
      failResume();
      // typing the server never confirmed may not have reached the pane: held for review ahead of
      // anything typed since, never in a draft while a masked prompt is on screen (#2587)
      const current = paneRef.current;
      const lost = current === null ? [] : socket.takeUnconfirmedInput(current);
      // a key sent as a password that the server never confirmed may not have arrived: said, as nothing of it is kept
      if (current !== null && socket.takeUnconfirmedSecrets(current) > 0) {
        const t = tRef.current;
        setInputError(t("A key may not have reached the terminal: the connection ended before it was confirmed."));
      }
      promptReads.now();
      if (current !== null && secretRef.current === null && !draftIsEmpty(holdBefore(lost, EMPTY_DRAFT))) {
        const samePane = draftPaneRef.current === current;
        draftPaneRef.current = current;
        setDraft((prev) => holdBefore(lost, samePane ? prev : EMPTY_DRAFT));
        draftHeldForRef.current = current;
      }
    });
  };
  const detach = (): void => {
    if (paneRef.current !== null) socket.flushOutputAck(paneRef.current);
    offDisconnect?.();
    offCarrier?.();
    offInput?.();
    off?.();
  };
  return { attach, detach };
}
