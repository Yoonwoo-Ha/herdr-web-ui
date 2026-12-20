import { useContext, useEffect, useRef, useState } from "react";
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
      className="find-bar flex-none py-[var(--space-1-5)] px-[var(--space-3)] bg-panel border-b [border-bottom-width:var(--hairline)] border-border-hairline"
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
      <div className="find-bar-controls flex items-center flex-wrap gap-[var(--space-1)]">
        <label
          className="find-bar-query flex items-center gap-[var(--space-2)] flex-auto min-w-0 h-[var(--control-h)] [@media(pointer:coarse)]:h-[var(--touch-target)] px-[var(--space-2-5)] border [border-width:var(--hairline)] border-border-input rounded-md bg-input shadow-inset text-text-dim cursor-text focus-within:border-accent focus-within:[outline:var(--ring)] focus-within:outline-offset-[var(--ring-inset-offset)] [&>svg]:flex-none [@media(max-width:480px)]:basis-full"
          title={syncHint}
        >
          <Search size={16} aria-hidden="true" />
          <span className="visually-hidden">{t("Find in terminal")}</span>
          <input ref={input} className="input flex-1 min-w-0 h-full p-0 border-0 rounded-none bg-transparent shadow-none text-text text-sm [@media(pointer:coarse)]:text-[length:var(--fs-input)] focus-visible:outline-none placeholder:text-text-dim" type="search" value={query} maxLength={1024} placeholder={t("Find in terminal")} readOnly={busy} onChange={(event) => { setQuery(event.target.value); setResult(null); setError(null); }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === "Enter") { event.preventDefault(); void search(event.shiftKey || !result ? "backward" : "forward"); }
            }} />
        </label>
        <span className="find-bar-count flex-none px-[var(--space-1)] text-text-dim text-meta tabular-nums whitespace-nowrap empty:hidden [@media(max-width:480px)]:mr-auto" role="status">{countText}</span>
        <Button variant="icon" size="bar" className="[@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]" aria-label={t("Previous match")} title={t("Previous match")} disabled={disabled || busy || !query} onClick={() => void search("backward")}><ArrowUp size={16} aria-hidden="true" /></Button>
        <Button variant="icon" size="bar" className="[@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]" aria-label={t("Next match")} title={t("Next match")} disabled={disabled || busy || !query} onClick={() => void search("forward")}><ArrowDown size={16} aria-hidden="true" /></Button>
        <Button variant="icon" size="bar" className="[@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]" aria-label={t("Close search")} title={t("Close search")} onClick={onClose}><X size={16} aria-hidden="true" /></Button>
      </div>
      {error && <p className="find-bar-error mt-[var(--space-1)] mb-0 text-status-blocked text-meta" role="alert">{error.message}{error.detail !== null && <><br /><code>{error.detail}</code></>}</p>}
    </form>
  );
}
