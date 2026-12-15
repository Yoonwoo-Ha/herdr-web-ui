import { useContext, useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronRight, MessagesSquare } from "lucide-react";

import "./BackgroundTasks.css";

import { Markdown } from "./Markdown.tsx";
import { MENU_HEADING_CLS } from "./ui/menuClasses.ts";
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from "./ui/Popover.tsx";
import { formatChatTimestamp } from "../lib/chatTimestamp.ts";
import { useLocale, useT } from "../lib/i18n.ts";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { PaneShownContext } from "../lib/paneSubmitContext.ts";
import { useSettings } from "../lib/settings.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import type { OmpBtwExchange, OmpBtwTopic } from "../../../../packages/protocol/protocol.ts";

const OPEN_POLL_MS = 3000;
const CLOSED_POLL_MS = 10_000;
const READ_DEADLINE_MS = 10_000;

/**
 * OMP keeps these out of its transcript and its model's context, so Chat does not draw them as
 * turns: they are listed here, newest first, read-only, as OMP's own `/btw` history lists them.
 * A `/btw` answer is saved without touching the transcript, so the list is read on a timer, not
 * on the conversation's updates.
 */
export function OmpBtw(props: { paneId: string }) {
  const { settings } = useSettings();
  return settings.composerBtw ? <OmpBtwChip {...props} /> : null;
}

