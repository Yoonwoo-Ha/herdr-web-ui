import { useContext, useEffect, useId, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Search, X } from "lucide-react";
import type { PaneFindResponse } from "../../../../packages/protocol/protocol.ts";
import { ApiError } from "@ovis/sdk/host";
import type { ViewportIntentGate } from "../lib/viewportIntent.ts";
import { findResultAfterError } from "../lib/paneFind.ts";
import { useMachineApi } from "../lib/machineContext.tsx";
import { PaneShownContext } from "../lib/paneSubmitContext.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { useT } from "../lib/i18n.ts";
import { userErrorMessage, type UserError } from "../lib/userError.ts";
import type { TerminalSearchState } from "./TerminalViewportTools.tsx";
import { Button } from "./ui/Button.tsx";

export function FindBar({ paneId, viewportIntent, disabled, focusRequest, activePane = true, onClose, onResult }: { paneId: string; viewportIntent: ViewportIntentGate; disabled: boolean; focusRequest: number; activePane?: boolean; onClose: () => void; onResult?: (state: TerminalSearchState | null) => void }) {
  const t = useT();
  const hintId = useId();
  const { findPane } = useMachineApi();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<PaneFindResponse | null>(null);
  const shown = useContext(PaneShownContext);
  usePhoneSheetBack(() => { onClose(); }, shown);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UserError | null>(null);
  useEffect(() => { onResult?.(result ? { query, result } : null); }, [query, result, onResult]);
  useEffect(() => () => onResult?.(null), [onResult]);
  const active = useRef(true);
  const disabledRef = useRef(disabled); disabledRef.current = disabled;
  const pending = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => { if (activePane && focusRequest > 0) input.current?.focus(); }, [focusRequest]);

  const search = async (direction: "forward" | "backward") => {
    if (!query || disabled || pending.current) return;
    input.current?.focus();
    pending.current = true;
    setBusy(true);
    setError(null);
    let releaseViewport: (() => void) | null = null;
    try {
      releaseViewport = await viewportIntent.beginSearch();
      // A pending scrollbar request may outlive this pane, the search bar or the connection.
      // Never turn its late completion into a search on a pane the user has already left.
      if (!releaseViewport || !active.current || disabledRef.current) return;
      const answer = await findPane({
        pane_id: paneId, query, direction,
        ...(result?.match ? { previous: result.match, content_revision: result.content_revision } : {}),
      });
      if (active.current) setResult(answer);
    } catch (cause) {
      if (active.current) {
        setResult((current) => findResultAfterError(current, cause));
        setError(cause instanceof ApiError && cause.code === "stale_content" ? { message: t("Pane changed. Search again."), detail: null } : userErrorMessage(cause));
      }
    } finally {
      releaseViewport?.();
      pending.current = false;
      if (active.current) setBusy(false);
    }
  };

  const syncHint = t("Search moves the pane for every client.");
  const countText = busy ? t("Searching…") : result ? result.current === null ? t("No matches") : t("{current} of {total}", { current: result.current, total: result.total }) : "";

  return (
    <form
      className="find-bar"
      role="search"
      aria-label={t("Find in terminal")}
      title={syncHint}
      onSubmit={(event) => { event.preventDefault(); void search(result ? "forward" : "backward"); }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
          event.preventDefault(); event.stopPropagation(); onClose();
        }
      }}
    >
      <div className="find-bar-controls">
        <label className="find-bar-query" title={syncHint}>
          <Search size={14} aria-hidden="true" />
          <span className="visually-hidden">{t("Find in terminal")}</span>
          <input ref={input} className="input find-bar-input" type="search" value={query} maxLength={1024} placeholder={t("Find in terminal")} title={syncHint} aria-describedby={hintId} readOnly={busy} onChange={(event) => { setQuery(event.target.value); setResult(null); setError(null); }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === "Enter") { event.preventDefault(); void search(event.shiftKey || !result ? "backward" : "forward"); }
            }} />
        </label>
        <span className="find-bar-count" role="status">{countText}</span>
        <div className="find-bar-actions">
          <Button variant="icon" size="bar" className="find-bar-btn" aria-label={t("Previous match")} title={t("Previous match")} disabled={disabled || busy || !query} onClick={() => void search("backward")}><ArrowUp size={15} aria-hidden="true" /></Button>
          <Button variant="icon" size="bar" className="find-bar-btn" aria-label={t("Next match")} title={t("Next match")} disabled={disabled || busy || !query} onClick={() => void search("forward")}><ArrowDown size={15} aria-hidden="true" /></Button>
          <Button variant="icon" size="bar" className="find-bar-btn" aria-label={t("Close search")} title={t("Close search")} onClick={onClose}><X size={15} aria-hidden="true" /></Button>
        </div>
      </div>
      <span id={hintId} className="find-bar-hint visually-hidden">{syncHint}</span>
      {error && <p className="find-bar-error" role="alert">{error.message}{error.detail !== null && <><br /><code>{error.detail}</code></>}</p>}
    </form>
  );
}
