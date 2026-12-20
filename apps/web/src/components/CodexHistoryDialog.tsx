import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { ApiError, routeMissing } from "@ovis/sdk/host";
import type { ConversationPart, ConversationResponse, ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { ChatRowMemoryContext, chatRowMemory, type ChatRowMemory } from "../lib/chatRowState.tsx";
import { FileNameLookupContext } from "../lib/fileNameLookup.ts";
import { OpenFileContext } from "../lib/filePaths.ts";
import { useT } from "../lib/i18n.ts";
import { useMachineApi } from "../lib/machineContext.tsx";
import { shallowEqual, useSettingsSelector } from "../lib/settingsSelectors.ts";
import { AgentMark } from "./AgentMark.tsx";
import { Turn } from "./ChatTurn.tsx";
import { ChatHistoryContext, ChatPaneContext, ToolPathRootContext } from "./ChatWork.tsx";
import { MarkdownImageContext, MarkdownImageOpenContext } from "./Markdown.tsx";
import { RenderBoundary } from "./RenderBoundary.tsx";
import { Button } from "./ui/Button.tsx";
import { cn } from "./ui/cn.ts";
import { UiDialog, UiDialogBody, UiDialogDescription, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";

const SESSION_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** Strip live-pane image and tool-output references so read-only history never hits the live pane's routes. */
function sanitizeHistoryTurn(turn: ConversationTurn): { turn: ConversationTurn; omittedImages: number } {
  let omittedImages = 0;
  const parts = turn.parts.flatMap((part): ConversationPart[] => {
    if (part.kind === "image") { omittedImages += 1; return []; }
    if (part.kind === "tool") {
      const { output_ref: _outputRef, images: _images, ...safe } = part;
      return [safe];
    }
    return [part];
  });
  return { turn: { ...turn, parts }, omittedImages };
}

export function CodexHistoryDialog({ paneId, onClose }: { paneId: string; onClose: () => void }) {
  const t = useT();
  const { showThinking, expandThinking, foldWork, foldUpdates } = useSettingsSelector(
    (s) => ({ showThinking: s.showThinking, expandThinking: s.expandThinking, foldWork: s.foldWork, foldUpdates: s.foldUpdates }),
    shallowEqual,
  );
  const { fetchCodexHistoryView } = useMachineApi();
  const [value, setValue] = useState("");
  const [page, setPage] = useState<ConversationResponse | null>(null);
  const [loadedOlder, setLoadedOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const restore = useRef<number | null>(null);
  const pending = useRef<AbortController | null>(null);
  const memories = useRef(new Map<string, ChatRowMemory>());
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
      if (!before) {
        memories.current.clear();
        setLoadedOlder(false);
      } else {
        setLoadedOlder(true);
      }
      setPage(before && page ? { ...conversation, turns: [...conversation.turns, ...page.turns] } : conversation);
    } catch (cause) {
      if (controller.signal.aborted) return;
      const status = cause instanceof ApiError ? cause.status : null;
      if (status === 403) {
        memories.current.clear();
        setLoadedOlder(false);
        setPage(null);
      }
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
  return <UiDialog onClose={onClose} initialFocus={input} className="w-[min(100%,48rem)] max-[640px]:w-full [@media(pointer:coarse)]:[&_:is(.btn,.icon-button,.input)]:min-h-[var(--touch-target)]">
    <UiDialogHeader>
      <UiDialogTitle>{t("Codex history")}</UiDialogTitle>
      <Button variant="icon" aria-label={t("Close")} onClick={onClose}><X aria-hidden="true" /></Button>
    </UiDialogHeader>
    <div className={cn("space-y-2 px-5 py-3", page && "border-b border-border-hairline")}>
      <UiDialogDescription>{t("Read only. Opening a conversation here leaves your terminal and message destination unchanged.")}</UiDialogDescription>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); void load(); }}>
        <label className="field mb-0 min-w-0 flex-auto">
          <span className="field-label">{t("Codex session ID")}</span>
          <input ref={input} className="input min-w-0 w-full font-mono" autoCapitalize="off" autoComplete="off" spellCheck={false}
            readOnly={loading} value={value} onChange={event => { setValue(event.target.value); memories.current.clear(); setLoadedOlder(false); setPage(null); setError(null); }} />
        </label>
        <Button type="submit" variant="primary" disabled={!id || loading}>{page ? t("Refresh") : t("View messages")}</Button>
      </form>
      {!page && <p className="field-hint">{t("In Codex, run /status and copy the ID from the Session tab.")}</p>}
      {loading && <p className="field-hint" role="status">{t("Loading…")}</p>}
      {error && <p className="text-sm text-danger-text" role="alert">{error}</p>}
    </div>
    {page && <UiDialogBody ref={scroller} className="codex-history-body overscroll-contain pt-0">
      <MarkdownImageContext.Provider value={null}>
        <MarkdownImageOpenContext.Provider value={null}>
          <FileNameLookupContext.Provider value={null}>
            <OpenFileContext.Provider value={null}>
              <ChatPaneContext.Provider value={null}>
                <ChatHistoryContext.Provider value={page.history_id ?? ""}>
                  <ToolPathRootContext.Provider value={null}>
                    <div className="chat-transcript min-h-0" data-conversation-source="codex-transcript">
                      {page.cursor && (
                        <button type="button" className="btn btn-ghost chat-older self-center min-h-[var(--control-h)] text-text-dim text-xs" disabled={loading} onClick={() => void load(page.cursor!)}>
                          {t(loading ? "Loading earlier messages…" : "Earlier messages")}
                        </button>
                      )}
                      {page.cursor === null && loadedOlder && (
                        <p className="chat-endcap self-center m-0 text-text-dim text-xs w-full flex items-center gap-[var(--space-2)] before:content-[''] before:flex-1 before:border-t-[length:var(--hairline)] before:border-t-border after:content-[''] after:flex-1 after:border-t-[length:var(--hairline)] after:border-t-border">{t("beginning of conversation")}</p>
                      )}
                      {page.turns.length === 0 && (
                        <div className="chat-empty"><AgentMark agent="codex" size={32} /><p>{t("No saved messages yet.")}</p></div>
                      )}
                      {page.turns.length > 0 && (
                        <ol className="flex flex-col gap-[var(--space-3)] m-0 list-none p-0">
                          {page.turns.map((rawTurn, index) => {
                            const rowKey = `history:${page.history_id ?? ""}:${page.turns.length - index}`;
                            const { turn, omittedImages } = sanitizeHistoryTurn(rawTurn);
                            const beforeUser = rawTurn.role === "assistant" && page.turns[index + 1]?.role === "user";
                            return (
                              <li key={rowKey} className={beforeUser ? "min-w-0 pb-[var(--space-5)]" : "min-w-0"}>
                                <ChatRowMemoryContext.Provider value={chatRowMemory(memories.current, rowKey)}>
                                  <RenderBoundary resetKey={rowKey} fallback={() => <p className="chat-inline-state chat-inline-error">{t("This message can't be shown here. The terminal has it.")}</p>}>
                                    {turn.parts.length > 0 && (
                                      <Turn
                                        paneId=""
                                        agent="codex"
                                        turn={turn}
                                        rowKey={rowKey}
                                        live={false}
                                        waiting={false}
                                        showThinking={showThinking}
                                        expandThinking={expandThinking}
                                        foldWork={foldWork}
                                        foldUpdates={foldUpdates}
                                        requestDetails
                                      />
                                    )}
                                    {omittedImages > 0 && (
                                      <p className={rawTurn.role === "user" ? "mt-[var(--space-1)] mb-0 text-right text-text-dim text-xs" : "mt-[var(--space-1)] mb-0 text-text-dim text-xs"}>
                                        {t("Image unavailable")}
                                      </p>
                                    )}
                                  </RenderBoundary>
                                </ChatRowMemoryContext.Provider>
                              </li>
                            );
                          })}
                        </ol>
                      )}
                    </div>
                  </ToolPathRootContext.Provider>
                </ChatHistoryContext.Provider>
              </ChatPaneContext.Provider>
            </OpenFileContext.Provider>
          </FileNameLookupContext.Provider>
        </MarkdownImageOpenContext.Provider>
      </MarkdownImageContext.Provider>
    </UiDialogBody>}
  </UiDialog>;
}
