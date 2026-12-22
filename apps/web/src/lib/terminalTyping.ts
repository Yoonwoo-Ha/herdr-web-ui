import { markTyped } from "./ws.ts";
import { clipboardKey, hasModifiers, physicalKey, terminalChord, twoSetChord, navigationSequence, controlCode, keyFromData, altOtherKeySequence, ctrlEnterSequence, mirroredCtrlEnterKey, NO_STICKY_MODIFIERS } from "./keys.ts";
import { EMPTY_DRAFT, applyToDraft, draftIsEmpty } from "./draft.ts";
import { AttachmentTooLargeError, assertAttachable } from "./api.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { isAppShortcut } from "./shortcuts.ts";
import { keepDeleteRepeatText, keyboardNeedsText, restoreDeleteRepeatCaret } from "./deleteRepeat.ts";
import { terminalScreen } from "./terminalScreen.ts";
import { bracketTextForPaste } from "./terminalInput/clipboard.ts";
import { beforeCursor, echoed, noteTyped } from "./sentHistory.ts";
import { plainError, CONTROL_CHARACTER } from "./paneTerminalShared.ts";
import type { TerminalMount, Disposable, Typed } from "./terminalMountContext.ts";

/** Hangul jamo and syllables, as a Korean keyboard types them */
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/u;
// Codex 0.178 counts plain characters within 8 ms as part of the same possible paste (paste_burst.rs).
const CODEX_BURST_MS = 8;
/** Non-typing control sequences (mouse reports, focus in/out) must never clear manual scroll pan. */
const isNonTypingControlSequence = (data: string): boolean => data === "\x1b[I" || data === "\x1b[O" || /^\x1b\[(<|M)/.test(data);

const needsPasteReview = (m: TerminalMount, text: string): boolean =>
  m.deps.coarseRef.current && /[\r\n]/.test(text) && !m.term.modes.bracketedPasteMode;

/**
 * Typing as the keyboard enters it, made inside the terminal mount's effect: an input method's composition, a Korean
 * letter under the key bar's Ctrl or Alt, iOS's held Delete, and the chords xterm would type wrong (the key handler).
 */
export function createKeyEntry(m: TerminalMount) {
  const { host, term, followTypedCursor, copySelection } = m;
  const { consumeModifiers, coarseRef, commitPendingText, composingRef, compositionCommitPendingRef, followRef, heldRef, keyboardToggleFocusRef, modifiersRef, observeRef, paneRef, presentedRef, setComposing, shortcutSettings, shownRef } = m.deps;
  let compositionEndTimer: number | null = null;
  const compositionStart = () => {
    if (compositionEndTimer !== null) window.clearTimeout(compositionEndTimer);
    compositionEndTimer = null;
    compositionCommitPendingRef.current = false;
    setComposing(true);
    if (paneRef.current !== null && !followRef.current && !observeRef.current && !heldRef.current && presentedRef.current && shownRef.current && !term.options.disableStdin) {
      followTypedCursor();
    }
  };
  const compositionEnd = () => {
    if (compositionEndTimer !== null) window.clearTimeout(compositionEndTimer);
    // xterm's textarea listener queues its commit before this bubbling host listener.
    // Keep that commit on the text path; a new composition cancels this clear.
    compositionCommitPendingRef.current = true;
    setComposing(false);
    compositionEndTimer = window.setTimeout(() => {
      compositionEndTimer = null;
      compositionCommitPendingRef.current = false;
    }, 0);
  };
  // A phone keyboard that composes even Latin words (predictive text) lets a letter typed under the key bar's
  // Ctrl or Alt out only with the whole word, as text: the letter goes out at once as its chord, and the
  // composition's text so far counts as sent, so the word's commit, whenever it comes, sends none of it.
  // The blur and focus then start the input method afresh with the keyboard left up. Only a Latin letter:
  // an intermediate Hangul jamo may still become a multi-jamo syllable, so standalone 2-set jamo are
  // resolved only once committed in `typeData`.
  const composedUnderModifier = (event: Event): void => {
    if (!(event instanceof InputEvent) || event.inputType !== "insertCompositionText") return;
    const modifiers = modifiersRef.current;
    if (!coarseRef.current || !(modifiers.ctrl || modifiers.alt) || term.options.disableStdin) return;
    // one letter just inserted at the end, as the event says: never an edit inside the line
    const textarea = term.textarea;
    const letter = term.unsentComposition();
    const atEnd = textarea !== undefined && textarea.selectionEnd === textarea.value.length;
    const chord = atEnd && letter === event.data && /^[a-zA-Z]$/.test(letter) ? terminalChord(letter, modifiers) : null;
    if (chord === null) return;
    // a word ended just before goes out first, then only this composition counts as sent
    term.flushCommits();
    m.composedChord = { letter, chord };
    try { term.input(letter); } finally { m.composedChord = null; }
    term.markCompositionSent();
    // its mark went with the chord: the next composition dates itself
    m.beganMark = null;
    keyboardToggleFocusRef.current = true;
    try { term.blur(); term.focus(); } finally { keyboardToggleFocusRef.current = false; }
  };
  // whether the key bar's Ctrl or Alt was on as the keyboard typed its last text, read when that text goes
  // out (a composition or Safari's held syllable may go later, after the modifier changed)
  const noteEntry = (event: InputEvent): void => {
    // only a Korean letter's entry: the space that ends its syllable comes after it, under no modifier
    // an edit with no text (a delete, iOS's replacement) ends it
    if (event.data === null) {
      m.hangulUnderModifier = false;
      return;
    }
    if (!HANGUL.test(event.data)) return;
    m.hangulUnderModifier = coarseRef.current && (modifiersRef.current.ctrl || modifiersRef.current.alt);
  };
  // iOS repeats a held ⌫ only while the field has text and wraps (#862). These run after
  // xterm's own capturing listeners on its textarea, so they refill it once xterm emptied it.
  const textarea = term.textarea;
  const keepText = (event: Event): void => {
    if (!textarea || composingRef.current) return;
    if ((event instanceof KeyboardEvent || event instanceof InputEvent) && event.isComposing) return;
    if (event.type === "focus" || event.type === "keydown") restoreDeleteRepeatCaret(textarea);
    if (event instanceof KeyboardEvent && event.keyCode === 229) return;
    keepDeleteRepeatText(textarea);
  };
  const keepTextOn = textarea && keyboardNeedsText(navigator) ? ["focus", "keydown", "input"] : [];
  // Let the browser emit a paste event, which xterm already handles (including
  // bracketed paste). Otherwise Ctrl+V becomes 0x16, triggering the agent's
  // image-paste shortcut against the server's clipboard and canceling text paste.
  // Returning false skips xterm's key handling without preventing browser defaults.
  // With text selected, Ctrl+C (and Ctrl+Shift+C) copies it instead of interrupting the pane.
  // A non-Latin layout (Korean, Russian...) reports its own character as the key, so the
  // physical key names the letter then; a Latin layout keeps its own (Dvorak's C is not KeyC).
  // An app shortcut is the app's alone: xterm would still type it, and Ctrl+Shift+↓ reached the
  // pane it had just switched to as ESC[1;6B.
  let releaseOnKeyUp: string | null = null;
  const attach = (): void => {
    compositionCommitPendingRef.current = false;
    host.addEventListener("compositionstart", compositionStart);
    host.addEventListener("compositionend", compositionEnd);
    host.addEventListener("input", composedUnderModifier);
    host.addEventListener("beforeinput", noteEntry, true);
    for (const type of keepTextOn) textarea?.addEventListener(type, keepText, true);
    if (textarea && keepTextOn.length) textarea.style.whiteSpace = "pre-wrap";
    term.attachCustomKeyEventHandler((event) => {
      if (releaseOnKeyUp !== null && (event.type === "keyup" ? event.code === releaseOnKeyUp : event.type === "keydown" && event.code !== releaseOnKeyUp)) {
        releaseOnKeyUp = null;
        consumeModifiers();
      }
      if (isAppShortcut(event, shortcutSettings.current)) return false;
      if (event.type === "keypress" && event.key && needsPasteReview(m, event.key)) return false;
      if (hasModifiers(modifiersRef.current) && !term.options.disableStdin && !composingRef.current && !compositionCommitPendingRef.current
          && !event.isComposing && event.keyCode !== 229 && !event.metaKey) {
        const combined = {
          ctrl: modifiersRef.current.ctrl || event.ctrlKey,
          alt: modifiersRef.current.alt || event.altKey,
          shift: modifiersRef.current.shift || event.shiftKey,
        };
        // the chord names the key by its position on a non-Latin layout (ㅊ on KeyC is Ctrl+C)
        const chord = terminalChord(physicalKey(event.key, event.code), combined);
        const navigation = navigationSequence(event.key, combined);
        if (navigation !== null) {
          if (event.type === "keydown") { event.preventDefault(); commitPendingText(); term.input(navigation); releaseOnKeyUp = event.code; }
          return false;
        }
        const letter = clipboardKey(event.key, event.code);
        const clipboard = event.ctrlKey && !event.altKey && /^(c|v)$/.test(letter)
          && (letter === "v" || terminalScreen(term).hasSelection());
        if (chord !== null && !clipboard) {
          if (event.type === "keydown") {
            event.preventDefault();
            commitPendingText();
            m.typedChord = chord;
            // Go through the same readiness/role/secret checks as other input.
            term.input(event.key);
            m.typedChord = null;
            releaseOnKeyUp = event.code;
          }
          return false;
        }
      }
      if (!event.ctrlKey || event.altKey || event.metaKey) return true;
      const key = clipboardKey(event.key, event.code);
      if (key === "v") return false;
      if (key === "c" && terminalScreen(term).hasSelection()) {
        if (event.type === "keydown") {
          event.preventDefault();
          copySelection();
          term.clearSelection();
        }
        return false;
      }
      return true;
    });
  };
  /** iOS's held Delete: its listeners go before the typing's own (the effect's cleanup order) */
  const detachDeleteRepeat = (): void => {
    for (const type of keepTextOn) textarea?.removeEventListener(type, keepText, true);
  };
  const detach = (): void => {
    host.removeEventListener("compositionstart", compositionStart);
    host.removeEventListener("input", composedUnderModifier);
    host.removeEventListener("beforeinput", noteEntry, true);
    host.removeEventListener("compositionend", compositionEnd);
    if (compositionEndTimer !== null) window.clearTimeout(compositionEndTimer);
    compositionCommitPendingRef.current = false;
  };
  return { attach, detachDeleteRepeat, detach };
}

/**
 * What is typed, pasted or dropped on the terminal, made inside the terminal mount's effect: the keys xterm types
 * rewritten (Shift+Enter, Ctrl+Enter, Alt keys, Cmd and Ctrl+Backspace, Cmd+arrows), each key sent, held for review or told
 * (typeData), and files and text pasted or dropped.
 */
export function createTyping(m: TerminalMount) {
  const { host, term, socket, holdPendingTextRef, isMac, promptReads, waitList, followTypedCursor, watchedPrompt, adoptTypeAhead } = m;
  const { activeRef, barKeyRef, cancelTouchRef, chatViewRef, consumeModifiers, composingRef, compositionCommitPendingRef, draftHeldForRef, draftPaneRef, findOpenRef, fixedGridRef, followRef, heldRef, keyboardToggleFocusRef, machineId, mirroredRef, modifiersRef, modifyOtherKeysRef, noteClipboard, observeRef, paneRef, presentedRef, secretRef, setDraft, setInputError, shownRef, stopKeyRef, tRef, uploadFileRef, attachFilesRef, gridPasteRef } = m.deps;
  let onModifiedEnter: Disposable | null = null;
  let onAltKey: Disposable | null = null;
  let onCommandBackspace: Disposable | null = null;
  let userInputSubscription: Disposable | null = null;
  let onData: Disposable | null = null;
  let onBinary: Disposable | null = null;
  // onKey runs after xterm drains a pending IME commit, immediately before the
  // key's onData. Remap only that CR, preserving composition text and its order.
  // xterm.js types Shift+Enter and Ctrl+Enter as plain Enter: Shift+Enter becomes the Alt+Enter
  // newline chord, Ctrl+Enter what modifyOtherKeys makes it (Claude Code's "send now") while
  // the program has asked for that, and stays Enter otherwise. A mirrored pane never hears that
  // request, so its Ctrl+Enter goes as herdr's key, which herdr encodes as the program asked. A pane on herdr's
  // Windows control session types the console key record of the real key instead: herdr's key name carries none,
  // and a program that asked for no keyboard protocol (Claude Code) gets a plain CR from it.
  let enterAs: { input: string; key?: string | null; codexNewlineFor?: string } | null = null;
  // xterm.js types Alt+K as ESC k; a program that asked for modifyOtherKeys level 2 (Pi, gentle-shell) reads only
  // the CSI 27;3;107~ xterm and Ghostty send then (#4898). A mirrored pane never hears that request and keeps ESC k.
  let altTyped: string | null = null;
  let altAs: string | null = null;
  // Let xterm finish pending IME text before remapping the key's following data.
  // Cmd+Backspace uses the terminal's Ctrl+U line-deletion shortcut on macOS. Ctrl+Backspace erases the word
  // before the cursor with Ctrl+W, where xterm sends Ctrl+H, which a shell reads as a one-character erase (#3415).
  // Only on an attached pane: a mirrored one is a Windows PC's, whose shells (PowerShell) already read Ctrl+H
  // as the word erase and have no Ctrl+W.
  let commandBackspace = false;
  let controlBackspace = false;
  // A paste is text, even when it happens to contain just one letter. xterm
  // handles the DOM paste synchronously after this capture-phase listener.
  let pasting = false;
  const onPaste = (event: ClipboardEvent): void => {
    if (reviewPaste(event.clipboardData?.getData("text/plain") ?? "")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    pasting = true;
    queueMicrotask(() => { pasting = false; });
  };
  const onTyped = (): void => cancelTouchRef.current();
  let typingRevision = 0;
  let rejectingEdit = false;
  let enterDown = false;
  const releaseEnter = (): void => { enterDown = false; };
  const onKeyboardPaste = (event: Event): void => {
    if (!(event instanceof InputEvent)) return;
    if (event.type === "beforeinput") rejectingEdit = false;
    if (event.isComposing || (event.inputType !== "insertText" && event.inputType !== "insertFromPaste")) return;
    const field = term.textarea;
    if (!field || event.target !== field) return;
    if (!rejectingEdit) {
      const text = event.data ?? event.dataTransfer?.getData("text/plain") ?? "";
      if (enterDown && event.inputType === "insertText" && (text === "\n" || text === "\r")) {
        if (event.type === "input") releaseEnter();
        return;
      }
      if (!reviewPaste(text, event.type === "input")) return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === "input") field.value = "";
    else if (!event.cancelable) {
      rejectingEdit = true;
      window.setTimeout(() => { rejectingEdit = false; }, 0);
    }
  };
  // File paths and dropped text use xterm's programmatic paste without a DOM paste event. `typedAt`: the mark
  // (markTyped) of the pick, drop or paste it came from, so a path whose upload ends after an outage is held
  let pasteMark: number | null = null;
  // Text an input method, dictation or a paste lets out later is dated to when it began (compositionstart, the
  // paste), not when xterm emits it: what began before a lost link is held, what began after it goes (#4249)
  const textBegan = (): void => { m.beganMark ??= markTyped(); };
  // a plain key starts nothing that comes out later: a composition that let out nothing dates no key after it
  const plainKey = (event: KeyboardEvent): void => {
    enterDown = event.key === "Enter" || event.code === "Enter" || event.code === "NumpadEnter" || event.keyCode === 13
      || (event.keyCode === 229 && (event.isComposing || composingRef.current));
    if (!event.isComposing && event.keyCode !== 229 && !composingRef.current && !compositionCommitPendingRef.current) m.beganMark = null;
  };
  // a composition that ends with nothing let out dates nothing after it (a menu paste comes with no key first)
  const compositionDone = (event: CompositionEvent): void => { if (!event.data) m.beganMark = null; };
  const pasteText = (text: string, typedAt: number): void => {
    const previous = pasting;
    pasting = true;
    pasteMark = typedAt;
    try { term.paste(text); } finally { pasting = previous; pasteMark = null; }
  };
  const reviewPaste = (text: string, inserted = false): boolean => {
    if (!needsPasteReview(m, text)) return false;
    const pane = paneRef.current;
    if (!pane || !socket.connected || draftHeldForRef.current === pane) return false;
    if (inserted && term.textarea) {
      const field = term.textarea;
      const value = text.replace(/\r\n?/g, "\n");
      const end = field.selectionEnd;
      const start = end - value.length;
      if (start >= 0 && field.value.slice(start, end) === value) field.setRangeText("", start, end, "end");
      else field.value = "";
    }
    if (/(?![\r\n])[\p{Cc}\p{Bidi_Control}]/u.test(text)) {
      const t = tRef.current;
      setInputError(t("Not pasted. Remove control characters before pasting several lines."));
      return true;
    }
    const typedAt = markTyped();
    const view = m.viewRef.current.changes;
    const lease = socket.inputLease(pane);
    const target = m.deps.outputTargetRef.current;
    const current = (): boolean => !m.disposed && view === m.viewRef.current.changes && paneRef.current === pane
      && target === m.deps.outputTargetRef.current && socket.inputLease(pane) === lease && socket.canInput(pane) && socket.linkedSince(typedAt)
      && activeRef.current && presentedRef.current && shownRef.current && !chatViewRef.current && !followRef.current
      && !host.hasAttribute("data-reading") && document.visibilityState !== "hidden"
      && !heldRef.current && !observeRef.current && !m.deps.endedRef.current && !m.deps.releasedRef.current
      && m.deps.coarseRef.current && !term.options.disableStdin && !term.modes.bracketedPasteMode && draftHeldForRef.current !== pane
      && m.promptUnknownFor !== pane && m.deps.secretNowRef.current() === null;
    if (!current()) {
      setInputError(tRef.current("Not pasted: the terminal is not ready."));
      return true;
    }
    cancelTouchRef.current();
    term.commitComposition();
    const revision = typingRevision;
    m.deps.reviewPaste({ text, confirm() {
      if (revision !== typingRevision || !current()) {
        setInputError(tRef.current("Not pasted: the line or the terminal changed meanwhile. Paste again."));
        return;
      }
      typingRevision++;
      pasteText(text, typedAt);
    } });
    return true;
  };
  // xterm ignores Cmd+arrows. Handle them on the bubble phase, after its textarea
  // keydown listener drains pending IME text, so movement never precedes that text.
  const onCommandArrow = (event: KeyboardEvent): void => {
    if (!isMac || event.target !== term.textarea || event.defaultPrevented || term.options.disableStdin
      || composingRef.current || event.isComposing || event.keyCode === 229
      || !event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const sequence = event.key === "ArrowLeft" ? "\x01" : event.key === "ArrowRight" ? "\x05" : null;
    if (sequence === null) return;
    event.preventDefault();
    term.input(sequence);
  };
  const codexPaste = () => m.deps.agentRef.current === "codex" && !mirroredRef.current && term.modes.bracketedPasteMode;
  let lastSyllable: { target: string; stretch: string; at: number } | null = null;
  // Without explicit paste boundaries Codex can take the following Enter as another pasted newline.
  const codexWireText = (pane: string, typed: Typed): string | null => {
    const { input } = typed;
    const previous = lastSyllable;
    lastSyllable = null;
    if (typed.codexNewlineFor !== undefined) {
      if (typed.codexNewlineFor !== m.deps.outputTargetRef.current || !codexPaste() || typed.secret
        || m.promptUnknownFor === pane || m.deps.secretNowRef.current() !== null) return null;
      return bracketTextForPaste("\r", true);
    }
    if (typed.secret || typed.automatic || typed.keys !== null || pasting || pasteMark !== null || !codexPaste()
      || !/^[\p{L}\p{M}\p{N} ]{1,64}$/u.test(input)) return input;
    if (/^.{2}/u.test(input)) return bracketTextForPaste(input, true);
    if (!HANGUL.test(input)) return input;
    const at = performance.now();
    const target = m.deps.outputTargetRef.current;
    const stretch = socket.inputStretch(pane);
    lastSyllable = { target, stretch, at };
    return bracketTextForPaste(input, previous?.target === target && previous.stretch === stretch && at - previous.at <= CODEX_BURST_MS);
  };
  // a key, a chord or text for the pane: sent now, or, when the pane cannot take it, told or held for review
  // true when sent; what is not sent is held or told here
  const sendTyped = (current: string, typed: Typed): boolean => {
    // An arrow pressed after this attachment showed its DECCKM goes as text, also while output is still on its
    // way to xterm (#4123): a named key waits out hc's typing quiet period, and so does all typing behind it.
    // Logical type-ahead arrows and arrows pressed before that witness stay named.
    const rawArrow = typed.arrowModeEpoch !== undefined && typed.arrowModeEpoch !== null
      && typed.arrowModeEpoch === m.arrowModeEpoch && socket.typesArrows();
    if (typed.keys !== null && (typed.chord || !rawArrow)) {
      lastSyllable = null;
      if (socket.sendKeys(current, typed.keys, typed.typedAt)) { noteSentTyped(current, typed); predictSent(typed, false); return true; }
      // A named arrow that could not be sent must never fall through as its possibly stale CSI bytes.
      if (typed.arrowModeEpoch !== undefined) {
        retainTyped(current, typed, false);
        return false;
      }
    }
    const text = typed.chord || holdPendingTextRef.current ? null : codexWireText(current, typed);
    if (text !== null && socket.sendInput(current, text, typed.stop, typed.automatic === true, typed.secret, typed.typedAt)) {
      noteSentTyped(current, typed);
      predictSent(typed, true);
      return true;
    }
    lastSyllable = null;
    retainTyped(current, typed, false);
    return false;
  };
  // A key that left is drawn ahead of its echo (terminalInput/predict.ts) only as plain typing, judged when it was entered
  // (Typed.plain), sent as bytes: never a named key (hc holds those for its typing pause) or a password. The mount's gate
  // (a watched, mirrored, followed, recovering or agent's pane, a held draft) is read again at every draw. The terminal's
  // own replies are no typing at all.
  const predictSent = (typed: Typed, raw: boolean): void => {
    // every send of the typing is counted, the terminal's replies too: an input it did not count was another path's
    m.ownInputs++;
    if (typed.automatic === true) return;
    term.predictTyped(typed.input, raw && typed.plain === true && !typed.secret);
  };
  // the key bar's History keeps a line typed here once Enter sends it (sentHistory.ts); a mouse report is no typing
  const noteSentTyped = (current: string, typed: Typed): void => {
    if (typed.automatic === true || /^\x1b\[(<|M)/.test(typed.input)) return;
    // a Ctrl chord on a letter is that letter's control, never the letter it was typed with (Ctrl+C or Ctrl+U
    // starts a fresh line); a Shift chord or a control key keeps what it types; any other chord leaves the line unknown
    const key = typed.keys?.[0] ?? "";
    const letter = typed.chord ? /^ctrl\+([a-z])$/i.exec(key)?.[1] : undefined;
    const input = !typed.chord || /^shift\+[^+]+$/.test(key) || /^[\x00-\x1f\x7f]$/.test(typed.input) ? typed.input
      : (letter !== undefined ? controlCode(letter) : null) ?? "\x1b";
    noteTyped(machineId, paneStorageId(machineId, current), input, typed.secret, onCursorLine);
  };
  // the line is on screen as Enter goes: a prompt that does not echo (a password) never shows it
  const onCursorLine = (line: string): boolean => echoed(beforeCursor(term.buffer.active), line);
  // what the pane could not take: told, or held for review (`secretNow`: a masked prompt is on screen now)
  const retainTyped = (current: string, typed: Typed, secretNow: boolean): void => {
    if (!m.drainingWaitList && typed.automatic !== true && socket.connected && socket.state !== "probing"
      && !socket.canInput(current) && !heldRef.current && !observeRef.current) {
      const stretch = `${current}:${socket.inputStretch(current)}`;
      if (m.unreadyRetainStretch !== stretch) {
        m.unreadyRetainStretch = stretch;
        socket.recordResumeHold("resume_held", { pending: 1, result: "refused" }, true);
      }
    }
    if (typed.chord) {
      // Shortcuts are never retained as offline text: a chord the terminal cannot take now
      // (not ready, disconnected) is told, not dropped in silence. Only one typed while an idle
      // pane is taken back waits, with the keys around it, for that attach (waitList)
      const t = tRef.current; // the language of now, not of the attach
      setInputError(t("Not sent: the terminal is not ready for keys."));
      return;
    }
    if (typed.secret || secretNow) {
      const t = tRef.current;
      setInputError(t("Not sent: the terminal is not ready, and a password is never held for later."));
      return;
    }
    // A closed socket, an attachment still opening, or a failed synchronous send:
    // keep printable input for explicit review, never replay it automatically.
    if (draftPaneRef.current !== current) {
      draftPaneRef.current = current;
      setDraft(EMPTY_DRAFT);
    }
    setDraft((prev) => applyToDraft(prev, typed.input));
    if (!draftIsEmpty(applyToDraft(EMPTY_DRAFT, typed.input))) draftHeldForRef.current = current;
    // A key the draft cannot hold (Escape, Enter, an arrow, typed right as the terminal opens, say) is told, never
    // lost in silence. Not Backspace, which edits the draft, nor a mouse report, nor what xterm sends by itself, which
    // no one typed (a focus report, its answers to the program's queries). Told apart at the source, not by the bytes:
    // Shift+F3 sends what a cursor-position report does, Alt+] the start of a colour report.
    else if (typed.automatic !== true && !/^([\x7f\b\x17]+|\x1b\[(<|M)[\s\S]*)$/.test(typed.input)) {
      setInputError(tRef.current("Not sent: the terminal is not ready for keys."));
    }
  };
  // what someone typed, pasted or pressed, told apart from the terminal's own answers to the program at their source
  let userTyped = false;
  let userMouse = false;
  const userInput = {
    take: (): { automatic: boolean; mouse: boolean } => {
      const automatic = !userTyped;
      const mouse = userTyped && userMouse;
      userTyped = false;
      userMouse = false;
      return { automatic, mouse };
    },
  };
  const typeData = (data: string): void => {
    const { automatic, mouse } = userInput.take();
    if (!automatic && !mouse) typingRevision++;
    if (!m.touchWheelDispatching && (barKeyRef.current !== null || stopKeyRef.current !== null || pasting)) cancelTouchRef.current();
    // the split half following the other half's grid of the same tab draws it only: the active
    // half's terminal answers the program's queries (a second answer would reach it as typing),
    // and a press or key here makes this half the active one before anything is typed
    if (followRef.current) return;
    if (keyboardToggleFocusRef.current && (data === "\x1b[I" || data === "\x1b[O")) return;
    const barKey = barKeyRef.current;
    barKeyRef.current = null;
    // the Stop's mark is for its Escape: text xterm flushes ahead of it (a pending commit) is not the Stop's
    const stopKey = data === "\u001b" ? stopKeyRef.current : null;
    if (stopKey !== null) stopKeyRef.current = null;
    const physicalChord = m.typedChord;
    m.typedChord = null;
    const composed = m.composedChord !== null && data === m.composedChord.letter ? m.composedChord.chord : null;
    const hangulChord = composed === null && m.hangulUnderModifier && !automatic && !pasting && physicalChord === null && barKey === null && hasModifiers(modifiersRef.current)
      ? twoSetChord(data, modifiersRef.current)
      : null;
    if (composed !== null || hangulChord !== null) m.hangulUnderModifier = false;
    // A Korean syllable or non-2-set letter typed while the key bar's Ctrl or Alt was on names no
    // key: nothing is sent for it, the modifier stays, and the person is told how to send the chord
    // instead. Single 2-set jamo (e.g. ㅊ -> Ctrl+C) were already resolved above.
    if (composed === null && hangulChord === null && m.hangulUnderModifier && !automatic && !pasting && physicalChord === null && barKey === null && HANGUL.test(data)) {
      const t = tRef.current;
      setInputError(t("For Ctrl or Alt keys, switch to the English keyboard or use the key bar's ^C."));
      return;
    }
    // a modified Enter (Shift+Enter's newline, Ctrl+Enter's "send now") is decided on before its
    // rewrite: its sequence may carry no line break at all
    const modifiedEnter = data === "\r" ? enterAs : null;
    const enterChord = modifiedEnter?.key ?? null;
    if (modifiedEnter) data = modifiedEnter.input;
    enterAs = null;
    if (altAs !== null && data === altTyped) data = altAs;
    altAs = null;
    altTyped = null;
    if (commandBackspace && data === "\x7f") data = "\x15";
    if (controlBackspace && data === "\b") data = "\x17";
    commandBackspace = false;
    controlBackspace = false;
    const current = paneRef.current;
    // Hiding a cached pane blurs xterm, which may commit its pending IME text.
    // That abandoned input must reach neither the old PTY nor its held draft.
    if (!current || !presentedRef.current || !shownRef.current || observeRef.current || heldRef.current) return;
    // while a masked prompt is on screen, what is typed goes to the program or nowhere: never
    // into a draft, which is kept in the clear and offered back for review
    promptReads.now();
    const secret = secretRef.current !== null || m.promptUnknownFor === current || watchedPrompt(current);
    const input = data;
    const key = keyFromData(data);
    const chord = enterChord ?? composed ?? hangulChord ?? (!pasting && !composingRef.current && !compositionCommitPendingRef.current
      ? barKey !== null ? barKey.chord
        : physicalChord ?? (hasModifiers(modifiersRef.current) && key !== null ? terminalChord(key, modifiersRef.current) : null)
      : null);
    if (chord !== null && barKey === null && physicalChord === null && enterChord === null) consumeModifiers();
    if (draftHeldForRef.current === current) {
      // A chord or a modified Enter is never held, and never sent beside held text either
      // (Ctrl+J, or Ctrl+Enter under modifyOtherKeys, would run the line).
      // A paste the draft cannot take (an unbracketed tab or control character) is refused too, never sent
      // ahead of the held start.
      const pasted = pasting || input.startsWith("\x1b[200~");
      if (chord !== null || modifiedEnter || (pasted && applyToDraft(EMPTY_DRAFT, input) === EMPTY_DRAFT)) {
        const t = tRef.current;
        setInputError(t("Not sent: send or discard the held input first."));
        return;
      }
      // Text, a paste, Backspace (Ctrl+Backspace's word erase too) and anything with a line break go to the draft, which leaves
      // Enter out, so a partial command never runs. Other control keys (Ctrl+C, Escape, Tab,
      // arrows) still reach the program below: an interrupt must not wait on the draft.
      if (pasted || /[\r\n\x7f\b\x17]/.test(input) || applyToDraft(EMPTY_DRAFT, input) !== EMPTY_DRAFT) {
        if (secret) {
          const t = tRef.current;
          setInputError(t("Not sent: send or discard the held input first."));
          return;
        }
        setDraft((prev) => applyToDraft(prev, input));
        return;
      }
    }
    // Herdr, rather than xterm's legacy encoder, preserves all modifier bits
    // in the keyboard protocol requested by the program in this pane.
    // herdr's attach stream never tells xterm that the program asked for application cursor
    // keys (DECCKM), so xterm's `ESC [ A` misses in less, git log and other full-screen
    // programs. herdr encodes a named key in the program's own mode (#621). A key the socket
    // cannot take now goes the way typing does below, as an arrow always did. hc's attach does
    // tell xterm, and there sendTyped types the arrow as xterm encoded it.
    const arrow = chord === null && !pasting && !composingRef.current && !compositionCommitPendingRef.current && key?.startsWith("Arrow")
      ? terminalChord(key, NO_STICKY_MODIFIERS) : null;
    const typed: Typed = { input, keys: arrow !== null ? [arrow] : chord !== null ? [chord] : null, chord: chord !== null, stop: stopKey !== null && input === "\u001b", secret,
      ...(modifiedEnter?.codexNewlineFor !== undefined ? { codexNewlineFor: modifiedEnter.codexNewlineFor } : {}),
      // a Stop's keys are dated to the Stop: its second Escape, sent later, goes only over a link up since then
      // xterm's own reply (automatic) belongs to no typing: it neither takes nor clears the mark
      typedAt: pasteMark ?? stopKey ?? (automatic ? null : m.beganMark) ?? markTyped(),
      ...(arrow !== null ? { arrowModeEpoch: m.arrowModeWitness === m.arrowModeEpoch ? m.arrowModeEpoch : null } : {}), ...(automatic ? { automatic } : {}),
      // judged as it is entered: a paste or a composition waiting in a queue is no plain key when it leaves
      ...(chord === null && !automatic && !pasting && pasteMark === null && !composingRef.current && !compositionCommitPendingRef.current ? { plain: true as const } : {}) };
    if (!composingRef.current && !automatic) m.beganMark = null;
    adoptTypeAhead(current);
    const genuineTypedInput = !automatic && !mouse && !m.touchWheelDispatching && (pasting || !isNonTypingControlSequence(input));
    // typed into a tab taking its pane back from idleness: it waits for the new attach (never a password)
    if (waitList.pane !== null && waitList.pane !== current) waitList.take();
    // a mouse report is for the grid it was pressed on: the attach redraws the pane at another, so it is not kept
    if (waitList.pane !== null && /^\x1b\[(<|M)/.test(input)) return;
    // A provisional relay reads CLOSING until its proof. Otherwise hold earlier keys for review before this one.
    if (waitList.pane !== null && !socket.connected && !waitList.awaitingProof) waitList.fail();
    else if (waitList.push(typed, secret)) {
      if (genuineTypedInput) followTypedCursor();
      return;
    }
    if (sendTyped(current, typed) && genuineTypedInput) followTypedCursor();
  };
  // a click a program asked for without SGR (mode 1000 alone) is reported in X10 bytes, which go as typing does
  // while they are printable ASCII (within 94 columns and rows; 0x7f would read as Backspace). Past that they are
  // no text the pane's input carries: a press or move there is dropped, and a release is kept at the last cell it
  // can name, so a press that was sent always gets its release.

  // Browsers expose dropped files as bytes, not local paths. Save them beside
  // the pane and paste the returned paths; never send Enter with a drop.
  let fileQueue: Promise<void> = Promise.resolve();
  const uploadFiles = (files: File[], still?: () => boolean): void => {
    const pane = paneRef.current;
    if (!pane || !socket.connected || term.options.disableStdin) return;
    const typedAt = markTyped();
    const view = m.viewRef.current.changes;
    const current = () => view === m.viewRef.current.changes && (still?.() ?? true);
    fileQueue = fileQueue.then(() => uploadBatch(pane, files, current, typedAt));
  };
  const uploadBatch = async (pane: string, files: File[], still: () => boolean, typedAt: number): Promise<void> => {
    if (paneRef.current !== pane || !socket.connected || term.options.disableStdin || !still()) return;
    try {
      for (const file of files) assertAttachable(file);
      const paths: string[] = [];
      for (const file of files) paths.push(await uploadFileRef.current(pane, file));
      // An upload can finish after the user has switched panes or lost input access.
      if (paneRef.current !== pane || !activeRef.current || chatViewRef.current || !socket.connected || term.options.disableStdin || !still()) return;
      // a line break in a path (a pane's folder may hold one) would reach the program as Enter
      if (paths.some((path) => CONTROL_CHARACTER.test(path))) {
        const t = tRef.current;
        noteClipboard(t("Not pasted: the file's path holds a line break, which the terminal would take as Enter."));
        return;
      }
      pasteText(paths.map((path) => `'${path.replaceAll("'", "'\\''")}'`).join(" ") + " ", typedAt);
      if (activeRef.current && !findOpenRef.current) term.focus();
    } catch (error) {
      if (paneRef.current === pane) noteClipboard(error instanceof AttachmentTooLargeError ? error.message : plainError(error));
    }
  };
  const onFilePaste = (event: ClipboardEvent): void => {
    // xterm handles text (and bracketed paste) itself. A file-only clipboard
    // needs the upload route instead; copied paths must remain native text.
    if (event.clipboardData?.getData("text/plain")) return;
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    uploadFiles(files);
  };
  const onDragOver = (event: DragEvent): void => {
    if (!event.dataTransfer) return;
    if (!event.dataTransfer.types.some((type) => type === "Files" || type === "text/plain")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = term.options.disableStdin ? "none" : "copy";
  };
  const onDrop = (event: DragEvent): void => {
    event.preventDefault();
    if (!event.dataTransfer || !socket.connected || term.options.disableStdin) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) {
      uploadFiles(files);
      return;
    }
    const text = event.dataTransfer.getData("text/plain");
    if (text) {
      if (reviewPaste(text)) return;
      pasteText(text, markTyped());
      if (activeRef.current) term.focus();
    }
  };
  const attach = (): void => {
    onModifiedEnter = term.onKey(({ key, domEvent: event }) => {
      enterAs = null;
      if (term.options.disableStdin || key !== "\r" || event.key !== "Enter" || event.altKey || event.metaKey || event.keyCode === 229) return;
      if (event.isComposing) {
        if (event.keyCode === 13 && event.shiftKey && !event.ctrlKey && codexPaste() && m.promptUnknownFor !== paneRef.current
          && m.deps.secretNowRef.current() === null) enterAs = { input: "\x1b\r", codexNewlineFor: m.deps.outputTargetRef.current };
        return;
      }
      if (event.shiftKey && !event.ctrlKey) enterAs = { input: "\x1b\r" };
      else if (event.ctrlKey && !event.shiftKey) {
        const windows = paneRef.current !== null && socket.offersWindowsFit(paneRef.current);
        const chord = mirroredCtrlEnterKey(fixedGridRef.current, modifyOtherKeysRef.current, windows);
        const input = chord !== null ? "\r" : ctrlEnterSequence(modifyOtherKeysRef.current, windows, m.deps.agentRef.current);
        if (input !== null) enterAs = { input, key: chord };
      }
    });
    onAltKey = term.onKey(({ key, domEvent: event }) => {
      altAs = event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing && event.keyCode !== 229
        ? altOtherKeySequence(event, key, modifyOtherKeysRef.current) : null;
      altTyped = altAs !== null ? key : null;
      // the key's data follows at once, or never (stdin off, the following half): nothing later, a paste of ESC k
      // say, may take the rewrite
      if (altAs !== null) queueMicrotask(() => { altAs = null; altTyped = null; });
    });
    onCommandBackspace = term.onKey(({ key, domEvent: event }) => {
      const backspace = !term.options.disableStdin && event.type === "keydown" && event.key === "Backspace"
        && !event.altKey && !event.shiftKey && !event.isComposing && event.keyCode !== 229;
      commandBackspace = backspace && isMac && key === "\x7f" && event.metaKey && !event.ctrlKey;
      controlBackspace = backspace && key === "\b" && event.ctrlKey && !event.metaKey && mirroredRef.current === false;
    });
    host.addEventListener("beforeinput", onKeyboardPaste, true);
    host.addEventListener("input", onKeyboardPaste, true);
    host.addEventListener("paste", onPaste, true);
    host.addEventListener("keydown", onTyped, true);
    host.addEventListener("input", onTyped, true);
    host.addEventListener("paste", onTyped, true);
    host.addEventListener("compositionstart", textBegan, true);
    host.addEventListener("paste", textBegan, true);
    host.addEventListener("keydown", plainKey, true);
    host.addEventListener("keyup", releaseEnter, true);
    host.addEventListener("blur", releaseEnter, true);
    host.addEventListener("compositionend", compositionDone, true);
    host.addEventListener("keydown", onCommandArrow);
    userInputSubscription = term.onUserInput((mouse) => { userTyped = true; userMouse = mouse; });
    onData = term.onData(typeData);
    onBinary = term.onBinary((data) => {
      const report = /^\x1b\[M([\s\S])([\s\S])([\s\S])$/.exec(data);
      if (!report) { userInput.take(); return; }
      const [, button, col, row] = report as unknown as [string, string, string, string];
      const code = button.charCodeAt(0) - 32;
      const release = (code & 3) === 3 && (code & 96) === 0;
      const within = (cell: string): string => (cell > "\x7e" ? "\x7e" : cell);
      if (!release && (col > "\x7e" || row > "\x7e")) { userInput.take(); return; }
      typeData(`\x1b[M${button}${within(col)}${within(row)}`);
    });
    attachFilesRef.current = uploadFiles;
    gridPasteRef.current = (text: string): boolean => {
      if (!socket.connected || term.options.disableStdin) return false;
      if (!reviewPaste(text)) pasteText(text, markTyped());
      return true;
    };
    host.addEventListener("paste", onFilePaste, { capture: true });
    host.addEventListener("dragover", onDragOver);
    host.addEventListener("drop", onDrop);
  };
  const detach = (): void => {
    attachFilesRef.current = () => {};
    gridPasteRef.current = () => false;
    onModifiedEnter?.dispose();
    onAltKey?.dispose();
    onCommandBackspace?.dispose();
    host.removeEventListener("keydown", onCommandArrow);
    onData?.dispose();
    onBinary?.dispose();
    userInputSubscription?.dispose();
    host.removeEventListener("beforeinput", onKeyboardPaste, true);
    host.removeEventListener("input", onKeyboardPaste, true);
    host.removeEventListener("paste", onPaste, true);
    host.removeEventListener("keydown", onTyped, true);
    host.removeEventListener("input", onTyped, true);
    host.removeEventListener("paste", onTyped, true);
    host.removeEventListener("paste", onFilePaste, { capture: true });
    host.removeEventListener("compositionstart", textBegan, true);
    host.removeEventListener("paste", textBegan, true);
    host.removeEventListener("keydown", plainKey, true);
    host.removeEventListener("keyup", releaseEnter, true);
    host.removeEventListener("blur", releaseEnter, true);
    host.removeEventListener("compositionend", compositionDone, true);
    host.removeEventListener("dragover", onDragOver);
    host.removeEventListener("drop", onDrop);
  };
  return { attach, detach, sendTyped, retainTyped };
}
