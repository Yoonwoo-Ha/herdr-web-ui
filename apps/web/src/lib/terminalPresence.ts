import { pendingMessages } from "./pendingMessages.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { terminalScreen } from "./terminalScreen.ts";
import { RELEASE_AFTER_MS, IDLE_RELEASE_MS, afterSwitch, holdViews, inUse, takeKeptCoreGrid, setTerminalTimeout, dropViewChange } from "./paneTerminalShared.ts";
import { TERMINAL_FAILED_EVENT, type TerminalFailure } from "./ghostty/terminal.ts";
import type { TerminalMount, Disposable } from "./terminalMountContext.ts";

const USER_EVENTS = ["keydown", "beforeinput", "paste", "compositionstart", "compositionend", "pointerdown"] as const;

/**
 * Whether this tab holds its pane, made inside the terminal mount's effect: a tab out of use or idle lets go of the pane
 * (release) and may watch it read-only, and takes it back (resume) when the user returns, types, clicks or comes back
 * to the window; a stopped or failed terminal attaches again.
 */
export function createPresence(m: TerminalMount) {
  const { host, term, fit, socket, promptReads, keepsCoreGrid, mirrorOnly, keyboardHolds, fitted, writeOutput, retireOutput, syncHistory, invalidateArrowModes, recovery, failResume, startResume, adoptTypeAhead, noteActivity, armIdle } = m;
  const { cachedRef, watchedRef, cachedReleaseRef, cancelLeaveRef, cancelTouchRef, chatViewRef, coarseRef, composingRef, compositionCommitPendingRef, deferAttachRef, endedRef, findOpenRef, fixedGridRef, followCursorRef, followRef, keepWidthRef, frameGateRef, heldRef, leaveRef, machineId, mirroredRef, modifyOtherKeysRef, observeRef, paneRef, pendingEpochRef, pendingScopeRef, pendingSubmissionsRef, presentationRef, presentedRef, reassertIfStaleRef, reattachRef, releaseAwayRef, idleReleaseRef, setIdleView, releaseRef, releasedRef, secretRef, setEnded, setHeld, setInputReady, setOutputError, setOutputReady, setReleased, setWatching, setViewHeld, sharedGridRef, shownRef, sizesPty, stackRef, stalledRef, submitRetention, tRef, watchingRef } = m.deps;
  let viewPane: string | null = null;
  let offBeforeReplay: (() => void) | null = null;
  let offResizeSent: (() => void) | null = null;
  let onWatchedResize: Disposable | null = null;
  // The pty is shared per pane: a client on another device (typically a phone)
  // resizes it to its own geometry, and this tab's viewport never changed, so
  // the ResizeObserver above stays silent and the pane is left at the other
  // device's size. Re-assert our geometry whenever the user comes back to this
  // tab: its window takes the focus, or it turns visible with the focus. Observe
  // connections never do this: they own no geometry to re-assert.
  const refit = (): void => {
    const current = paneRef.current;
    if (!current || observeRef.current || (fixedGridRef.current && !socket.canRequestWindowsFit(current)) || heldRef.current
      || chatViewRef.current || !sizesPty() || keyboardHolds(true)) return;
    try {
      fit.fit();
      fitted();
    } catch {
      return;
    }
    socket.resize(current, term.cols, term.rows, true);
  };
  // herdr holds a pane at the size of a `terminal attach` for as long as one is attached, and its
  // own TUI cannot take it back (0.9.3): this window, left open behind it, kept the pane at the
  // window's size, and the TUI drew it cut off at its split's edge with its bottom rows out of
  // reach. So a tab out of use lets go of its pane: once the last attach ends, herdr gives the
  // pane back to its TUI. The tab attaches again when the user is back. A message queued here
  // goes out through this tab's attach, so the tab keeps the pane until the message has gone; a
  // mirrored pane holds no attach, and a page inside another page (the site's demo) has the
  // focus only while it is clicked into.
  const embedded = window.self !== window.top;
  const queueWaits = (pane: string): boolean => {
    if (submitRetention?.has(pane)) return true;
    if ([...pendingSubmissionsRef.current].some((submission) => submission.pane === pane
      && submission.socket === socket && submission.epoch === pendingEpochRef.current)) return true;
    const owner = paneStorageId(machineId, pane);
    return pendingMessages.read(owner).some((message) => pendingMessages.isOwned(owner, message.id, pendingScopeRef.current)
      && (message.state === "queued" || message.state === "sending"));
  };
  let releaseTimer: number | null = null;
  let queueHeld = false;
  const cancelLeave = (): void => {
    if (releaseTimer !== null) window.clearTimeout(releaseTimer);
    releaseTimer = null;
    queueHeld = false;
    m.idleReleased = false;
    setIdleView(false);
    failResume();
  };
  const release = (idle = false): void => {
    cancelLeave();
    const current = paneRef.current;
    if (!current || embedded || mirrorOnly(current) || fixedGridRef.current) return;
    if (cachedRef.current && releasedRef.current) {
      afterSwitch(reconcileView);
      return;
    }
    if (releasedRef.current || (!idle && !cachedRef.current
      && (!(releaseAwayRef.current || hiddenOnTouch()) || inUse() || endedRef.current))) return;
    if (queueWaits(current)) {
      queueHeld = !idle;
      return;
    }
    socket.detach(current);
    // the attach's output is over: what is still queued has no ACK to send and copies nothing
    retireOutput();
    // The server's detach receipt holds pending input on this still-live PC connection.
    setReleased(true);
    cachedReleaseRef.current = cachedRef.current;
    if (!cachedRef.current) watch(current);
    else afterSwitch(reconcileView);
    if (idle) {
      m.inputWasReady = false;
      m.idleReleased = true;
      setIdleView(true);
    }
  };
  const idleCheck = (): void => {
    m.idleTimer = null;
    const pane = paneRef.current;
    if (m.disposed || !pane || releasedRef.current) return;
    const quiet = performance.now() - m.lastActivity;
    if (quiet < IDLE_RELEASE_MS) {
      armIdle(IDLE_RELEASE_MS - quiet);
      return;
    }
    if (!idleReleaseRef.current || embedded || mirrorOnly(pane) || fixedGridRef.current || observeRef.current
      || heldRef.current || stalledRef.current || endedRef.current || chatViewRef.current || followRef.current
      || cachedRef.current || !shownRef.current || !presentedRef.current || !socket.featuresListed() || !socket.canWatch() || findOpenRef.current
      || composingRef.current || compositionCommitPendingRef.current || secretRef.current !== null || terminalScreen(term).hasSelection()
      || queueWaits(pane)) {
      noteActivity();
      armIdle();
      return;
    }
    release(true);
  };
  // A hidden page cannot draw a view: the browser holds its frames until the page is shown,
  // then parses the whole burst at once (the return's freeze), while the unacknowledged
  // server queue grows until the socket is closed (4008) on a weak link.
  const stopWatch = (): void => {
    if (viewPane !== null && watchingRef.current) {
      socket.unwatch(viewPane);
      setWatching(false);
      if (!cachedRef.current) setViewHeld(true);
    }
    if (m.viewBuffer !== null) m.viewDropped = true;
    m.viewBuffer = null;
    m.viewBytes = 0;
  };
  const watch = (pane: string): void => {
    // a bridge without a read-only view (herdr-core) has nothing to start the screen again from:
    // the pane keeps its last screen until the next attach, which resets it (resume)
    if (!socket.canWatch()) {
      setWatching(false);
      return;
    }
    if (document.visibilityState === "hidden") {
      setViewHeld(true);
      return;
    }
    const generation = ++m.outputGeneration;
    viewPane = pane;
    if (!presentedRef.current) {
      m.viewBuffer = ["\x1bc"];
      m.viewBytes = 2;
      modifyOtherKeysRef.current = 0;
      setWatching(socket.watch(pane, term.cols, term.rows));
      return;
    }
    // Reset in stream order: the attach's queued writes must not draw over the view.
    writeOutput("\x1bc", false, () => {
      if (m.disposed || paneRef.current !== pane || generation !== m.outputGeneration) return;
      modifyOtherKeysRef.current = 0;
    });
    modifyOtherKeysRef.current = 0;
    setWatching(socket.watch(pane, term.cols, term.rows));
  };
  const reconcileView = (): void => {
    const current = paneRef.current;
    if (m.disposed || !current || !cachedRef.current || !releasedRef.current) return;
    const keep = cachedReleaseRef.current && watchedRef.current && inUse() && !releaseAwayRef.current && socket.canWatch();
    if (keep && !watchingRef.current) watch(current);
    else if (!keep && watchingRef.current) { socket.unwatch(viewPane ?? current); setWatching(false); }
  };
  // keep_size prevents resizing an existing attach, but a fresh sidecar still sizes the pane.
  // The client cannot distinguish those cases atomically, so both watch until the user returns.
  const deferAttach = (pane: string): boolean => {
    m.deferredAttach = false;
    if (inUse() && !cachedRef.current || embedded || mirrorOnly(pane) || fixedGridRef.current || queueWaits(pane) || !socket.canWatch()) return false;
    cancelLeave();
    m.deferredAttach = true;
    setReleased(true);
    cachedReleaseRef.current = false;
    if (!cachedRef.current && mirroredRef.current !== null) watch(pane);
    return true;
  };
  // a size the pty has already (a window coming back with nobody else sizing the pane) is no resize: nothing to hold for
  const resume = (): void => {
    if (!presentedRef.current) return;
    m.deferredAttach = false;
    setReleased(false);
    const current = paneRef.current;
    if (!current) return;
    if (watchingRef.current) socket.unwatch(viewPane ?? current);
    setWatching(false);
    // A fresh attach says attach_held again if needed; success does not send attach-resumed.
    const wasHeld = heldRef.current;
    setHeld(false);
    // and what the hold closed opens with it: the key that takes the pane back, and those typed before the new
    // attach's screen is drawn, go where typing goes now (onData) instead of being dropped by the terminal. Taken as
    // a password until that screen is read: sent to the pane or told, never put in a draft
    if (wasHeld) {
      term.options.disableStdin = observeRef.current || endedRef.current;
      m.promptUnknownFor = current;
    }
    const generation = ++m.outputGeneration;
    invalidateArrowModes();
    recovery.retire(null);
    // Reset in stream order: synchronous reset would let old queued writes draw afterward.
    // A frame the old stream left open is not the new one's.
    frameGateRef.current.reset();
    const drewView = m.viewBuffer !== null && m.viewBuffer.length > 1;
    // A hidden watch seeds viewBuffer with a single "\x1bc" header without touching the terminal.
    // When returning before any watch output arrived (and nothing was dropped), the cached screen is
    // still intact: avoid wiping it blank while the new attach reconnects in the background.
    const viewReset = m.viewDropped;
    if (drewView && m.viewBuffer !== null) {
      // marked replay: a copy request in it was answered when it was new (OSC 52 above)
      writeOutput(m.viewBuffer.join(""), true, () => {
        if (!m.disposed && paneRef.current === current) modifyOtherKeysRef.current = 0;
      }, true);
    }
    m.viewBuffer = null;
    m.viewBytes = 0;
    holdViews();
    if (!cachedReleaseRef.current || viewReset && !drewView) {
      writeOutput("\x1bc", false, () => {
        if (m.disposed || paneRef.current !== current || generation !== m.outputGeneration) return;
        modifyOtherKeysRef.current = 0;
      });
      modifyOtherKeysRef.current = 0;
    }
    cachedReleaseRef.current = false;
    m.viewDropped = false;
    m.unreadyRetainStretch = null;
    setInputReady(false);
    setOutputReady(false);
    const keepingWidth = keepWidthRef?.current === true;
    if (!observeRef.current && !chatViewRef.current && shownRef.current && !keepingWidth && !keyboardHolds(true)) {
      try {
        fit.fit();
        fitted();
      } catch {
      }
    }
    const away = !inUse();
    adoptTypeAhead(current);
    syncHistory();
    socket.attach(current, term.cols, term.rows, chatViewRef.current || away || !shownRef.current || followRef.current || keepingWidth || m.keyboardHeld, true);
    if (away) leave();
  };
  const leave = (): void => {
    if (m.idleReleased) {
      m.idleReleased = false;
      setIdleView(false);
    }
    if (cachedRef.current) { release(); return; }
    const current = paneRef.current;
    if (current && !observeRef.current && !fixedGridRef.current) socket.keepSize(current, document.visibilityState === "hidden");
    if (!m.keyboardHeld && takeKeptCoreGrid(term, socket, current, sharedGridRef.current)) followCursorRef.current();
    if (releaseAwayRef.current && releaseTimer === null && !releasedRef.current) releaseTimer = setTerminalTimeout(() => {
      if (paneRef.current === current) release();
    }, RELEASE_AFTER_MS);
    if (hiddenOnTouch()) release();
  };
  // The PC's connection stopped on an overload close (4008), or an attach conflicted: attach again
  // in place, as a pane pick does. The attach reconnects, and the connection's open replays every
  // pane this PC has attached; their snapshot clears what is left of the notice.
  let terminalGaveUp = false;
  const reattach = (): void => {
    if (!presentedRef.current || !paneRef.current) return;
    stalledRef.current = false;
    // a terminal that gave up keeps saying so whatever brings the pane back
    setOutputError(terminalGaveUp ? tRef.current("This terminal could not be drawn. Reload the page to try again.") : null);
    setEnded(false);
    resume();
    term.options.disableStdin = observeRef.current || heldRef.current;
  };
  // the server replays a pane only to an attach that is new: the pane lets go first, so a terminal that started over
  // is drawn from the pane's screen, not left blank until the program writes again
  let redrawOnReturn = false;
  const redrawFresh = (): void => {
    redrawOnReturn = false;
    const current = paneRef.current;
    if (current && !mirroredRef.current && !releasedRef.current) {
      socket.detach(current);
      retireOutput();
    }
    reattach();
  };
  // libghostty stopped drawing: the terminal starts over with a new engine and the pane is attached again, so the
  // server draws it anew; once it gives up, the pane says so and takes no typing a blank grid would hide
  const onTerminalFailed = (event: Event): void => {
    if ((event as CustomEvent<TerminalFailure>).detail.restarting) {
      // a pane put away is attached again when it is shown (back)
      if (!presentedRef.current) { redrawOnReturn = true; return; }
      redrawFresh();
      return;
    }
    terminalGaveUp = true;
    const t = tRef.current; // the language of now, not of the attach
    setOutputError(t("This terminal could not be drawn. Reload the page to try again."));
    term.options.disableStdin = true;
  };
  const back = (): void => {
    if (!presentedRef.current) {
      if (cachedRef.current && releasedRef.current) release();
      return;
    }
    noteActivity();
    // the key, click or paste that takes an idle pane back is held with what follows it until the attach
    // takes input; offline, typing is held for review as before (nothing goes by itself after a disconnect)
    const resumeFor = m.idleReleased && releasedRef.current && socket.connected ? paneRef.current : null;
    cancelLeave();
    if (resumeFor !== null) startResume(resumeFor);
    // A pane that kept its attach while put away (a queued message, a mirror) stopped because its
    // frozen page sent no ACKs, not because this device is too slow: coming back attaches again,
    // once. A stop while the page stays in use is final (no reconnect loop).
    if (redrawOnReturn) redrawFresh();
    else if (stalledRef.current && socket.stoppedWhileHidden && inUse()) reattach();
    else if (releasedRef.current) resume();
    else refit();
  };
  // A phone or tablet put away lets go of the pane at once, whatever the setting: its page can
  // freeze before a timer runs, and its attach would keep herdr's own window at the phone's size.
  const hiddenOnTouch = (): boolean => coarseRef.current && document.visibilityState === "hidden";
  const onVisibility = (): void => {
    const pane = paneRef.current;
    if (document.visibilityState === "hidden") {
      stopWatch();
      // a page put away ends the swipe, as the browser cancels its touches: no glide waits for it to come back
      cancelTouchRef.current();
    }
    if (inUse()) back();
    else {
      leave();
      if (hiddenOnTouch()) release();
      else if (document.visibilityState === "visible" && pane && releasedRef.current && !cachedRef.current
        && !watchingRef.current && (mirroredRef.current === false || m.nativeFitPane === pane) && presentedRef.current) watch(pane);
    }
  };
  // Another device can size the pty while this window keeps its focus (a phone used beside a
  // PC left in front): no focus event comes back here, so a click or key in this terminal
  // takes the pane back to this window's grid.
  // Only input meant for the terminal itself: a press or key in the find bar or the key bar,
  // a right-click for the pane menu, a held key's repeats or an IME composition
  // must not resize the pty under the other device.
  // A phone's own input paths sit outside the grid (the input line, its Send and Enter, a key the
  // key bar sends, not a press on it), so they call this before they send: the reply is then
  // drawn for the grid that shows it.
  const reassertIfStale = (): void => {
    noteActivity();
    if (m.idleReleased && releasedRef.current) {
      back();
      return;
    }
    const shared = sharedGridRef.current;
    if (!shared || releasedRef.current || !inUse()) return;
    if ((keepsCoreGrid() && sizesPty()) || shared.cols !== term.cols || shared.rows !== term.rows
      || (paneRef.current && socket.canRequestWindowsFit(paneRef.current))) refit();
  };
  const reclaim = (event: Event): void => {
    if (!(event.target instanceof Node) || !term.element?.contains(event.target)) return;
    noteActivity();
    // an IME's first key comes before compositionstart, with isComposing still false (keyCode 229)
    if (event instanceof KeyboardEvent && (event.repeat || event.isComposing || event.keyCode === 229 || composingRef.current || compositionCommitPendingRef.current)) return;
    if (event instanceof PointerEvent && event.button !== 0) return;
    if (releasedRef.current) back();
    else reassertIfStale();
  };
  const onPointer = (event: PointerEvent): void => {
    const inStack = stackRef.current?.contains(event.target as Node) ?? false;
    if (inStack) noteActivity();
    if (releasedRef.current && inStack) back();
    else reclaim(event);
  };
  // Text that comes with no key first (a paste from the menu, an IME's composition, a phone keyboard's input) is
  // typing too: it takes an idle pane back before xterm reads it, so onData holds it for the new attach.
  const onTyping = (event: Event): void => {
    if (!(event.target instanceof Node) || !term.element?.contains(event.target)) return;
    noteActivity();
    if (m.idleReleased && releasedRef.current) back();
  };
  const onWheelActivity = (): void => noteActivity();
  // Whatever the user gives the page (a key here, in the input line or the composer, a paste, a composition, a press on
  // a button) first reads the prompt a waiting read is for, so nothing is judged on an older screen than the one parsed
  const onUserEvent = (): void => promptReads.now();
  const attach = (): void => {
    cancelLeaveRef.current = cancelLeave;
    deferAttachRef.current = deferAttach;
    offBeforeReplay = socket.onBeforeReplay(() => {
      const pane = paneRef.current;
      if (!pane || releasedRef.current) return;
      if (deferAttach(pane)) socket.detach(pane);
    });
    offResizeSent = socket.onResizeSent((pane, cols, rows) => {
      const shared = sharedGridRef.current;
      if (pane === paneRef.current && (shared?.cols !== cols || shared.rows !== rows)) term.resizeSent();
    });
    releaseRef.current = () => { if (queueHeld) release(); };
    onWatchedResize = term.onResize(({ cols, rows }) => {
      const current = paneRef.current;
      if (!current || !releasedRef.current || !watchingRef.current) return;
      if (m.pinch) m.pinchWatchPending = true;
      else socket.watch(current, cols, rows);
    });
    leaveRef.current = leave;
    reattachRef.current = reattach;
    host.addEventListener(TERMINAL_FAILED_EVENT, onTerminalFailed);
    presentationRef.current = () => {
      if (cachedRef.current) release();
      else if (presentedRef.current && releasedRef.current) {
        if (inUse() || mirrorOnly(paneRef.current)) back();
        else if ((cachedReleaseRef.current || m.deferredAttach && !watchingRef.current) && paneRef.current) {
          if (!deferAttach(paneRef.current)) back();
        }
        else if (paneRef.current && !watchingRef.current) watch(paneRef.current);
      } else if (presentedRef.current && inUse() && paneRef.current && !observeRef.current) {
        socket.keepSize(paneRef.current, !shownRef.current || keepWidthRef?.current === true);
        refit();
      }
    };
    reassertIfStaleRef.current = reassertIfStale;
    for (const type of USER_EVENTS) window.addEventListener(type, onUserEvent, { capture: true });
    window.addEventListener("focus", back);
    window.addEventListener("blur", leave);
    window.addEventListener("pointerdown", onPointer, { capture: true });
    window.addEventListener("keydown", reclaim, { capture: true });
    window.addEventListener("beforeinput", onTyping, { capture: true });
    window.addEventListener("paste", onTyping, { capture: true });
    window.addEventListener("compositionstart", onTyping, { capture: true });
    host.addEventListener("wheel", onWheelActivity, { capture: true, passive: true });
    document.addEventListener("visibilitychange", onVisibility);
  };
  const detach = (): void => {
    if (releaseTimer !== null) window.clearTimeout(releaseTimer);
    if (m.idleTimer !== null) window.clearTimeout(m.idleTimer);
    for (const type of USER_EVENTS) window.removeEventListener(type, onUserEvent, { capture: true });
    dropViewChange(reconcileView);
    releaseRef.current = () => {};
    presentationRef.current = () => {};
    leaveRef.current = () => {};
    cancelLeaveRef.current = () => {};
    reattachRef.current = () => {};
    host.removeEventListener(TERMINAL_FAILED_EVENT, onTerminalFailed);
    deferAttachRef.current = () => false;
    offBeforeReplay?.();
    offResizeSent?.();
    onWatchedResize?.dispose();
    window.removeEventListener("focus", back);
    window.removeEventListener("blur", leave);
    window.removeEventListener("pointerdown", onPointer, { capture: true });
    window.removeEventListener("keydown", reclaim, { capture: true });
    window.removeEventListener("beforeinput", onTyping, { capture: true });
    window.removeEventListener("paste", onTyping, { capture: true });
    window.removeEventListener("compositionstart", onTyping, { capture: true });
    host.removeEventListener("wheel", onWheelActivity, { capture: true });
    reassertIfStaleRef.current = () => undefined;
    document.removeEventListener("visibilitychange", onVisibility);
  };
  return { attach, detach, refit, release, idleCheck, resume };
}
