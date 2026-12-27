import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ClipboardCheck, X } from "lucide-react";
import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { isImeComposingKey } from "../lib/ime.ts";
import { useT } from "../lib/i18n.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { useMachineApi } from "../lib/machineContext.tsx";
import { UiDialog, UiDialogBody, UiDialogDescription, UiDialogFooter, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";
import { Button } from "./ui/Button.tsx";

interface Props {
  open: boolean;
  text: string;
  fontFamily: string;
  fontSize: number;
  onClose: () => void;
  onCopied: (copied: boolean) => void;
}

/**
 * Frozen plain-text snapshot over the terminal surface so touch devices can use the OS's own
 * browser text selection (native waterdrop handles, magnifier loupe, Copy / Share / Translate
 * callout menu, and momentum scroll) without live terminal output or custom touch handlers
 * cancelling the selection.
 */
export function TerminalSelectOverlay({ open, text, fontFamily, fontSize, onClose, onCopied }: Props) {
  const t = useT();
  const bodyRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLPreElement>(null);
  const [hasNativeSelection, setHasNativeSelection] = useState(false);

  usePhoneSheetBack(onClose, open);

  const selectedInside = useCallback((): string => {
    const node = textRef.current;
    const selection = window.getSelection();
    if (!node || !selection || selection.rangeCount === 0 || selection.isCollapsed) return "";
    const range = selection.getRangeAt(0);
    if (!node.contains(range.commonAncestorContainer)) return "";
    return selection.toString();
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    setHasNativeSelection(false);
    const body = bodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [open, text]);

  useEffect(() => {
    if (!open) return;
    const onSelectionChange = (): void => setHasNativeSelection(selectedInside().length > 0);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("selectionchange", onSelectionChange);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose, selectedInside]);

  if (!open) return null;

  const copySelectedOrAll = (): void => {
    const chosen = selectedInside();
    const payload = chosen.length > 0 ? chosen : text;
    if (!payload) return;
    void copyText(payload).then(onCopied);
  };

  return (
    <div className="terminal-select-overlay" role="dialog" aria-modal="true" aria-label={t("Select terminal text")}>
      <div className="terminal-select-bar">
        <span className="terminal-select-hint">{t("Select text as in a browser")}</span>
        <div className="terminal-select-actions">
          <Button onClick={copySelectedOrAll}>
            <ClipboardCheck aria-hidden="true" />
            {hasNativeSelection ? t("Copy") : t("Copy all")}
          </Button>
          <Button variant="primary" onClick={onClose}>
            <X aria-hidden="true" />
            {t("Done")}
          </Button>
        </div>
      </div>
      <div className="terminal-select-body" ref={bodyRef}>
        <pre className="terminal-select-text" ref={textRef} style={{ fontFamily, fontSize: `${fontSize}px` }}>{text}</pre>
      </div>
    </div>
  );
}

/** A passive pane.read, independent of herdr's shared scroll and search position. */
export function TerminalHistorySnapshot({ paneId, onClose }: { paneId: string; onClose: () => void }) {
  const t = useT();
  const { fetchPaneTranscript } = useMachineApi();
  const [revision, setRevision] = useState(0);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const hit = useRef<HTMLElement>(null);
  useEffect(() => {
    const read = new AbortController();
    setFailed(false);
    setText(null);
    setAt(0);
    void fetchPaneTranscript(paneId, 2000, read.signal).then(result => {
      if (read.signal.aborted) return;
      if (result.pane_id !== paneId || typeof result.text !== "string") setFailed(true);
      else setText(result.text);
    }, () => { if (!read.signal.aborted) setFailed(true); });
    return () => read.abort();
  }, [fetchPaneTranscript, paneId, revision]);
  // Mark one match, even for a single character in a large log. The whole text stays selectable.
  const hits = useMemo(() => {
    if (!query || !text) return [];
    const matches: number[] = [];
    for (let start = 0; start < text.length;) {
      const found = text.indexOf(query, start);
      if (found < 0) break;
      matches.push(found);
      start = found + query.length;
    }
    return matches;
  }, [query, text]);
  const index = hits[at];
  useLayoutEffect(() => {
    if (hit.current) hit.current.scrollIntoView?.({ block: "center" });
    else if (body.current && !query) body.current.scrollTop = body.current.scrollHeight;
  }, [index, query, text]);
  const step = (by: number) => { if (hits.length) setAt(i => (i + by + hits.length) % hits.length); };
  return <UiDialog open onClose={onClose} className="w-[min(100%,var(--dialog-w))]">
    <UiDialogHeader>
      <UiDialogTitle>{t("Read a copy")}</UiDialogTitle>
      <Button variant="icon" aria-label={t("Close")} onClick={onClose}><X aria-hidden="true" /></Button>
    </UiDialogHeader>
    <UiDialogDescription>{t("Up to 2,000 recent lines. Searching or scrolling this copy leaves other screens in place.")}</UiDialogDescription>
    <div className="flex items-center gap-1 p-2">
      <input type="search" className="input min-w-0 flex-1" aria-label={t("Find in terminal")} placeholder={t("Find in terminal")} value={query}
        maxLength={1024} onChange={event => { setQuery(event.target.value); setAt(0); }}
        onKeyDown={event => { if (event.key === "Enter" && !isImeComposingKey(event)) { event.preventDefault(); step(event.shiftKey ? -1 : 1); } }} />
      <span className="text-meta tabular-nums" role="status">{query && text !== null ? hits.length ? t("{current} of {total}", { current: at + 1, total: hits.length }) : t("No matches") : ""}</span>
      <Button variant="icon" aria-label={t("Previous match")} disabled={!hits.length} onClick={() => step(-1)}><ArrowUp /></Button>
      <Button variant="icon" aria-label={t("Next match")} disabled={!hits.length} onClick={() => step(1)}><ArrowDown /></Button>
    </div>
    <UiDialogBody ref={body} className="terminal-select-body">
      {failed ? <p role="alert">{t("Could not read the terminal output.")}</p> : text === null ? <p role="status">{t("Loading…")}</p>
        : <pre className="terminal-select-text">{index === undefined ? text : <>{text.slice(0, index)}<mark ref={hit}>{text.slice(index, index + query.length)}</mark>{text.slice(index + query.length)}</>}</pre>}
    </UiDialogBody>
    <UiDialogFooter>
      <Button disabled={text === null && !failed} onClick={() => setRevision(r => r + 1)}>{t("Refresh")}</Button>
      <Button variant="primary" onClick={onClose}>{t("Done")}</Button>
    </UiDialogFooter>
  </UiDialog>;
}
