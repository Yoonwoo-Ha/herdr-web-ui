import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { ApiError, routeMissing } from "@ovis/sdk/host";
import type { ConversationResponse, ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { useT } from "../lib/i18n.ts";
import { useMachineApi } from "../lib/machineContext.tsx";
import { Button } from "./ui/Button.tsx";
import { UiDialog, UiDialogBody, UiDialogDescription, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";

const SESSION_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function HistoryTurn({ turn }: { turn: ConversationTurn }) {
  const t = useT();
  return <li className="min-w-0 space-y-2 border-t border-border py-3 text-sm [overflow-wrap:anywhere]">
    <strong className="text-xs text-text-dim">{turn.role === "user" ? t("You") : "Codex"}</strong>
    {turn.parts.map((part, index) => {
      if (part.kind === "image") return <p key={index} className="text-text-dim">{t("Image unavailable")}</p>;
      if (part.kind === "tool") return <details key={index}>
        <summary className="cursor-pointer font-mono text-xs">{part.summary || part.name}</summary>
        <pre className="whitespace-pre-wrap text-xs">{[part.input, part.output].filter(Boolean).join("\n")}</pre>
      </details>;
      if (part.kind === "thinking") return <details key={index}>
        <summary className="cursor-pointer text-xs">{t("thinking")}</summary>
        <p className="whitespace-pre-wrap">{part.text}</p>
      </details>;
      if (part.kind === "skill") return <p key={index}>{part.skill.name}</p>;
      if ("text" in part) return <p key={index} className="whitespace-pre-wrap">{part.text}</p>;
      return null;
    })}
  </li>;
}

export function CodexHistoryDialog({ paneId, onClose }: { paneId: string; onClose: () => void }) {
  const t = useT();
  const { fetchCodexHistoryView } = useMachineApi();
  const [value, setValue] = useState("");
  const [page, setPage] = useState<ConversationResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const restore = useRef<number | null>(null);
  const pending = useRef<AbortController | null>(null);
  const id = value.trim().toLowerCase();
  useEffect(() => () => pending.current?.abort(), []);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && page) element.scrollTop = element.scrollHeight - (restore.current ?? 0);
  }, [page]);
  const load = async (before?: string) => {
    if (pending.current) return;
    if (!SESSION_ID.test(id)) {
      setError(t("Paste the full session ID from Codex."));
      input.current?.focus();
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setError(null);
    setLoading(true);
    try {
      const { conversation } = await fetchCodexHistoryView(paneId, id, before, controller.signal);
      if (controller.signal.aborted) return;
      if (before && (!page?.history_id || page.history_id !== conversation.history_id || before === conversation.cursor)) {
        setError(t("This history changed. Refresh to read it again."));
        return;
      }
      const element = scroller.current;
      restore.current = before && element ? element.scrollHeight - element.scrollTop : null;
      setPage(before && page ? { ...conversation, turns: [...conversation.turns, ...page.turns] } : conversation);
    } catch (cause) {
      if (controller.signal.aborted) return;
      const status = cause instanceof ApiError ? cause.status : null;
      if (status === 403) setPage(null);
      setError(routeMissing(cause) || status === 400 ? t("Update the Ovis host to view Codex history by ID.")
        : status === 409 ? t("This history changed. Refresh to read it again.")
        : status === 403 ? t("This device cannot read saved sessions.")
        : t("Couldn't read this ID. Use a loaded conversation in local Codex on Linux or macOS. Remote app servers aren't supported."));
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null;
        setLoading(false);
      }
    }
  };
  return <UiDialog onClose={onClose} initialFocus={input} className="w-[min(100%,44rem)] max-[640px]:w-full [@media(pointer:coarse)]:[&_:is(.btn,.icon-button,.input)]:min-h-[var(--touch-target)]">
    <UiDialogHeader>
      <UiDialogTitle>{t("Codex history")}</UiDialogTitle>
      <Button variant="icon" aria-label={t("Close")} onClick={onClose}><X aria-hidden="true" /></Button>
    </UiDialogHeader>
    <div className="space-y-2 px-5 py-3">
      <UiDialogDescription>{t("Read only. Opening a conversation here leaves your terminal and message destination unchanged.")}</UiDialogDescription>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); void load(); }}>
        <label className="field min-w-0 flex-auto">
          <span className="field-label">{t("Codex session ID")}</span>
          <input ref={input} className="input min-w-0 w-full font-mono" autoCapitalize="off" autoComplete="off" spellCheck={false}
            readOnly={loading} value={value} onChange={event => { setValue(event.target.value); setPage(null); setError(null); }} />
        </label>
        <Button type="submit" variant="primary" disabled={!id || loading}>{page ? t("Refresh") : t("View messages")}</Button>
      </form>
      {!page && <p className="field-hint">{t("In Codex, run /status and copy the ID from the Session tab.")}</p>}
      {loading && <p className="field-hint" role="status">{t("Loading…")}</p>}
      {error && <p className="text-sm text-danger-text" role="alert">{error}</p>}
    </div>
    {page && <UiDialogBody ref={scroller} className="overscroll-contain pt-0">
      {page.cursor && <Button variant="ghost" disabled={loading} onClick={() => void load(page.cursor!)}>{t("Earlier messages")}</Button>}
      {page.turns.length === 0 && <p className="field-hint">{t("No saved messages yet.")}</p>}
      <ol className="m-0 list-none p-0">
        {page.turns.map((turn, index) => <HistoryTurn key={page.turns.length - index} turn={turn} />)}
      </ol>
    </UiDialogBody>}
  </UiDialog>;
}