function OmpBtwChip({ paneId }: { paneId: string }) {
  const t = useT();
  const locale = useLocale();
  const { fetchPaneBtw } = useMachineApi();
  const machineId = useMachineId();
  const paneShown = useContext(PaneShownContext);
  const [topics, setTopics] = useState<OmpBtwTopic[]>([]);
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [more, setMore] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const visible = open && paneShown;
  usePhoneSheetBack(() => setOpen(false), visible);
  useEffect(() => { if (!paneShown) setOpen(false); }, [paneShown]);
  useEffect(() => { setTopics([]); setMore(false); setOpen(false); setShown(null); setFailed(false); }, [paneId, machineId]);
  useEffect(() => { if (!open) setShown(null); }, [open]);
  useEffect(() => { if (open && topics.length === 0 && !more) setOpen(false); }, [open, topics.length, more]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading: AbortController | undefined;
    // a read that stalls is given up at its deadline and asked again, so the list never stops refreshing;
    // a hidden page asks nothing and looks again on the next tick, or at once when it shows again
    let busy = false;
    const load = (): void => {
      const later = (): void => { busy = false; if (alive) timer = setTimeout(load, open ? OPEN_POLL_MS : CLOSED_POLL_MS); };
      if (document.visibilityState === "hidden") { later(); return; }
      busy = true;
      const controller = reading = new AbortController();
      const deadline = setTimeout(() => controller.abort(), READ_DEADLINE_MS);
      fetchPaneBtw(paneId, controller.signal).then(
        (found) => { clearTimeout(deadline); if (alive) { setTopics(found.topics); setMore(found.more); setFailed(false); } later(); },
        () => { clearTimeout(deadline); if (alive) setFailed(true); later(); },
      );
    };
    // a read on its way goes on, and its answer sets the next tick
    const shown = (): void => { if (document.visibilityState === "hidden" || busy) return; clearTimeout(timer); load(); };
    load();
    document.addEventListener("visibilitychange", shown);
    return () => { alive = false; clearTimeout(timer); reading?.abort(); document.removeEventListener("visibilitychange", shown); };
  }, [fetchPaneBtw, paneId, open]);

  if (topics.length === 0 && !more) return null;
  const name = t(topics.length === 1 ? "{n} side conversation" : "{n} side conversations", { n: topics.length });
  const now = Date.now();
  const state = (exchange: OmpBtwExchange): string | null => {
    switch (exchange.status) {
      case "complete": return null;
      case "running": return t("answering");
      case "cancelled": return t("cancelled");
      case "interrupted": return t("interrupted");
      case "error": return exchange.error ? `${t("failed")}: ${exchange.error}` : t("failed");
    }
  };
  const turn = (exchange: OmpBtwExchange, index: number) => {
    const said = state(exchange);
    return <div key={index} className="btw-exchange flex flex-col gap-[var(--space-1)] min-w-0">
      <p className="btw-question m-0 text-text-strong text-sm font-semibold whitespace-pre-wrap [overflow-wrap:anywhere]">{exchange.question}</p>
      {exchange.answer.trim().length > 0 && <Markdown className="btw-answer text-text text-sm [overflow-wrap:anywhere]">{exchange.answer}</Markdown>}
      {said && <p className="btw-state m-0 text-text-dim text-xs">{said}</p>}
    </div>;
  };
  return <span className="bg-tasks">
    <UiPopover
      open={visible}
      manageBack={false}
      onOpenChange={(nextOpen, details) => {
        if (!nextOpen) {
          if (details.reason === "outside-press" && details.event?.target instanceof Element && details.event.target.closest('[aria-modal="true"]')) {
            details.cancel();
            return;
          }
          if (details.reason === "escape-key") {
            if (document.querySelector('[aria-modal="true"]') !== null) {
              details.cancel();
              return;
            }
            details.event.stopPropagation();
          }
        }
        setOpen(nextOpen);
      }}
    >
      <UiPopoverTrigger
        ref={toggle}
        type="button"
        className="bg-tasks-toggle is-idle"
        aria-label={name}
        title={name}
        aria-controls={visible ? id : undefined}
      >
        <MessagesSquare aria-hidden="true" /><span className="bg-tasks-label">{name}</span><span className="bg-tasks-count" aria-hidden="true">{topics.length}</span>
      </UiPopoverTrigger>
      {visible && (
        <UiPopoverContent
          id={id}
          side="top"
          align="end"
          sideOffset={8}
          role="dialog"
          aria-label={t("Side conversations")}
          initialFocus={false}
          className="menu bg-tasks-menu btw-menu flex flex-col static inset-auto w-[min(var(--chat-w),calc(100vw-var(--space-4)))] max-h-[max(var(--row-h),min(calc(var(--row-h)*14),var(--available-height,100dvh)))] overflow-y-auto whitespace-normal p-[var(--space-1)]"
        >
          <div className={MENU_HEADING_CLS}>{t("Side conversations")}</div>
          {failed && <p className="bg-tasks-note" role="status">{t("Couldn't refresh: this is the list as it last read")}</p>}
          {more && <p className="bg-tasks-note">{t("Some side conversations are left out. The terminal shows them all.")}</p>}
          <ul className="bg-task-list">{topics.map((topic) => {
            const when = formatChatTimestamp(topic.at, now, locale, t);
            const expanded = shown === topic.id;
            const said = state(topic.follow_ups.at(-1) ?? topic);
            const meta = [
              when?.label ?? null,
              topic.follow_ups.length > 0 ? t(topic.follow_ups.length === 1 ? "{n} follow-up" : "{n} follow-ups", { n: topic.follow_ups.length }) : null,
              said,
            ].filter((part) => part !== null).join(" · ");
            return <li key={topic.id} className="bg-task is-openable flex-col items-stretch gap-0">
              <button type="button" className="bg-task-open" aria-expanded={expanded} onClick={() => setShown(expanded ? null : topic.id)}>
                {expanded ? <ChevronDown className="bg-task-icon" aria-hidden="true" /> : <ChevronRight className="bg-task-icon" aria-hidden="true" />}
                <span className="bg-task-main">
                  <span className="bg-task-title">{topic.title ?? topic.question}</span>
                  {meta && <span className="bg-task-meta" title={when?.full}>{meta}</span>}
                </span>
              </button>
              {expanded && <div className="btw-thread flex flex-col gap-[var(--space-2)] mr-[var(--space-2)] mb-[var(--space-2)] ml-[calc(var(--space-2)+14px+var(--space-2))] pl-[var(--space-2)] [border-left:var(--hairline)_solid_var(--border)]">{[topic, ...topic.follow_ups].map(turn)}</div>}
            </li>;
          })}</ul>
        </UiPopoverContent>
      )}
    </UiPopover>
  </span>;
}
