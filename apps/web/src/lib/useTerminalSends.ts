import { useCallback, useLayoutEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { HerdrSocket, SubmitDelivery, SubmitResult, SubmitSelection } from "./ws.ts";
import type { MachineSession } from "./machineSession.ts";
import { EMPTY_DRAFT } from "./draft.ts";
import { keyboardControl } from "./keyboardControl.ts";
import { composerMessage, composerPayload, insertNote, submitNote, submitNotTyped } from "./compose.ts";
import { afterSend, afterSettled, greetingMemory, rememberGreeting } from "./greeting.ts";
import { hasModifiers, terminalChord, type StickyModifiers } from "./keys.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { pendingMessages } from "./pendingMessages.ts";
import { beforeCursor, cursorRow, echoed, forgetTyped, noteTyped, rememberOnceEchoed } from "./sentHistory.ts";
import type { PaneSubmitRetention } from "./paneSubmitRetention.ts";
import type { Translate } from "./i18n.ts";
import type { GhosttyTerminal } from "./ghostty/terminal.ts";
import type { InputDraft } from "./draft.ts";
import type { Settings } from "./settings-model.ts";

export interface TerminalSendsDeps {
  activeRef: RefObject<boolean>;
  agent: string | null;
  chatView: boolean;
  cancelTouchRef: RefObject<() => void>;
  coarse: boolean;
  composingRef: RefObject<boolean>;
  directTyping: boolean;
  draft: InputDraft;
  draftHeldForRef: RefObject<string | null>;
  followCursorRef: RefObject<() => void>;
  heldRef: RefObject<boolean>;
  hostRef: RefObject<HTMLDivElement | null>;
  inputLine: boolean;
  keyboardHeld: boolean;
  keyboardOwnerRef: RefObject<string>;
  keyboardToggleFocusRef: RefObject<boolean>;
  lineFocus: RefObject<{ focus(): boolean } | null>;
  lineComposingRef: RefObject<boolean>;
  machineId: string;
  modifiersRef: RefObject<StickyModifiers>;
  consumeModifiers: () => void;
  onChatSuggestion: (pane: string, value: string | null) => void;
  onImmediateSubmit: () => void;
  paneId: string | null;
  paneRef: RefObject<string | null>;
  pendingEpochRef: RefObject<number>;
  pendingSubmissionsRef: RefObject<Set<{ pane: string; socket: HerdrSocket; epoch: number }>>;
  reassertIfStaleRef: RefObject<() => void>;
  redrawGreeting: () => void;
  releaseRef: RefObject<() => void>;
  secretRef: RefObject<string | null>;
  sessionRef: RefObject<MachineSession | null>;
  setChatRefresh: Dispatch<SetStateAction<number>>;
  setChatSent: Dispatch<SetStateAction<number>>;
  setChatUnsent: Dispatch<SetStateAction<number>>;
  setDraft: (value: InputDraft | ((previous: InputDraft) => InputDraft)) => void;
  socketRef: RefObject<HerdrSocket | null>;
  stillOpenNote: (open: { pane: string; agent: string; command: string; named: boolean; history: string | undefined }) => string;
  stillOpenRef: RefObject<{ pane: string; agent: string; command: string; named: boolean; history: string | undefined } | null>;
  submitRetention: PaneSubmitRetention | null;
  tRef: RefObject<Translate>;
  termRef: RefObject<GhosttyTerminal | null>;
  updateSettings: (patch: Partial<Settings>) => void;
}

export function useTerminalSends(deps: TerminalSendsDeps) {
  const { onImmediateSubmit } = deps;
  const { activeRef, agent, cancelTouchRef, chatView, coarse, composingRef, directTyping, draft, draftHeldForRef, followCursorRef, heldRef, hostRef, inputLine, keyboardHeld, keyboardOwnerRef, keyboardToggleFocusRef, lineComposingRef, lineFocus, machineId, modifiersRef, consumeModifiers, onChatSuggestion, paneId, paneRef, pendingEpochRef, pendingSubmissionsRef, reassertIfStaleRef, redrawGreeting, releaseRef, secretRef, sessionRef, setChatRefresh, setChatSent, setChatUnsent, setDraft, socketRef, stillOpenNote, stillOpenRef, submitRetention, tRef, termRef, updateSettings } = deps;
  const sendDraft = useCallback(() => {
    const socket = socketRef.current;
    const pane = paneRef.current;
    if (!socket || !pane || draft.text.length === 0 || !socket.connected || secretRef.current !== null || heldRef.current) return;
    // a frame the socket refuses (input not ready yet) keeps the draft, on screen and on disk, for
    // another try or Discard; it is never queued
    cancelTouchRef.current();
    if (socket.sendInput(pane, draft.text)) {
      setDraft(EMPTY_DRAFT);
      termRef.current?.noteTyping();
      termRef.current?.scrollToBottom();
      followCursorRef.current();
    }
  }, [draft]);

  const discardDraft = useCallback(() => {
    setDraft(EMPTY_DRAFT);
  }, []);

  // the composer goes straight to the socket, not through onData: an armed key-bar Ctrl
  // must not turn a one-letter message into a control key. Offline it sends nothing and
  // keeps its text (never-queue); a message the server could not deliver keeps it too,
  // with the reason. Bracketed-paste wrapping follows the pane program's mode.
  const submitComposerMessage = useCallback((text: string, delivery: SubmitDelivery = "immediate", clearDraft?: string, sendAnyway = false, resendId?: string, generation?: number, agentOnly = false, holdOnly = false, commandKey?: string, selection?: SubmitSelection, withheld?: "send" | "take_back"): Promise<SubmitResult> | null => {
    const term = termRef.current;
    const socket = socketRef.current;
    const session = sessionRef.current;
    const pane = paneRef.current;
    if (!term || !socket || !session || pane === null || secretRef.current !== null || heldRef.current) return null;
    // its Enter would run the pty's line without the start a held draft keeps
    if (draftHeldForRef.current === pane) return Promise.resolve({ ok: false, code: "held_input", message: "send or discard the held input first" });
    // Take it back types nothing and sends nothing: none of a send's marks on the chat
    if (withheld === "take_back") return socket.submit(pane, composerMessage(text), composerPayload(text, term.modes.bracketedPasteMode), false, "immediate", undefined, false, undefined, undefined, false, false, undefined, undefined, selection, withheld);
    const epoch = session.epoch;
    // Chat stays open after its agent exits, and only the pane's shell is there to take the words then: such a message asks
    // the PC for an agent, which refuses it and types nothing. A message to a named agent asks only where its sender does:
    // the PC finds no agent behind a wrapper, and types a message for an agent alone without its OpenCode skills
    agentOnly ||= agent === null;
    const sent = socket.submit(pane, composerMessage(text), composerPayload(text, term.modes.bracketedPasteMode), false, delivery, clearDraft, sendAnyway, resendId, generation, agentOnly, holdOnly, commandKey,
      delivery === "immediate" && !holdOnly ? () => {
        if (paneRef.current === pane && socketRef.current === socket && sessionRef.current?.epoch === epoch) onImmediateSubmit();
      } : undefined, selection, withheld);
    if (sent === null) return null;
    const releaseSubmit = submitRetention?.retain(pane);
    const submission = delivery !== "immediate" ? { pane, socket, epoch } : null;
    if (submission) pendingSubmissionsRef.current.add(submission);
    term.scrollToBottom();
    if (delivery === "immediate") setChatSent((current) => current + 1);
    const owner = paneStorageId(machineId, pane);
    const history = greetingMemory(owner).history;
    if (delivery === "immediate") { rememberGreeting(owner, afterSend(greetingMemory(owner))); redrawGreeting(); }
    onChatSuggestion(pane, null);
    return sent.then((result) => {
      const selected = selection === undefined || selection.current();
      const typed = selected && (result.ok ? result.pending === undefined : !submitNotTyped(result.code));
      if (delivery === "immediate") {
        rememberGreeting(owner, afterSettled(greetingMemory(owner), typed, history)); redrawGreeting();
        if (selected && !typed && paneRef.current === pane) setChatUnsent((current) => current + 1);
      } else if (typed) {
        rememberGreeting(owner, afterSettled(afterSend(greetingMemory(owner)), true, history)); redrawGreeting();
      }
      if (!result.ok) return result;
      if (result.pending) {
        session.acceptPending(pane, result.pending, epoch, result.replayed);
      } else if (selected && paneRef.current === pane) {
        if (delivery !== "immediate") setChatSent((current) => current + 1);
        setChatRefresh((current) => current + 1);
      }
      return result;
    }, (error: unknown) => {
      rememberGreeting(owner, afterSettled(delivery === "immediate" ? greetingMemory(owner) : afterSend(greetingMemory(owner)), selection?.current() ?? true, history)); redrawGreeting();
      throw error;
    }).finally(() => {
      if (submission) pendingSubmissionsRef.current.delete(submission);
      releaseSubmit?.();
      if (paneRef.current === pane && socketRef.current === socket && pendingEpochRef.current === epoch) releaseRef.current();
    });
  }, [agent, onChatSuggestion, onImmediateSubmit, machineId, submitRetention]);

  const sendComposerText = useCallback((text: string, delivery: "queue" | "immediate" = "immediate"): false | Promise<true | string> => {
    const pane = paneRef.current;
    // a screen a peek left open would take it: the row keeps it (the notice's close, or the screen's, lets it go)
    const open = stillOpenRef.current;
    if (pane !== null && open !== null && open.pane === pane) return Promise.resolve(stillOpenNote(open));
    if (agent === "claude") return Promise.resolve(submitNote("session_target_unsupported", "", agent));
    const result = submitComposerMessage(text, delivery);
    return result === null ? false : result.then((answer) => {
      if (!answer.ok) return submitNote(answer.code, answer.message, agent);
      // an older bridge took it with no receipt: the held row goes, a row not confirmed keeps its text
      if (answer.unconfirmed && pane !== null) pendingMessages.keepUnconfirmed(paneStorageId(machineId, pane), text);
      return true;
    });
  }, [submitComposerMessage, agent, machineId, stillOpenNote]);

  const sendTerminalLine = useCallback((text: string): false | Promise<true | string> => {
    const term = termRef.current;
    const socket = socketRef.current;
    const pane = paneRef.current;
    if (!term || !socket || pane === null || secretRef.current !== null) return false;
    // its text and Enter would land beside the held draft: Send or Discard that first
    if (draftHeldForRef.current === pane) return Promise.resolve(tRef.current("Not sent: send or discard the held input first."));
    const message = composerMessage(text);
    const payload = message.includes("\n") ? composerPayload(text, term.modes.bracketedPasteMode) : message;
    reassertIfStaleRef.current();
    cancelTouchRef.current();
    // History looks for the line's echo from here down, never in what the screen showed before
    const sentAt = cursorRow(term);
    const sent = socket.submit(pane, message, payload, true);
    if (sent === null) return false;
    consumeModifiers();
    const releaseSubmit = submitRetention?.retain(pane);
    term.noteTyping();
    term.scrollToBottom();
    followCursorRef.current();
    forgetTyped(paneStorageId(machineId, pane));
    return sent.then((result) => {
      if (!result.ok) return submitNote(result.code, result.message);
      rememberOnceEchoed(term, machineId, text, sentAt);
      return true;
    }).finally(() => {
      releaseSubmit?.();
      if (paneRef.current === pane && socketRef.current === socket) releaseRef.current();
    });
  }, [submitRetention, machineId]);

  const insertTerminalText = useCallback((text: string): false | Promise<true | string> => {
    const term = termRef.current;
    const socket = socketRef.current;
    const pane = paneRef.current;
    if (!term || !socket || pane === null || secretRef.current !== null) return false;
    // its text would land beside the held draft: Send or Discard that first
    if (draftHeldForRef.current === pane) return Promise.resolve(insertNote("held_input", ""));
    const sent = socket.insert(pane, text);
    if (sent === null) return false;
    const releaseInsert = submitRetention?.retain(pane);
    term.noteTyping();
    term.scrollToBottom();
    followCursorRef.current();
    return sent.then((result) => {
      if (!result.ok) return insertNote(result.code, result.message);
      // typed into the line being typed straight in: its Enter keeps it with the rest (sentHistory.ts)
      noteTyped(machineId, paneStorageId(machineId, pane), text, false, () => false);
      return true;
    }).finally(() => {
      releaseInsert?.();
      if (paneRef.current === pane && socketRef.current === socket) releaseRef.current();
    });
  }, [submitRetention, machineId]);

  const reassertGrid = useCallback(() => {
    if (keyboardToggleFocusRef.current) return;
    reassertIfStaleRef.current();
  }, []);

  const pressEnter = useCallback((): boolean | string => {
    const socket = socketRef.current;
    const pane = paneRef.current;
    if (!socket || pane === null || !socket.connected) return false;
    // Enter beside a held draft would run the pty's line without the held start
    if (draftHeldForRef.current === pane) return tRef.current("Not sent: send or discard the held input first.");
    reassertIfStaleRef.current();
    cancelTouchRef.current();
    const modified = hasModifiers(modifiersRef.current);
    const sent = modified
      ? socket.sendKeys(pane, [terminalChord("Enter", modifiersRef.current)!]) : socket.sendInput(pane, "\r");
    if (modified) consumeModifiers();
    // the input row's Enter ends the line typed straight in, as a typed Enter does (sentHistory.ts)
    const term = termRef.current;
    if (sent && !modified && term) noteTyped(machineId, paneStorageId(machineId, pane), "\r", false, (line) => echoed(beforeCursor(term.buffer.active), line));
    if (sent) term?.noteTyping();
    term?.scrollToBottom();
    if (sent) followCursorRef.current();
    return sent;
  }, [machineId]);

  const toggleDirect = useCallback(() => {
    if (composingRef.current || lineComposingRef.current) return;
    updateSettings({ terminalInputMode: directTyping ? "line" : "direct" });
  }, [directTyping, updateSettings]);

  const directTypingRef = useRef(directTyping);
  useLayoutEffect(() => {
    const wasDirect = directTypingRef.current;
    const turnedOn = directTyping && !wasDirect;
    directTypingRef.current = directTyping;
    const textarea = hostRef.current?.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea");
    if (!textarea) return;
    const keyboardUp = keyboardControl.view(keyboardOwnerRef.current).direction === "hide";
    if (inputLine) {
      textarea.setAttribute("inputmode", "none");
      if (document.activeElement !== textarea) return;
      keyboardToggleFocusRef.current = true;
      try {
        if (wasDirect && coarse && keyboardUp) {
          if (!lineFocus.current?.focus()) textarea.blur();
        } else textarea.blur();
      } finally {
        keyboardToggleFocusRef.current = false;
      }
    } else {
      textarea.removeAttribute("inputmode");
      if (activeRef.current && coarse && !chatView && turnedOn && keyboardUp) termRef.current?.focus();
    }
  }, [inputLine, coarse, chatView, directTyping, paneId]);

  useLayoutEffect(() => {
    if (inputLine) return;
    const textarea = hostRef.current?.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea");
    if (!textarea) return;
    if (keyboardHeld) textarea.setAttribute("inputmode", "none");
    else textarea.removeAttribute("inputmode");
  }, [keyboardHeld, inputLine, coarse, chatView, directTyping, paneId]);

  return { sendDraft, discardDraft, submitComposerMessage, sendComposerText, sendTerminalLine, insertTerminalText, reassertGrid, pressEnter, toggleDirect };
}
