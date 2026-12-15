import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { LoaderCircle, User, X } from "lucide-react";

import "./CommandPalette.css";

import type { ConversationSearchMatch } from "../../../../packages/protocol/conversation-search.ts";
import { MAX_SEARCH_QUERY } from "../../../../packages/protocol/conversation-search.ts";
import { ApiError, routeMissing } from "@ovis/sdk/host";
import { formatChatTimestamp } from "../lib/chatTimestamp.ts";
import { currentLocale, useT } from "../lib/i18n.ts";
import { useLocalDay } from "../lib/localDay.ts";
import { useMachineApi } from "../lib/machineContext.tsx";
import { focusInOtherModal, nativeModalOver } from "../lib/useFocusTrap.ts";
import { CodexHistoryButton } from "./ChatFallback.tsx";
import { AgentMark } from "./AgentMark.tsx";
import { Button } from "./ui/Button.tsx";
import { menuItemClasses } from "./ui/menuClasses.ts";
import { cn } from "./ui/cn.ts";
import { UiDialog } from "./ui/Dialog.tsx";

const MIN_QUERY = 2;
const TYPING_MS = 250;
const MAX_RESULTS = 200;

export type RevealResult = "shown" | "missing" | "failed";

interface Search {
  query: string;
  matches: ConversationSearchMatch[];
  state: "searching" | "done" | "capped" | "failed" | "unsupported" | "changed";
}

interface ConversationSearchProps {
  paneId: string;
  agent: string | null;
  historyId: string | undefined;
  title?: string | null;
  onClose: () => void;
  onViewCodex?: (() => void) | undefined;
  onPick: (match: ConversationSearchMatch) => Promise<RevealResult>;
}

/**
 * The Codex app's Find in chat searches the same parts on its server; this lists the matches instead
 * of stepping through them, and marks nothing in the chat.
 */
