import { useLayoutEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { SettledCursor } from "../../../../packages/terminal/ghostty/settledCursor.ts";
import { HerdrSocket } from "./ws.ts";
import { PaneWaitList, RESUME_HOLD_HINT_MS } from "./paneWaitList.ts";
import { MachineSession, type MachineMessage, type MachineSessionRegistry } from "./machineSession.ts";
import { terminalChord, NO_STICKY_MODIFIERS, type StickyModifiers } from "../../../../packages/terminal/keys.ts";
import type { InputDraft } from "./draft.ts";
import { FrameGate } from "./inputRow.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import type { ClientRole } from "../../../../packages/protocol/protocol.ts";
import type { ConversationDeltaFrame } from "./conversationStream.ts";
import { TERMINAL_LINE_HEIGHT_DEFAULT_DESKTOP, type Settings } from "./settings-model.ts";
import type { TerminalColors } from "./themes.ts";
import { isFontSettled, measurableFontStack, openingFontStack, TERMINAL_FONT_STACK, terminalFontStack } from "./fontFamily.ts";
import type { Translate } from "./i18n.ts";
import { isMacPlatform } from "./shortcuts.ts";
import { keyboardHoldsGrid, keyboardUp, onKeyboardChange } from "../../../../packages/terminal/keyboard.ts";
import { fileUriPath } from "../../../../packages/protocol/fileUri.ts";
import { isWebLink, openExternal } from "../../../../next/bridge/lib/externalLink.ts";
import { bareNameLinks, hyperlinkFilter, terminalFileLinkProvider, terminalFileLinks } from "../../../../packages/terminal/terminalSelection/fileLinks.ts";
import { shouldOpenWebPage } from "./webPanel.ts";
import { fitLineHeight } from "../../../../packages/terminal/terminalLineHeight.ts";
import { layoutScroll } from "../../../../packages/terminal/layoutScroll.ts";
import type { TouchSelectionHandles } from "../../../../packages/terminal/touchSelection.ts";
import { attachTerminalWheel, canPanTerminalGrid, oneRowWheel } from "../../../../packages/terminal/terminalWheel.ts";
import { createTerminalFold, wideGridKey, wideGrids } from "../../../../packages/terminal/terminalFold.ts";
import { terminalScreen, viewRows } from "../../../../packages/terminal/terminalScreen.ts";
import { hyperlinkProvider } from "../../../../packages/terminal/ghostty/hyperlinks.ts";
import { visibleTerminalInputBounds } from "./terminalViewport.ts";
import type { PaneSubmitRetention } from "./paneSubmitRetention.ts";
import type { ShortcutOverrides } from "./shortcutBindings.ts";
import { takeTypeAhead, type CaughtKey } from "./typeAhead.ts";
import { RESIZE_SETTLE_MS, IDLE_RELEASE_MS, inUse, keepsCoreGrid as keptCoreGrid, connectedSockets, setTerminalTimeout } from "./paneTerminalShared.ts";
import { isLayoutResizing, onLayoutResizing } from "./resizeHold.ts";
import { herdrUiKnown, loadHerdrUi } from "./herdrUi.ts";
import { GhosttyTerminal, type GhosttyFit } from "../../../../packages/terminal/ghostty/terminal.ts";
import { webLinkProvider } from "../../../../packages/terminal/terminalSelection/webLinks.ts";
import type { TerminalMount, Typed } from "./terminalMountContext.ts";
import { createKeyEntry, createTyping } from "./terminalTyping.ts";
import { createMouseSelection } from "./terminalMouseSelection.ts";
import { createOutputRecovery, createTerminalOutput } from "./terminalOutput.ts";
import { createSessionListeners } from "./terminalSessionListeners.ts";
import { createTouchSelection } from "./terminalTouchSelection.ts";
import { createPresence } from "./terminalPresence.ts";
import type { PredictiveEcho, PredictStatus } from "../../../../packages/terminal/terminalInput/predict.ts";
import { sessionLeases, type LeaseTimers, type SessionLeases } from "../../../../packages/terminal/terminalInput/typingLease.ts";
import { predictionStatus } from "./predictionStatus.ts";

export interface TerminalPasteReview {
  text: string;
  confirm(): void;
}

export type TerminalSelectionOffer = { pane: string; text: string; range: { start: number; end: number } | null; action?: "copy" };

export interface TerminalMountDeps {
  /** the typing lease's clocks: the page's elapsed and wall clocks unless a test drives them */
  leaseTimers?: LeaseTimers;
  activeRef: RefObject<boolean>;
  /** the pane's agent as herdr reports it: OpenCode, and Codex where codexDrag is on, take a plain drag themselves (onMouseDown) */
  agentRef: RefObject<string | null>;
  barKeyRef: RefObject<{ key: string; chord: string | null; } | null>;
  baseFontRef: RefObject<number>;
  pinchingRef: RefObject<boolean>;
  cachedRef: RefObject<boolean>;
  watchedRef: RefObject<boolean>;
  cachedReleaseRef: RefObject<boolean>;
  cancelLeaveRef: RefObject<() => void>;
  cancelTouchRef: RefObject<() => void>;
  chatMountedRef: RefObject<boolean>;
  chatOutputRef: RefObject<(() => void) | null>;
  chatDeltaRef: RefObject<((frame: ConversationDeltaFrame) => void) | null>;
  chatViewRef: RefObject<boolean>;
  clearModifiers: () => void;
  consumeModifiers: () => void;
  clipboardTimerRef: RefObject<number | null>;
  coarseRef: RefObject<boolean>;
  /** sends a pending Safari syllable or dictation phrase as an IME commit, ahead of a chord */
  commitPendingText: () => void;
  composingRef: RefObject<boolean>;
  compositionCommitPendingRef: RefObject<boolean>;
  deferAttachRef: RefObject<(pane: string) => boolean>;
  draftHeldForRef: RefObject<string | null>;
  draftPaneRef: RefObject<string | null>;
  endedRef: RefObject<boolean>;
  findOpenRef: RefObject<boolean>;
  fitRef: RefObject<GhosttyFit | null>;
  fittedRef: RefObject<() => void>;
  fixedGridRef: RefObject<boolean>;
  followCursorRef: RefObject<() => void>;
  followRef: RefObject<boolean>;
  /** Settings -> Terminal -> Terminal display mode: keeps the pane's original width on the PC instead of resizing the pty */
  keepWidthRef?: RefObject<boolean>;
  frameGateRef: RefObject<FrameGate>;
  heldRef: RefObject<boolean>;
  hostRef: RefObject<HTMLDivElement | null>;
  hyperlinksRef: RefObject<ReturnType<typeof hyperlinkFilter>>;
  keyboardHoldsRef: RefObject<(force: boolean) => boolean>;
  keyboardToggleFocusRef: RefObject<boolean>;
  leaveRef: RefObject<() => void>;
  typeAheadRef: RefObject<(pane: string) => void>;
  emptyHistoryRef: RefObject<boolean>;
  lineScroll: RefObject<((lines: number, source?: "touch") => void) | null>;
  machineId: string;
  machineSessions: MachineSessionRegistry | null;
  mirroredRef: RefObject<boolean | null>;
  mirrorWrapRef: RefObject<boolean>;
  modifiersRef: RefObject<StickyModifiers>;
  modifyOtherKeysRef: RefObject<number>;
  noteClipboard: (note: string) => void;
  /** offered when an OSC 52 copy from the pane was blocked outside a user gesture, so one tap can complete it */
  offerClipboardCopy?: (pane: string, text: string) => void;
  observeRef: RefObject<boolean>;
  onChatSuggestion: (pane: string, value: string | null) => void;
  onInputRowFrameRef: RefObject<() => void>;
  onRoleAckRef: RefObject<((mode: ClientRole) => void) | undefined>;
  onServerMessageRef: RefObject<((message: MachineMessage) => void) | undefined>;
  openFileRef: RefObject<((path: string) => void) | null>;
  openWebRef: RefObject<(uri: string, shiftKey: boolean) => boolean>;
  reuseExternalLinkTabRef: RefObject<boolean>;
  osc52AllowedRef: RefObject<boolean>;
  codexDragRef: RefObject<boolean>;
  setTerminalHistory: (keeps: boolean) => void;
  outputTargetRef: RefObject<string>;
  colors: TerminalColors;
  paneRef: RefObject<string | null>;
  pendingEpochRef: RefObject<number>;
  pendingScopeRef: RefObject<string | null>;
  pendingSubmissionsRef: RefObject<Set<{ pane: string; socket: HerdrSocket; epoch: number; }>>;
  pinchBadgeRef: RefObject<HTMLSpanElement | null>;
  pinchStatusRef: RefObject<HTMLSpanElement | null>;
  presentationRef: RefObject<() => void>;
  presentedRef: RefObject<boolean>;
  reassertIfStaleRef: RefObject<() => void>;
  reattachRef: RefObject<() => void>;
  redrawGreeting: () => void;
  releaseAwayRef: RefObject<boolean>;
  idleReleaseRef: RefObject<boolean>;
  setIdleView: (next: boolean) => void;
  setResumeHeld: (held: boolean) => void;
  releaseRef: RefObject<() => void>;
  releasedRef: RefObject<boolean>;
  retireOutputRef: RefObject<() => void>;
  secretRef: RefObject<string | null>;
  /** set here: the masked prompt on screen now, after the prompt read still waiting runs (promptReads.now); what writes
   * a draft asks it first, as React may not have drawn the masked field for a prompt the screen already shows (#5285) */
  secretNowRef: RefObject<() => string | null>;
  sessionRef: RefObject<MachineSession | null>;
  setChatInvalidation: Dispatch<SetStateAction<number>>;
  setChatRefresh: Dispatch<SetStateAction<number>>;
  setChatSent: Dispatch<SetStateAction<number>>;
  setComposing: (active: boolean) => void;
  setConnected: Dispatch<SetStateAction<boolean>>;
  setConnectedBefore: Dispatch<SetStateAction<boolean>>;
  setConversationPushes: Dispatch<SetStateAction<boolean>>;
  setDraft: (value: InputDraft | ((previous: InputDraft) => InputDraft)) => void;
  setEnded: (next: boolean) => void;
  setHeld: (next: boolean) => void;
  setInputError: Dispatch<SetStateAction<string | null>>;
  setInputReady: Dispatch<SetStateAction<boolean>>;
  setObserving: Dispatch<SetStateAction<boolean>>;
  setOutputError: Dispatch<SetStateAction<string | null>>;
  setOutputReady: Dispatch<SetStateAction<boolean>>;
  setParsedTarget: Dispatch<SetStateAction<string | undefined>>;
  setReleased: (next: boolean) => void;
  setSecret: Dispatch<SetStateAction<{ pane: string; prompt: string; unchecked: boolean } | null>>;
  setSelectionQuote: Dispatch<SetStateAction<TerminalSelectionOffer | null>>;
  setTouchHandles: Dispatch<SetStateAction<TouchSelectionHandles | null>>;
  touchHandleDragRef: RefObject<((edge: "start" | "end", phase: "start" | "move" | "end" | "cancel", point?: { clientX: number; clientY: number }) => void) | null>;
  captureNativeSelectTextRef: RefObject<(() => string) | null>;
  setTerminal: Dispatch<SetStateAction<GhosttyTerminal | null>>;
  setUnsupported: Dispatch<SetStateAction<boolean>>;
  setWatching: (next: boolean) => void;
  setViewHeld: (held: boolean) => void;
  sharedGridRef: RefObject<{ cols: number; rows: number; } | null>;
  shortcutSettings: RefObject<ShortcutOverrides>;
  scrollbackBytesRef: RefObject<number>;
  /** Settings > Terminal: typing drawn ahead of its echo, and whether it is underlined (terminalInput/predict.ts) */
  predictiveEchoRef: RefObject<{ mode: PredictiveEcho; underline: boolean }>;
  shownRef: RefObject<boolean>;
  sizesPty: () => boolean;
  socketRef: RefObject<HerdrSocket | null>;
  stackRef: RefObject<HTMLDivElement | null>;
  stalledRef: RefObject<boolean>;
  stopKeyRef: RefObject<number | null>;
  submitRetention: PaneSubmitRetention | null;
  syncNativeScrollRef: RefObject<() => void>;
  t: Translate;
  tRef: RefObject<Translate>;
  termRef: RefObject<GhosttyTerminal | null>;
  terminalFontFamily?: string;
  terminalFontSize: number;
  terminalLineHeight?: number;
  updateSettings: (patch: Partial<Settings>) => void;
  uploadFileRef: RefObject<(pane: string, image: Blob) => Promise<string>>;
  /** set here: files picked from the key bar's Attach files key, stored and pasted as a drop's are, while
   * `still()` holds when they are stored (the pane, connection, input lease and mode they were picked for) */
  attachFilesRef: RefObject<(files: File[], still: () => boolean) => void>;
  /** set here: the key bar's Paste with typing going straight to the terminal, text pasted into the grid as a paste
   * is (bracketed when the program asked); false when the pane cannot take it now */
  gridPasteRef: RefObject<(text: string) => boolean>;
  reviewPaste: (review: TerminalPasteReview) => void;
  watchingRef: RefObject<boolean>;
  wheelStateRef: RefObject<{ speed: number; omoQuestion: boolean; }>;
}


export function useTerminalMount(deps: TerminalMountDeps): void {
  const { setTerminalHistory, scrollbackBytesRef, predictiveEchoRef, typeAheadRef, activeRef, baseFontRef, chatViewRef, clipboardTimerRef, coarseRef, commitPendingText, draftHeldForRef, findOpenRef, fitRef, fittedRef, fixedGridRef, followCursorRef, followRef, keepWidthRef, frameGateRef, heldRef, hostRef, keyboardHoldsRef, lineScroll, machineId, machineSessions, mirroredRef, mirrorWrapRef, observeRef, openFileRef, openWebRef, reuseExternalLinkTabRef, colors, paneRef, pendingEpochRef, pendingScopeRef, presentedRef, reassertIfStaleRef, secretRef, secretNowRef, sessionRef, setConnected, setConnectedBefore, setConversationPushes, setInputError, setInputReady, setResumeHeld, setTerminal, sharedGridRef, shownRef, sizesPty, socketRef, syncNativeScrollRef, tRef, termRef, terminalFontFamily = "", terminalFontSize, terminalLineHeight = TERMINAL_LINE_HEIGHT_DEFAULT_DESKTOP, wheelStateRef } = deps;
  const lineHeightRef = useRef(terminalLineHeight);
  lineHeightRef.current = terminalLineHeight;
  const fontSizeRef = useRef(terminalFontSize);
  fontSizeRef.current = terminalFontSize;

    // Where this terminal is: its pane, and whether it is active, presented, shown and not the chat view.
    // Counted on every commit that changes it: an explicit copy still waiting for herdr's text is
    // cancelled when the user leaves, even to come back (the copy made on release still finishes).
    const viewRef = useRef({ key: "", changes: 0 });
    /** set while text composed before input was ready is committed: it goes to the draft, not the pane */
    const holdPendingTextRef = useRef(false);
    useLayoutEffect(() => {
      const key = JSON.stringify([paneRef.current, activeRef.current, presentedRef.current, shownRef.current, chatViewRef.current, hostRef.current?.hasAttribute("data-reading")]);
      if (key === viewRef.current.key) return;
      viewRef.current.key = key;
      viewRef.current.changes++;
      // the pane made active tells Settings its own status at its next frame (onPredictionStatus)
      if (activeRef.current) termRef.current?.refresh();
    });
    useLayoutEffect(() => {
      const host = hostRef.current;
      if (!host) return;

      // xterm activates a link whenever a press and its release land on it: a drag that selects
      // part of a path and a right click do too, and neither means "open this"
      const linkPressed = (event: MouseEvent): boolean => event.button === 0 && !terminalScreen(term).hasSelection();
      const reuseTab = (event: MouseEvent): boolean => reuseExternalLinkTabRef.current && !event.metaKey && !event.ctrlKey && !event.altKey;
      const shouldOpenInPanel = (event: MouseEvent, uri: string): boolean =>
        shouldOpenWebPage(event, uri, (target, shiftKey) => openWebRef.current?.(target, shiftKey) ?? false, machineId);
      const openLink = (event: MouseEvent, uri: string): void => {
        if (isWebLink(uri) && !shouldOpenInPanel(event, uri)) {
          openExternal(uri, "link", reuseTab(event));
        }
      };
      // an OSC 8 hyperlink's target: a file opens in the viewer, an http(s) address as a web link, and nothing else
      const openHyperlink = (event: MouseEvent, uri: string): void => {
        if (!linkPressed(event)) return;
        const path = fileUriPath(uri);
        if (path !== null) openFileRef.current?.(path);
        else openLink(event, uri);
      };
      // the connection's typing leases (terminalInput/typingLease.ts), one owner for every terminal on it: set once the
      // connection is known, below
      let leases: SessionLeases | null = null;
      // input this page sent the pane that was not its typing (a line, the composer, a secret)
      const untyped = (): number => (paneRef.current === null ? 0 : socket.inputCount(paneRef.current) - m.ownInputs);
      const termOptions = {
        convertEol: false,
        // a program's own DECSCUSR still changes the cursor
        cursorStyle: "block" as const,
        cursorBlink: true,
        // xterm keeps no scrollback: the attach stream lives in the alternate screen and herdr
        // owns scrollback (wheel and touch go to it). With scrollback on, the fit addon reserves
        // a scrollbar column - 15px by fallback wherever scrollbars are overlays - and the last
        // columns of the hero surface go dead. On herdr-core the terminal keeps the history (syncHistory).
        scrollback: 0,
        fontSize: terminalFontSize,
        fontFamily: measurableFontStack(openingFontStack(terminalFontFamily !== "" && isFontSettled(terminalFontStack(terminalFontFamily), terminalFontSize) ? terminalFontStack(terminalFontFamily) : TERMINAL_FONT_STACK)),
        theme: { ...colors },
        // a program's own colors suit one background (Claude Code's question titles are #ffffff, near
        // 1:1 on a light palette): xterm moves a foreground under 4.5:1 toward black or white. Dim text
        // needs half that, and box, block and powerline glyphs keep their color.
        minimumContrastRatio: 4.5,
        // Option+drag selects on macOS, as Shift+drag does elsewhere; a plain drag is forced below
        macOptionClickForcesSelection: true,
        // a commit at a masked prompt is not drawn while it waits for an echo that never comes
        secretUp: () => secretNowRef.current() !== null,
        predictiveEcho: () => predictiveEchoRef.current.mode,
        predictiveEchoUnderline: () => predictiveEchoRef.current.underline,
        // read at every draw: a pane watched, mirrored, followed, recovering, an agent's or holding a draft draws no guess
        predictionAllowed: () => !observeRef.current && !followRef.current && mirroredRef.current !== true && deps.agentRef.current === null
          && !m.recovery.active && draftHeldForRef.current !== paneRef.current,
        // a PC that grants the lease end to end: it alone permits guesses, and holds every other Ovis writer for them
        predictionLease: () => (leases !== null && paneRef.current !== null && socket.typingLease() ? leases.lease(paneRef.current) : null),
        // where it does not: another device views the pane, watching it, or sizing it in this tab's place
        predictionShared: () => observeRef.current || keepsCoreGrid()
          || (sharedGridRef.current !== null && (sharedGridRef.current.cols !== term.cols || sharedGridRef.current.rows !== term.rows)),
        // and another client sizing the pane
        predictionTypists: () => m.foreignGrids,
        // with a lease or without: the PC takes input this page sent outside its typing as the holder's own
        predictionUntyped: untyped,
        onPredictionStatus: (status: PredictStatus) => { if (activeRef.current) predictionStatus.set(status); },
        syncHoldSrtt: () => socket.srttMs(),
      };
      const term = new GhosttyTerminal(termOptions);
      fitLineHeight(term, lineHeightRef.current);
      const fit = term.fitter();
      const fitGrid = fit.fit.bind(fit);
      fit.fit = (): void => {
        if (followRef.current || keepWidthRef?.current) return;
        term.options.fontSize = baseFontRef.current;
        fitLineHeight(term, lineHeightRef.current);
        fitGrid();
      };
      // libghostty's OSC 8 hyperlinks, first: where a hyperlink's label is an address too, its target is what opens, as with
      // xterm's own provider
      term.registerLinkProvider(hyperlinkProvider(() => viewRows(term), (uri) => isWebLink(uri) || fileUriPath(uri) !== null, openHyperlink));
      // Only HTTP(S) links may open in the browser or the preview panel.
      const webLinks = term.registerLinkProvider(webLinkProvider(() => viewRows(term), openLink));
      const bareLinks = bareNameLinks(isMacPlatform());
      const onLinkKey = (event: KeyboardEvent | MouseEvent): void => bareLinks.update(event);
      const offLinkKey = (): void => bareLinks.reset();
      term.registerLinkProvider(terminalFileLinkProvider(() => viewRows(term), (path, event) => { if (linkPressed(event)) openFileRef.current?.(path); }, bareLinks));
      term.open(host);
      // xterm turns autocorrect, autocapitalize and spellcheck off on its helper textarea; an Android
      // keyboard still shows its word strip there unless the field also says autocomplete="off",
      // the one attribute Chrome turns into the keyboard's NO_SUGGESTIONS
      term.textarea?.setAttribute("autocomplete", "off");
      const syncInputViewport = (): void => {
        // every grid confines xterm's helper textarea and IME preedit to the host's visible box: a grid
        // this browser drives fits the host's width, so it never pans, yet a long preedit (a phone's voice
        // typing sends one, growing with every word) made the browser scroll the host sideways to keep the
        // helper's caret in view, and the whole grid slid off to the left and stayed there
        const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
        if (!screen) return;
        const hostRect = host.getBoundingClientRect();
        const visibleHost = {
          left: hostRect.left + host.clientLeft,
          top: hostRect.top + host.clientTop,
          right: hostRect.left + host.clientLeft + host.clientWidth,
          bottom: hostRect.top + host.clientTop + host.clientHeight,
          width: host.clientWidth,
          height: host.clientHeight,
        };
        term.setTextAreaViewportBounds(visibleTerminalInputBounds(visibleHost, screen.getBoundingClientRect()));
      };
      syncInputViewport();
      host.addEventListener("scroll", syncInputViewport, { passive: true });
      const inputViewportResize = term.onResize(syncInputViewport);
      const frameResize = term.onResize(() => frameGateRef.current.resized());
      const inputScreenResize = new ResizeObserver(syncInputViewport);
      const inputScreen = term.element?.querySelector<HTMLElement>(".xterm-screen");
      if (inputScreen) inputScreenResize.observe(inputScreen);
      // The state and functions the parts made below share (lib/terminalMountContext.ts): this effect owns it, and a part
      // reaches a function declared further down through its forwarder here, at call time, as the closures here did.
      let panned = false;
      let panGeneration = 0;
      const m: TerminalMount = {
        deps, host, term, fit, viewRef, holdPendingTextRef,
        get fold() { return fold; },
        get session() { return session; },
        get socket() { return socket; },
        get waitList() { return waitList; },
        get secretScreen() { return output.secretScreen; },
        get promptReads() { return output.promptReads; },
        isMac: /Mac|iPhone|iPad/.test(navigator.platform),
        get panned() { return panned; },
        set panned(value: boolean) {
          panned = value;
          if (value) panGeneration++;
        },
        keyboardHeld: false, heldForce: false, nativeFitPane: null,
        copiedText: null, selectionGeneration: 0, disposed: false,
        outputGeneration: 0, outputOwner: 0, arrowModeEpoch: 0, arrowModeWitness: null, touchWheelDispatching: false,
        recovery: createOutputRecovery(() => invalidateArrowModes()), deferredAttach: false,
        viewBuffer: null, viewBytes: 0, viewDropped: false, inputWasReady: false, promptUnknownFor: null,
        lastActivity: 0, idleTimer: null, idleReleased: false, drainingWaitList: false, unreadyRetainStretch: null, unreadWatched: null,
        typedChord: null, composedChord: null, hangulUnderModifier: false, beganMark: null, pinch: null, pinchWatchPending: false,
        outputFramesReceived: 0, ownInputs: 0, foreignGrids: 0,
        settingFontSize: () => fontSizeRef.current,
        syncInputViewport: () => syncInputViewport(),
        keepsCoreGrid: () => keepsCoreGrid(),
        adopted: () => adopted(),
        interactiveAdopted: () => interactiveAdopted(),
        mirrorOnly: (pane) => mirrorOnly(pane),
        scrollableMirror: () => scrollableMirror(),
        usesNativeScroll: () => usesNativeScroll(),
        syncNativeScroll: () => syncNativeScroll(),
        followCursor: () => followCursor(),
        followTypedCursor: () => followTypedCursor(),
        keyboardHolds: (force) => keyboardHolds(force),
        fitted: () => fitted(),
        syncHistory: () => syncHistory(),
        invalidateArrowModes: () => invalidateArrowModes(),
        failResume: () => failResume(),
        flushResume: () => flushResume(),
        startResume: (pane, since) => startResume(pane, since),
        adoptTypeAhead: (pane) => adoptTypeAhead(pane),
        noteActivity: () => noteActivity(),
        armIdle: (delay) => armIdle(delay),
        noteInputReady: () => noteInputReady(),
        saidNow: () => mouse.saidNow(),
        visibleSelection: () => mouse.visibleSelection(),
        copySelection: () => mouse.copySelection(),
        cellAt: (event) => mouse.cellAt(event),
        cellHeight: () => mouse.cellHeight(),
        cancelCopy: () => output.cancelCopy(),
        reserveCopy: (pane) => output.reserveCopy(pane),
        mayReserveCopy: () => output.mayReserveCopy(),
        onOutputGrid: (kind, apply) => output.onOutputGrid(kind, apply),
        writeOutput: (data, replay, done, view, acknowledge, mode) => output.writeOutput(data, replay, done, view, acknowledge, mode),
        watchedPrompt: (pane) => output.watchedPrompt(pane),
        showSecret: (pane, prompt) => output.showSecret(pane, prompt),
        retireOutput: () => output.retireOutput(),
        sendTyped: (current, typed) => typing.sendTyped(current, typed),
        retainTyped: (current, typed, secretNow) => typing.retainTyped(current, typed, secretNow),
        clearTouchHandles: () => touch.clearTouchHandles(),
        refit: () => presence.refit(),
        release: (idle) => presence.release(idle),
        idleCheck: () => presence.idleCheck(),
        resume: () => presence.resume(),
      };
      const entry = createKeyEntry(m);
      entry.attach();
      attachTerminalWheel(term, wheelStateRef, {
        drag: (event) => mouse.wheel(event),
        adopted: () => adopted() && !interactiveAdopted(),
        mirrored: () => scrollableMirror(),
        // A shell with local scrollback already scrolls through Ghostty or the browser.
        readHistory: () => host.hasAttribute("data-reading") && (term.options.scrollback === 0 || term.isAlternate || term.mouseTrackingMode !== "none"),
        oneRow: (mode) => oneRowWheel(deps.agentRef.current, socket.hasTerminalHistory(), term.isAlternate, mode),
        onAppWheel: (delta) => {
          if (deps.agentRef.current === "codex" && socket.hasTerminalHistory() && term.isAlternate
            && !fold.active && !observeRef.current && !followRef.current) term.noteAppWheel(delta);
        },
        pan: (event) => {
          const canInteractive = interactiveAdopted();
          if (!(scrollableMirror() || canInteractive)) return false;
          if (canInteractive && event.deltaY === 0) {
            m.panned = true;
            return true;
          }
          if (!canPanTerminalGrid(host, event.deltaY)) return false;
          m.panned = true;
          return true;
        },
        scroll: (lines) => lineScroll.current?.(lines),
      });
      termRef.current = term;
      setTerminal(term);
      fitRef.current = fit;

      // A mirror has no cursor; xterm's own rests on the last row with text, which serves the same.
      // A page attached without sizing a herdr-core pty (away when it attached, or let go of the size since) draws it in
      // the pty's grid: in its own, a wrapped row or a taller screen put each redraw in rows the program never drew, and
      // the old frames stayed on screen. A grid held under the soft keyboard is the keyboard's to give back (keyboardHolds).
      const keepsCoreGrid = (): boolean => !m.keyboardHeld && keptCoreGrid(socketRef.current, paneRef.current);
      const keepWidth = (): boolean => keepWidthRef?.current === true;
      const adopted = (): boolean => observeRef.current || fixedGridRef.current || followRef.current || keepWidth() || keepsCoreGrid();
      const interactiveAdopted = (): boolean => keepWidth() && !observeRef.current && !fixedGridRef.current && !followRef.current && !heldRef.current;
      const mirrorOnly = (pane: string | null) => mirroredRef.current && (pane === null || m.nativeFitPane !== pane);
      const scrollableMirror = (): boolean => (fixedGridRef.current || (!!paneRef.current && socket.offersWindowsFit(paneRef.current)))
        && !observeRef.current && !followRef.current && !heldRef.current;
      // The soft keyboard takes the bottom of the screen, not the pane: a fit to what is left above
      // it would size the shared pty to that strip, and every other viewer of the pane, herdr's own
      // window included, would reflow twice per keyboard (#1045). While the keyboard is up, a host
      // that only lost height keeps its grid and the view pans to the cursor as an adopted grid's
      // does; the fit it held back runs once the keyboard goes (the host grows, the observer fits).
      let fittedWidth: number | null = null;
      // A grid wider than the screen that this browser does not size is drawn folded to its width
      // (lib/terminalFold.ts): a mirror (a Windows PC's pane keeps its size there and a phone cannot
      // change it), an attached pane this device only watches (the pty's grid, which another device
      // sized), or one held under the soft keyboard at another device's size until the keyboard goes.
      // A phone that drives the pty is never folded: the program redraws at its width. Nor is a split's
      // following half. A tap on folded rows opens a link or focuses the terminal, as on a mirror; it is
      // no mouse click for the program (herdr's attach always reports the mouse, so that cannot tell a
      // program that wants clicks): the pane menu's "Original width" draws the grid as it is again.
      // The folded rows keep the cursor's row in view, as the grid does: at the top while it fits there,
      // else at the bottom of the view (a cleared shell's prompt on the first row stays in sight).
      const followFold = (): void => {
        const bottom = fold.cursorBottom();
        if (bottom === null) return;
        const before = host.scrollTop;
        layoutScroll(host, () => { host.scrollTop = bottom <= host.clientHeight ? 0 : bottom - host.clientHeight; });
        if (host.scrollTop !== before) syncInputViewport();
      };
      const wideOwner = {};
      const fold = createTerminalFold(term, host, {
        foreign: () => (fixedGridRef.current || observeRef.current || keepWidth() || m.keyboardHeld || keepsCoreGrid()) && !followRef.current,
        wrap: () => mirrorWrapRef.current,
        onWide: (wide) => {
          const current = paneRef.current;
          wideGrids.set(wideOwner, wide && current ? wideGridKey(machineId, current) : null);
        },
        onDrawn: () => {
          if (!m.panned) followFold();
          syncInputViewport();
        },
        onTap: () => {
          // folded rows are outside xterm's element, where a press takes the pane back (reclaim)
          reassertIfStaleRef.current();
          if (activeRef.current && !findOpenRef.current) term.focus();
        },
        onLink: (target, event) => {
          if (!linkPressed(event)) return false;
          if ("url" in target) {
            if (!isWebLink(target.url)) return false;
            openLink(event, target.url);
            return true;
          }
          const buffer = viewRows(term);
          const uri = terminalScreen(term).hyperlinkAt(buffer.viewportY + target.row, target.col);
          if (uri !== null && (isWebLink(uri) || fileUriPath(uri) !== null)) {
            openHyperlink(event, uri);
            return true;
          }
          const y = buffer.viewportY + target.row + 1;
          const x = target.col + 1;
          const link = terminalFileLinks(buffer, y, (path, pressed) => { if (linkPressed(pressed)) openFileRef.current?.(path); }, bareLinks.pressed(event) ? bareLinks : undefined, () => viewRows(term))
            .find(({ range: { start, end } }) => (y > start.y || (y === start.y && x >= start.x)) && (y < end.y || (y === end.y && x <= end.x)));
          if (!link) return false;
          link.activate(event);
          return true;
        },
        onPan: () => { m.panned = true; },
      });
      // asked on every write (followCursor): the pointer is the component's own reading, so a desktop asks no media query
      const prefersNativeScroll = (): boolean => coarseRef.current
        && ((window.matchMedia?.("(max-width: 768px)").matches ?? false) || /Android|iPhone|iPad/i.test(navigator.userAgent));
      const eligibleNativeScroll = (): boolean => prefersNativeScroll() && !adopted() && !fold.active && !scrollableMirror() && !wheelStateRef.current.omoQuestion;
      const usesNativeScroll = (): boolean => term.nativeScrollActive && eligibleNativeScroll();
      const syncNativeScroll = (): void => { term.setNativeScroll(eligibleNativeScroll()); };
      syncNativeScrollRef.current = syncNativeScroll;
      // a redraw parks the cursor at the top while it repaints: the view follows it once the frame settles
      const settled = new SettledCursor(term, () => { if (!m.disposed) followCursor(); });
      const settledParsed = term.onWriteParsed(() => settled.observe());
      const followCursor = (): void => {
        host.toggleAttribute("data-adopted-grid", adopted());
        syncNativeScroll();
        settled.observe();
        const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
        if (!(adopted() || m.keyboardHeld) || m.panned || !screen) return;
        if (!settled.ready()) return;
        if (fold.active) {
          followFold();
          return;
        }
        const row = term.rows > 0 ? screen.offsetHeight / term.rows : 0;
        const cursorTop = screen.offsetTop + viewRows(term).cursorY * row;
        const cursorBottom = cursorTop + row;
        const max = Math.max(0, host.scrollHeight - host.clientHeight);
        const beforeTop = host.scrollTop;
        const currentTop = Math.min(beforeTop, max);
        const nextTop = cursorBottom > currentTop + host.clientHeight
          ? Math.min(max, cursorBottom - host.clientHeight)
          : cursorTop < currentTop
            ? Math.max(0, cursorTop <= screen.offsetTop ? 0 : cursorTop)
            : currentTop;
        layoutScroll(host, () => { host.scrollTop = nextTop; });
        if (host.scrollTop !== beforeTop) syncInputViewport();
      };
      const followTypedCursor = (): void => {
        m.panned = false;
        followCursor();
      };
      followCursorRef.current = () => { m.panned = false; fold.sync(); followCursor(); };
      const keyboardHolds = (force: boolean): boolean => {
        if (!keyboardHoldsGrid(keyboardUp(), host.clientWidth, fittedWidth)) return false;
        m.keyboardHeld = true;
        m.heldForce ||= force;
        const shared = sharedGridRef.current;
        if (shared && !adopted() && (term.cols !== shared.cols || term.rows !== shared.rows)) {
          term.resize(shared.cols, shared.rows);
          m.heldForce = true;
        }
        m.panned = false;
        fold.sync();
        followCursor();
        return true;
      };
      const fitted = (): void => {
        fittedWidth = host.clientWidth;
        m.keyboardHeld = false;
        m.heldForce = false;
        // xterm's helper textarea can sit at the old grid's cursor row for a while and keep the host
        // scrollable: a view panned under the keyboard would stay panned past the grid's top
        layoutScroll(host, () => {
          host.scrollTop = 0;
          if (!adopted()) host.scrollLeft = 0;
        });
        // the grid is this browser's again: a grid held under the keyboard unfolds
        fold.sync();
        syncNativeScroll();
        syncInputViewport();
      };
      keyboardHoldsRef.current = keyboardHolds;
      fittedRef.current = fitted;

      const mouse = createMouseSelection(m);
      mouse.attach();
      for (const type of ["keydown", "keyup", "mousemove"] as const) window.addEventListener(type, onLinkKey, { capture: true });
      window.addEventListener("blur", offLinkKey);
      void loadHerdrUi();
      let syncSocketState = (): void => {};
      const onOnline = (): void => {
        if (!herdrUiKnown()) void loadHerdrUi();
        syncSocketState();
      };
      window.addEventListener("online", onOnline);

      const output = createTerminalOutput(m);
      output.attach();
      const { promptReads, watchedPrompt } = output;

      const session = machineSessions?.get(machineId) ?? new MachineSession(machineId);
      const socket = session.socket;
      sessionRef.current = session;
      leases = sessionLeases(socket, deps.leaseTimers);
      const detachLease = leases.attach({ pane: () => paneRef.current, lose: (then) => term.losePredictions(then) });
      // On a herdr-core server (`terminal-history`) this terminal keeps the scrollback, as VS Code's does (the wheel scrolls it natively
      // unless the program reads the mouse, touch below), Settings' bytes of it; herdr's TUI keeps its own. Returns whether it changed.
      const syncHistory = (): boolean => {
        const bytes = socket.hasTerminalHistory() ? scrollbackBytesRef.current : 0;
        setTerminalHistory(bytes > 0);
        if (term.options.scrollback === bytes) return false;
        term.options.scrollback = bytes;
        return true;
      };
      syncHistory();
      syncNativeScroll();
      pendingScopeRef.current = session.scope;
      pendingEpochRef.current = session.epoch;
      socketRef.current = socket;
      setConnectedBefore(connectedSockets.has(socket));
      // A raw arrow needs this attachment's output to have shown its DECCKM: only then has the server's attach
      // (CoreAttachSession) read the program's cursor mode, and it types a lone cursor key in that mode, whatever
      // xterm still believed when it encoded the key, so output still on its way to xterm holds nothing back.
      // Captured on the Typed item too: input waiting for an attach may flush after the first paint.
      // the epoch of the current attachment's DECCKM witness, null before one
      // A new attachment's output (a recovery, a reconnect, another stream) also lets go of typing drawn ahead of its echo
      const invalidateArrowModes = (): void => { m.arrowModeWitness = null; m.arrowModeEpoch++; term.dropPredictions(); };
      // Text composed while the pane could not take input (a dictated phrase still in the editor)
      // was typed offline: when input returns before its commit key, it goes to the draft and
      // waits for Send or Discard like the rest, never to the pane by the next key.
      // A tab that let go of its pane for idleness (#712, the release machinery below) takes it back at the next key,
      // click, paste or composition. What is typed from then until the new attach takes input waits here, and goes to
      // the pane once, in order, when that attach takes input within RESUME_INPUT_WAIT_MS (flushResume). Anything
      // else ends it as typing offline ends (failResume, retainTyped): an error or the end of the pane, a dropped
      // connection, the wait running out, or the attach given up (cancelLeave: let go of again, cached, another
      // pane). Nothing of it goes by itself after that; a masked prompt on screen keeps it out of the draft too.
      // A held pane taken back: until the new attach's own screen is read for a masked prompt (below), the one known may
      // be stale (drawn while the view was stopped, or still unparsed), so what is typed there is taken as a password
      const waitList = new PaneWaitList<Typed>({
        current: () => { promptReads.now(); return paneRef.current; },
        secretNow: (pane) => { promptReads.now(); return secretRef.current !== null || watchedPrompt(pane); },
        draftHeld: (pane) => draftHeldForRef.current === pane,
        send: (pane, typed) => {
          m.drainingWaitList = true;
          try { return m.sendTyped(pane, typed); } finally { m.drainingWaitList = false; }
        },
        retain: (pane, typed, secretNow) => {
          m.drainingWaitList = true;
          try { m.retainTyped(pane, typed, secretNow); } finally { m.drainingWaitList = false; }
        },
        gateOpen: (pane) => socket.canInput(pane),
        now: () => performance.now(),
        setTimer: (run, ms) => { const timer = window.setTimeout(run, ms); return () => window.clearTimeout(timer); },
        isUserInput: (typed) => typed.automatic !== true,
        onHoldStart: (count) => socket.recordResumeHold("resume_held", { pending: count }),
        onHoldEnd: ({ count, waitedMs, result }) => socket.recordResumeHold(
          "resume_released",
          { elapsed_ms: waitedMs, pending: count, result },
          result === "refused" || waitedMs >= RESUME_HOLD_HINT_MS,
        ),
        onHoldHint: (visible) => { if (!m.disposed) setResumeHeld(visible); },
      });
      const failResume = (): void => waitList.fail();
      const flushResume = (): void => waitList.flush();
      const startResume = (pane: string, since?: number): void => waitList.start(pane, since);
      // What was typed for a new tab before it existed (lib/typeAhead.ts) waits with the keys typed here after it, as
      // a pane taken back does, and goes ahead of them: taken before the attach and before any key reaches this pane.
      // It is held for review instead, never sent by itself, when it holds a paste, when the user went elsewhere
      // meanwhile, or when the PC's link was not up all along since a key was typed: each key is judged by its own mark
      // (CaughtKey.typedAt, HerdrSocket.takesKey), so keys typed after a connection was replaced are not held for one
      // that came before (nothing goes after a disconnect).
      const adoptTypeAhead = (pane: string): void => {
        let held = false;
        const take = (items: CaughtKey[], heldNow: boolean): void => {
          promptReads.now();
          held ||= heldNow || !socket.connected;
          // a key typed before the link that is up now was confirmed holds every key after it, whichever way it goes
          // (the resume queue refuses it without telling the catch)
          for (const item of items) {
            if (!socket.linkedSince(item.typedAt)) held = true;
            // as typing here: a masked prompt on screen now makes it secret (never held, never kept for a receipt),
            // and a draft held for this pane (a late attach held what came first) takes what follows it
            const secret = secretRef.current !== null || watchedPrompt(pane);
            const arrow = item.arrow !== undefined ? terminalChord(item.arrow, NO_STICKY_MODIFIERS) : null;
            const typed: Typed = { input: item.input, keys: arrow !== null ? [arrow] : null, chord: false, stop: false, secret, typedAt: item.typedAt, ...(arrow !== null ? { arrowModeEpoch: null } : {}) };
            if (held || draftHeldForRef.current === pane) m.retainTyped(pane, typed, secret);
            else if (waitList.pane === pane && waitList.push(typed, secret)) continue;
            // a key held here holds every caught key after it, Enter included (lib/sendInOrder.ts)
            else if (paneRef.current === pane) held = !m.sendTyped(pane, typed);
          }
        };
        const takeKeyboard = (focused: boolean, typed = true): void => {
          if (focused && paneRef.current === pane && activeRef.current && !chatViewRef.current && (!coarseRef.current || typed)) term.focus();
        };
        const ahead = takeTypeAhead(paneStorageId(machineId, pane), { more: take, done: takeKeyboard });
        if (ahead === null) return;
        held = ahead.held || !socket.connected;
        if (ahead.pasteRefused) setInputError(tRef.current("Not sent: the terminal is not ready for keys."));
        if (!held) startResume(pane, ahead.since);
        const typed = ahead.items.length > 0;
        take(ahead.items, ahead.held);
        takeKeyboard(ahead.focused, typed);
        if (!held && socket.canInput(pane)) flushResume();
      };
      typeAheadRef.current = adoptTypeAhead;
      m.lastActivity = performance.now();
      let idleRound = 0;
      const noteActivity = (): void => { m.lastActivity = performance.now(); };
      const armIdle = (delay = IDLE_RELEASE_MS): void => {
        if (m.idleTimer !== null) window.clearTimeout(m.idleTimer);
        const round = ++idleRound;
        m.idleTimer = window.setTimeout(() => { if (round === idleRound) m.idleCheck(); }, delay);
      };
      const noteInputReady = () => {
        const pane = paneRef.current;
        if (!pane) return;
        const ready = socket.canInput(pane);
        const resuming = waitList.pane === pane;
        if (ready && !m.inputWasReady && !resuming) {
          holdPendingTextRef.current = true;
          try { commitPendingText(); } finally { holdPendingTextRef.current = false; }
        }
        if (ready && !m.inputWasReady) {
          m.lastActivity = performance.now();
          armIdle();
        }
        if (ready) m.unreadyRetainStretch = null;
        // input no longer taken: what was typed before goes unanswered (no key leaves while it is not taken)
        if (!ready && m.inputWasReady) term.dropPredictions();
        m.inputWasReady = ready;
        setInputReady(ready);
        if (ready && resuming) flushResume();
      };
      // A refusal shorter than the readiness poll (a liveness probe whose pong comes back within
      // it) still counts: text entering the editor while input is refused marks the refusal, so
      // the frame that ends it (the pong) commits that text to the draft, not the next key to the pane.
      const noteRefusedText = () => {
        const pane = paneRef.current;
        if (pane && !socket.canInput(pane)) m.inputWasReady = false;
      };
      const editor = term.textarea;
      editor?.addEventListener("input", noteRefusedText, true);
      syncSocketState = (): void => {
        if (m.disposed) return;
        setConnected(socket.connected);
        setConversationPushes(socket.conversationPushes());
        noteInputReady();
      };
      const offSocketOpen = socket.onBeforeReplay(syncSocketState);
      const offSocketDisconnect = socket.onDisconnect(syncSocketState);
      const offCarrierSync = socket.onCarrier(syncSocketState);
      const offCarrierLostSync = socket.onCarrierLost(syncSocketState);
      const offReadinessSync = socket.onReadiness(syncSocketState);
      const onOffline = (): void => syncSocketState();
      const onVisibilitySync = (): void => {
        if (document.visibilityState !== "hidden") syncSocketState();
      };
      window.addEventListener("offline", onOffline);
      document.addEventListener("visibilitychange", onVisibilitySync);
      const messages = createSessionListeners(m);
      messages.attach();
      session.connect();
      syncSocketState();

      const typing = createTyping(m);
      typing.attach();

      // Dragging a window edge or layout divider fires this every frame. Each resize of the pty
      // makes herdr reflow the pane and the program in it redraw, so hold fits while a layout drag
      // is active and otherwise fit once the size has settled.
      let resizeTimer: number | null = null;
      let deferredByLayoutDrag = false;
      let deferredRefitFrame: number | null = null;
      let deferredRefitToken = 0;
      const cancelDeferredRefit = (): void => {
        deferredRefitToken += 1;
        if (deferredRefitFrame !== null) {
          window.cancelAnimationFrame(deferredRefitFrame);
          deferredRefitFrame = null;
        }
      };
      const runRefit = (panAtSchedule?: number): void => {
        // the grid belongs to the pty while observing, and to herdr when fixed: only the view moves
        // (a soft keyboard opening must not leave the prompt under it, while a user pan made after
        // the resize settled must not be undone by a still-pending settle timer)
        if (adopted()) {
          if (panAtSchedule === undefined || panGeneration === panAtSchedule) m.panned = false;
          fold.sync();
          followCursor();
          return;
        }
        // the chat lens covers the grid: a phone's viewport or keyboard must not resize the
        // shared pty under another device (#361); the switch back to the terminal refits
        if (chatViewRef.current || !sizesPty()) return;
        if (keyboardHolds(false)) return;
        const force = m.heldForce;
        try {
          fit.fit();
          fitted();
        } catch {
          return;
        }
        const current = paneRef.current;
        if (current && inUse()) socket.resize(current, term.cols, term.rows, force);
      };
      const scheduleRefit = (delay: number): void => {
        cancelDeferredRefit();
        if (resizeTimer !== null) window.clearTimeout(resizeTimer);
        const panAtSchedule = panGeneration;
        if (keyboardUp()) {
          if (adopted()) {
            m.panned = false;
            followCursor();
          } else if (!chatViewRef.current && sizesPty() && keyboardHolds(false)) {
            return;
          }
        }
        resizeTimer = setTerminalTimeout(() => {
          resizeTimer = null;
          if (isLayoutResizing()) { deferredByLayoutDrag = true; return; }
          runRefit(panAtSchedule);
        }, delay);
      };
      const onHostResize = (): void => {
        if (isLayoutResizing()) {
          deferredByLayoutDrag = true;
          cancelDeferredRefit();
          if (resizeTimer !== null) { window.clearTimeout(resizeTimer); resizeTimer = null; }
          return;
        }
        deferredByLayoutDrag = false;
        syncInputViewport();
        scheduleRefit(RESIZE_SETTLE_MS);
      };
      const observer = new ResizeObserver(onHostResize);
      observer.observe(host);
      const detachKeyboard = onKeyboardChange(onHostResize);
      const offLayoutResize = onLayoutResizing(() => {
        if (isLayoutResizing()) {
          if (deferredRefitFrame !== null) {
            cancelDeferredRefit();
            deferredByLayoutDrag = true;
          }
          if (resizeTimer !== null) {
            window.clearTimeout(resizeTimer);
            resizeTimer = null;
            deferredByLayoutDrag = true;
          }
          return;
        }
        if (!deferredByLayoutDrag) return;
        deferredByLayoutDrag = false;
        cancelDeferredRefit();
        const token = deferredRefitToken;
        // Wait until after React commits the final layout (e.g. Escape restore or final pointer-up
        // ratio) before refitting; any subsequent ResizeObserver tick cancels this and coalesces.
        deferredRefitFrame = window.requestAnimationFrame(() => {
          if (token !== deferredRefitToken) return;
          deferredRefitFrame = null;
          if (m.disposed) return;
          if (isLayoutResizing()) { deferredByLayoutDrag = true; return; }
          syncInputViewport();
          scheduleRefit(0);
        });
      });

      const touch = createTouchSelection(m);
      touch.attach();

      const presence = createPresence(m);
      presence.attach();

      return () => {
        m.disposed = true;
        settledParsed.dispose();
        settled.dispose();
        term.options.disableStdin = true;
        pendingScopeRef.current = null;
        offSocketOpen();
        offSocketDisconnect();
        offCarrierSync();
        offCarrierLostSync();
        offReadinessSync();
        window.removeEventListener("offline", onOffline);
        document.removeEventListener("visibilitychange", onVisibilitySync);
        observer.disconnect();
        detachKeyboard();
        offLayoutResize();
        fold.dispose();
        wideGrids.set(wideOwner, null);
        cancelDeferredRefit();
        if (resizeTimer !== null) window.clearTimeout(resizeTimer);
        touch.detach();
        mouse.detach();
        for (const type of ["keydown", "keyup", "mousemove"] as const) window.removeEventListener(type, onLinkKey, { capture: true });
        window.removeEventListener("blur", offLinkKey);
        window.removeEventListener("online", onOnline);
        mouse.detachCopy();
        presence.detach();
        detachLease();
        waitList.dispose();
        typeAheadRef.current = () => {};
        keyboardHoldsRef.current = () => false;
        fittedRef.current = () => {};
        inputViewportResize.dispose();
        frameResize.dispose();
        inputScreenResize.disconnect();
        host.removeEventListener("scroll", syncInputViewport);
        entry.detachDeleteRepeat();
        typing.detach();
        messages.detach();
        editor?.removeEventListener("input", noteRefusedText, true);
        syncNativeScrollRef.current = () => {};
        output.detach();
        webLinks.dispose();
        if (clipboardTimerRef.current !== null) window.clearTimeout(clipboardTimerRef.current);
        if (!machineSessions) session.close();
        entry.detach();
        term.element?.remove();
        // xterm's renderer may still have a frame queued; the terminal without it lets go of its engine now
        term.dispose();
        termRef.current = null;
        setTerminal((current) => current === term ? null : current);
        socketRef.current = null;
        sessionRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- one terminal for the mount; theme/font follow in their own effect
    }, []);
}
