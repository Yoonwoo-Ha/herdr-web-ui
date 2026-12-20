import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import type { HerdrSocket } from "./ws.ts";
import type { useSettings } from "./settings.ts";
import type { Settings } from "./settings-model.ts";
import type { Translate } from "./i18n.ts";
import type { TerminalInputHandle } from "../components/TerminalInput.tsx";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { canReadClipboardFiles, canReadClipboardText, clipboardReadRefusal, readClipboardContent } from "./clipboard.ts";
import { KEY_BAR_SHOWN_QUERY, keyBarFloats, keyBarLayoutOf, type KeyBarTextItem } from "./keyBar.ts";
import { readTerminalDraft, TERMINAL_LINE_LIMIT, writeTerminalDraft } from "./terminalDraft.ts";
import { sentHistory, setSentHistoryRecording, subscribeSentHistory } from "./sentHistory.ts";
import { useMediaQuery } from "./useMediaQuery.ts";

type Typed = false | Promise<true | string>;

export interface KeyBarInputs {
  machineId: string;
  settings: Pick<Settings, "keyBarItems" | "keyBarCustomStyle">;
  updateSettings: ReturnType<typeof useSettings>["update"];
  coarse: boolean;
  directTyping: boolean;
  secretActive: boolean;
  t: Translate;
  socketRef: RefObject<HerdrSocket | null>;
  paneRef: RefObject<string | null>;
  stackRef: RefObject<HTMLDivElement | null>;
  lineRef: RefObject<TerminalInputHandle | null>;
  activeRef: RefObject<boolean>;
  presentedRef: RefObject<boolean>;
  secretRef: RefObject<string | null>;
  observeRef: RefObject<boolean>;
  heldRef: RefObject<boolean>;
  endedRef: RefObject<boolean>;
  releasedRef: RefObject<boolean>;
  inputLineRef: RefObject<boolean>;
  selectionSheetGeneration: RefObject<number>;
  attachFilesRef: RefObject<(files: File[], still: () => boolean) => void>;
  gridPasteRef: RefObject<(text: string) => boolean>;
  noteClipboard: (note: string) => void;
  setInputError: (error: string | null) => void;
  commitComposing: () => void;
  sendTerminalLine: (text: string) => Typed;
  insertTerminalText: (text: string) => Typed;
  toggleDirect: () => void;
}