export function ConversationSearch({ paneId, agent, historyId, title = null, onClose, onPick, onViewCodex }: ConversationSearchProps) {
  const t = useT();
  const today = useLocalDay();
  const { searchPaneConversation } = useMachineApi();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<Search | null>(null);
  const [active, setActive] = useState(0);
  const [retry, setRetry] = useState(0);
  const [picking, setPicking] = useState<{ index: number; result: RevealResult | null } | null>(null);
  const pickSerial = useRef(0);
  const surface = useRef<HTMLDivElement>(null);

  // Terminal attachment can move focus after search opens. Intercept Escape in capture phase
  // before terminalInput handles it and stops propagation in bubble phase.
  useLayoutEffect(() => {
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      if (nativeModalOver(surface.current) || focusInOtherModal(surface.current)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", dismiss, true);
    return () => window.removeEventListener("keydown", dismiss, true);
  }, [onClose]);

  useEffect(() => {
    const words = query.trim();
    setActive(0);
    setPicking(null);
    pickSerial.current += 1;
    if (words.length < MIN_QUERY) { setSearch(null); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(() => void (async () => {
      const matches: ConversationSearchMatch[] = [];
      let before: string | undefined;
      let history = historyId;
      setSearch({ query: words, matches, state: "searching" });
      try {
        for (;;) {
          const answer = await searchPaneConversation(paneId, words, { before, historyId: history, signal: controller.signal });
          if (controller.signal.aborted) return;
          matches.push(...answer.matches);
          history = answer.history_id ?? history;
          const state = matches.length > MAX_RESULTS || (matches.length === MAX_RESULTS && answer.cursor !== null) ? "capped" : answer.cursor === null ? "done" : "searching";
          setSearch({ query: words, matches: matches.slice(0, MAX_RESULTS), state });
          if (state !== "searching" || answer.cursor === null) return;
          before = answer.cursor;
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        const state = routeMissing(cause) ? "unsupported" : cause instanceof ApiError && cause.status === 409 ? "changed" : "failed";
        setSearch({ query: words, matches: matches.slice(0, MAX_RESULTS), state });
      }
    })(), TYPING_MS);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, paneId, historyId, retry, searchPaneConversation]);

  const matches = search?.matches ?? [];
  const pick = (index: number): void => {
    const match = matches[index];
    if (match === undefined || (picking !== null && picking.result === null)) return;
    setActive(index);
    setPicking({ index, result: null });
    const serial = ++pickSerial.current;
    void onPick(match).then((result) => {
      if (pickSerial.current !== serial) return;
      if (result === "shown") onClose();
      else setPicking({ index, result });
    });
  };
  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    // the IME's own Enter and arrows pick a candidate
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "ArrowDown" && matches.length > 0) {
      event.preventDefault();
      setActive((index) => (index + 1) % matches.length);
    } else if (event.key === "ArrowUp" && matches.length > 0) {
      event.preventDefault();
      setActive((index) => (index - 1 + matches.length) % matches.length);
    } else if (event.key === "Enter" && matches.length > 0) {
      event.preventDefault();
      pick(Math.min(active, matches.length - 1));
    }
  };
  useLayoutEffect(() => {
    document.getElementById(`conversation-search-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const status = search === null ? (query.trim().length > 0 ? t("Type at least {n} characters.", { n: MIN_QUERY }) : t("Finds a word in what you wrote and in the answers, earlier messages included."))
    : search.state === "unsupported" ? t("This PC's bridge cannot search conversations yet. Update it to search here.")
    : search.state === "changed" ? t("The conversation was replaced while it was searched.")
    : search.state === "failed" ? t("Couldn't search the conversation.")
    : search.state === "searching" ? t("Searching earlier messages…")
    : search.state === "capped" ? t("Showing the newest {n} matches.", { n: MAX_RESULTS })
    : matches.length === 0 ? t("No message or answer holds this.")
    : t("Searched the whole conversation.");
  const paneName = title !== null && title.trim() !== "" && title.trim() !== paneId ? title.trim() : null;
  const pickLine = picking === null ? null
    : picking.result === null ? t("Loading earlier messages…")
    : picking.result === "missing" ? t("This message is no longer in the conversation.")
    : t("Couldn't load the earlier messages.");
  const listShows = pickLine === null && matches.length === 0;
  const footerLine = listShows ? "" : pickLine ?? status;
  const canRetry = search !== null && (search.state === "failed" || search.state === "changed");

  const footerEmpty = footerLine === "" && !canRetry;

  return (
    <UiDialog
      open
      onClose={onClose}
      zIndex="var(--z-palette)"
      surfaceRef={surface}
      initialFocus={inputRef}
      render={<section />}
      aria-label={t("Search conversation")}
      scrimClassName="palette-scrim [@media(min-width:641px)]:[&.palette-scrim]:items-start [@media(min-width:641px)]:pt-[var(--palette-top)] [@media(max-width:640px)]:[&.palette-scrim]:items-end [@media(max-width:640px)]:pt-0"
      className="menu command-palette conversation-search [&.command-palette]:bg-surface-overlay [@media(min-width:641px)]:[&.command-palette]:rounded-lg [@media(max-width:640px)]:[&.command-palette]:rounded-t-xl [@media(max-width:640px)]:[&.command-palette]:rounded-b-none px-0 pt-0 [@media(min-width:641px)]:w-[min(100%,var(--palette-w))] [@media(min-width:641px)]:max-h-[calc(100%-var(--palette-top)-var(--space-4))] [@media(min-width:641px)]:pb-0 [@media(max-width:640px)]:w-full [@media(max-width:640px)]:h-[calc(100%-max(var(--space-8),calc(env(safe-area-inset-top,0px)+var(--space-2))))] [@media(max-width:640px)]:max-h-[calc(100%-max(var(--space-8),calc(env(safe-area-inset-top,0px)+var(--space-2))))] [@media(max-width:640px)]:pb-[env(safe-area-inset-bottom,0px)] [@media(max-width:640px)]:[[data-keyboard]_&]:pb-0"
    >
      <div className="palette-search flex flex-none items-center gap-2 p-3 bg-panel border-b border-border [@media(max-width:640px)]:sticky [@media(max-width:640px)]:top-0 [@media(max-width:640px)]:z-[var(--z-popover)] [@media(max-width:640px)]:pt-4">
        <input ref={inputRef} className="input flex-auto min-w-0 [@media(pointer:coarse)]:h-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]" type="search" value={query} maxLength={MAX_SEARCH_QUERY} placeholder={paneName === null ? t("Search messages and answers…") : t("Search in {pane}…", { pane: paneName })} aria-label={t("Search conversation")}
          aria-controls="conversation-search-results" aria-activedescendant={matches.length > 0 ? `conversation-search-${Math.min(active, matches.length - 1)}` : undefined}
          onKeyDown={onInputKeyDown} onChange={(event) => setQuery(event.target.value)} />
        <Button variant="icon" className="[&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]" aria-label={t("Close search")} title={t("Close search")} onClick={onClose}><X /></Button>
      </div>
      <div className="palette-results flex-auto min-h-0 overflow-y-auto overscroll-contain p-1 [&_.menu-item]:w-full [@media(pointer:coarse)]:[&_.menu-item]:min-h-[var(--touch-target)]" id="conversation-search-results" role="listbox" aria-label={t("Matching messages")}>
        {matches.map((match, index) => {
          const stamp = formatChatTimestamp(match.ts, today, currentLocale(), t);
          const opening = picking?.index === index && picking.result === null;
          return (
            <button key={`${match.turn}|${index}`} id={`conversation-search-${index}`} type="button" role="option" className={menuItemClasses("conversation-search-row px-2 py-2", { align: "start", padding: "custom" })} aria-selected={active === index} aria-busy={opening || undefined}
              onMouseMove={() => setActive(index)} onClick={() => pick(index)}>
              <span className="conversation-search-who inline-flex flex-none pt-1">{match.role === "user" ? <User aria-label={t("You")} /> : <AgentMark agent={agent ?? "agent"} size={16} />}</span>
              <span className="menu-item-main flex flex-col flex-auto min-w-0 overflow-hidden text-ellipsis whitespace-normal">
                <span className="conversation-search-snippet line-clamp-2 text-text leading-[var(--lh-base)] [overflow-wrap:anywhere] [&_mark]:bg-transparent [&_mark]:text-text-strong [&_mark]:font-semibold">{match.before}<mark>{match.match}</mark>{match.after}</span>
                {stamp !== null && <span className="palette-row-subtitle flex items-center min-w-0 truncate mt-1 text-text-dim text-meta" title={stamp.full}>{stamp.label}</span>}
              </span>
              {opening && <LoaderCircle className="conversation-search-busy mt-1 animate-[palette-spin_var(--dur-spin)_steps(8)_infinite] motion-reduce:animate-none" aria-hidden="true" />}
            </button>
          );
        })}
        {matches.length === 0 && <p className="palette-empty my-6 mx-3 text-text-dim text-sm text-center">{status}</p>}
      </div>
      {onViewCodex && query.trim() === "" && <div className="px-3 pb-3 text-center"><CodexHistoryButton onClick={onViewCodex} /></div>}
      {/* with no match the list says it; the line under it tells a pick and the search's progress.
          With nothing to tell and no retry the band takes no room (the input stays at the top), but
          stays mounted: the dialog's one live region is there before the first status, so each one
          is announced, the list's own included */}
      <footer className={cn(
        "palette-footer conversation-search-footer flex flex-none items-center justify-between gap-3 bg-panel text-text-dim text-meta",
        footerEmpty ? "is-empty min-h-0 p-0 border-t-0" : "min-h-[var(--control-h)] px-3 py-2 border-t border-border",
      )}>
        <p className={cn("conversation-search-status min-w-0 m-0", listShows && "visually-hidden")} role="status">{pickLine ?? status}</p>
        {canRetry && <Button className="[@media(pointer:coarse)]:h-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]" onClick={() => setRetry((count) => count + 1)}>{t("Try again")}</Button>}
      </footer>
    </UiDialog>
  );
}
