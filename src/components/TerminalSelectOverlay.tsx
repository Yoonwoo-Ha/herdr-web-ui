import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ClipboardCheck, X } from "lucide-react";
import { copyText } from "../lib/clipboard.ts";
import { useT } from "../lib/i18n.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";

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
          <button type="button" className="terminal-banner terminal-banner-action terminal-quote" onClick={copySelectedOrAll}>
            <ClipboardCheck aria-hidden="true" />
            {hasNativeSelection ? t("Copy") : t("Copy all")}
          </button>
          <button type="button" className="terminal-banner terminal-banner-action terminal-quote" onClick={onClose}>
            <X aria-hidden="true" />
            {t("Done")}
          </button>
        </div>
      </div>
      <div className="terminal-select-body" ref={bodyRef}>
        <pre className="terminal-select-text" ref={textRef} style={{ fontFamily, fontSize: `${fontSize}px` }}>{text}</pre>
      </div>
    </div>
  );
}