/** What the key bar and the input line type: paste, quick replies, History and text keys, dictation, attached files. */
export function useKeyBarInput({ machineId, settings, updateSettings, coarse, directTyping, secretActive, t, socketRef, paneRef, stackRef, lineRef, activeRef, presentedRef, secretRef, observeRef, heldRef, endedRef, releasedRef, inputLineRef, selectionSheetGeneration, attachFilesRef, gridPasteRef, noteClipboard, setInputError, commitComposing, sendTerminalLine, insertTerminalText, toggleDirect }: KeyBarInputs) {
  // what a paste into the line is for: this PC's pane on this connection, while it can type there.
  // Read at the tap and once the clipboard answers (TerminalInput.tsx): any difference drops the paste
  /** the PC, pane, connection and input lease a paste (the input line) or an attach (direct typing) is for; null while it cannot take one */
  const inputTarget = useCallback((line: boolean): string | null => {
    const socket = socketRef.current;
    const pane = paneRef.current;
    // a pane put out of sight (another pane picked in the split) is no longer where the user pastes
    if (!socket || pane === null || !socket.connected || !activeRef.current || !presentedRef.current || secretRef.current !== null || observeRef.current || heldRef.current || endedRef.current || releasedRef.current || inputLineRef.current !== line) return null;
    return `${paneStorageId(machineId, pane)}:${socket.inputLease(pane)}:${selectionSheetGeneration.current}`;
  }, [machineId]);
  const pasteTarget = useCallback(() => inputTarget(true), [inputTarget]);
  // the key bar's Attach files: what the tap found must still hold when the files are stored, or nothing is typed
  const attachTarget = useCallback(() => {
    const target = inputTarget(false);
    return target === null ? null : (files: File[]) => attachFilesRef.current(files, () => inputTarget(false) === target);
  }, [inputTarget]);

  // the key bar's Paste: into the input line when it is open, else straight into the terminal
  const pasteIntoLine = useCallback(() => {
    if (!inputLineRef.current) {
      // typing goes straight to the terminal: the clipboard is read in the tap and pasted into the grid, only while
      // the tap's target (pane, connection, input lease, the line still put away) holds when the clipboard answers.
      // Where clipboard.read() is available, a clipboard image is uploaded and its quoted path is pasted too.
      const readsFiles = canReadClipboardFiles();
      if (!readsFiles && !canReadClipboardText()) { noteClipboard(t("No clipboard on this page: use the keyboard's own paste")); return; }
      const target = inputTarget(false);
      if (target === null) { setInputError(t("Not pasted: the terminal is not ready.")); return; }
      void readClipboardContent(readsFiles).then((clip) => {
        if (secretActiveRef.current) return;
        if (inputTarget(false) !== target) { setInputError(t("Not pasted: the line or the terminal changed meanwhile. Paste again.")); return; }
        if ("image" in clip) {
          const mime = clip.image.type || "image/png";
          const ext = mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : mime === "image/gif" ? "gif" : mime === "image/svg+xml" ? "svg" : "png";
          const file = clip.image instanceof File && clip.image.name
            ? clip.image
            : new File([clip.image], `ovis-paste-${Date.now()}.${ext}`, { type: mime });
          attachFilesRef.current([file], () => !secretActiveRef.current && inputTarget(false) === target);
          return;
        }
        if (clip.text === "") { setInputError(t("Nothing to paste: the clipboard is empty.")); return; }
        if (!gridPasteRef.current(clip.text)) setInputError(t("Not pasted: the terminal is not ready."));
      }, () => clipboardReadRefusal(t).then(noteClipboard));
      return;
    }
    lineRef.current?.paste();
  }, [inputTarget, noteClipboard, t]);
  // a quick reply from the key bar's Quick replies key: a line sent as the input line sends one
  const sendReply = useCallback((reply: string) => {
    commitComposing();
    const sent = sendTerminalLine(reply);
    if (sent !== false) void sent.then((result) => { if (result !== true) setInputError(result); });
  }, [commitComposing, sendTerminalLine]);
  const floatingBar = coarse && keyBarFloats(settings.keyBarItems, settings.keyBarCustomStyle);
  const lineForOneUse = useRef<symbol | null>(null);
  const linePane = paneRef.current;
  useLayoutEffect(() => () => { lineForOneUse.current = null; }, [machineId, linePane]);
  useLayoutEffect(() => {
    if (directTyping || !activeRef.current || !lineRef.current) lineForOneUse.current = null;
  });
  const openLineForOneUse = useCallback(() => {
    const once = keyBarLayoutOf(settings.keyBarItems) === "lean"
      || !settings.keyBarItems.some((item) => item.type === "control" && item.control === "direct");
    lineForOneUse.current = once ? Symbol() : null;
    toggleDirect();
  }, [settings.keyBarItems, toggleDirect]);
  const endLineUse = useCallback((sent: Typed): Typed => {
    const opening = lineForOneUse.current;
    if (sent !== false && opening !== null) void sent.then((result) => {
      if (result !== true || lineForOneUse.current !== opening) return;
      lineForOneUse.current = null;
      updateSettings({ terminalInputMode: "direct" });
    });
    return sent;
  }, [updateSettings]);
  const sendLine = useCallback((text: string) => endLineUse(sendTerminalLine(text)), [endLineUse, sendTerminalLine]);
  const insertLine = useCallback((text: string) => endLineUse(insertTerminalText(text)), [endLineUse, insertTerminalText]);
  // a password prompt that shows while the clipboard answers gets nothing either: the draft is kept in the clear
  const secretActiveRef = useRef(secretActive);
  secretActiveRef.current = secretActive;
  const pasteFromBar = useCallback(() => {
    commitComposing();
    pasteIntoLine();
  }, [commitComposing, pasteIntoLine]);
  // the key bar's History and text keys: text put into the input line, opened for it when typing goes
  // straight to the terminal, after what the line already holds; nothing is sent
  const sentLines = useSyncExternalStore(subscribeSentHistory, () => sentHistory(machineId));
  // lines are kept only while the bar shows a History key to bring them back: the bar is drawn on a
  // touch screen or a narrow window (KeyBar.css), never on a wide desktop window
  const keyBarShown = useMediaQuery(KEY_BAR_SHOWN_QUERY);
  const historyKey = keyBarShown && settings.keyBarItems.some((item) => item.type === "panel" && item.panel === "history");
  useEffect(() => { setSentHistoryRecording(historyKey); }, [historyKey]);
  const putInLine = useCallback((text: string) => {
    commitComposing();
    const pane = paneRef.current;
    if (pane === null) return;
    if (secretActiveRef.current) {
      setInputError(t("Not put in the input line: the terminal is asking for a password."));
      return;
    }
    const owner = paneStorageId(machineId, pane);
    const held = readTerminalDraft(owner);
    const next = (held === "" || /\s$/.test(held) ? held + text : `${held} ${text}`).slice(0, TERMINAL_LINE_LIMIT);
    writeTerminalDraft(owner, next);
    if (inputLineRef.current) lineRef.current?.focus();
    else openLineForOneUse();
    // the caret after what was put in, once the line shows it (opened just now, it renders first): typing
    // goes on from there, never before it. Nothing put in (the line full) moves nothing
    if (next === held) return;
    requestAnimationFrame(() => {
      const line = stackRef.current?.querySelector<HTMLTextAreaElement>(".terminal-input-text");
      if (line && document.activeElement === line && line.value === next) line.selectionStart = line.selectionEnd = next.length;
    });
  }, [commitComposing, machineId, openLineForOneUse, t]);
  const typeText = useCallback((item: KeyBarTextItem) => {
    // a word still composed goes out first, as before any key-bar key
    commitComposing();
    if (item.enter) { sendReply(item.text); return; }
    if (inputLineRef.current) { putInLine(item.text); return; }
    const typed = insertTerminalText(item.text);
    if (typed === false) setInputError(t("Not sent. Reconnect and try again."));
    else void typed.then((result) => { if (result !== true) setInputError(result); });
  }, [commitComposing, insertTerminalText, putInLine, sendReply, t]);
  // a terminal asking for a password takes nothing that was said: kept in the draft, it would be
  // stored in the clear, so it is dropped (the mic is hidden while one asks, but a take can end there)
  const holdDictation = useCallback((text: string, owner: string) => {
    const pane = paneRef.current;
    if (pane !== null && owner === paneStorageId(machineId, pane) && secretActiveRef.current) return;
    writeTerminalDraft(owner, (readTerminalDraft(owner) + text).slice(0, TERMINAL_LINE_LIMIT));
  }, [machineId]);
  return { pasteTarget, attachTarget, sendReply, floatingBar, sendLine, insertLine, pasteFromBar, sentLines, putInLine, typeText, holdDictation };
}
