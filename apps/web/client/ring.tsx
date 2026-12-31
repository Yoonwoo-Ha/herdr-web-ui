import { Popover } from "@base-ui/react/popover";
import { ClipboardList } from "lucide-react";
import { useEffect, useState } from "react";
import { type Context, leftOf } from "../../../packages/wire/context.ts";
import type { Runs } from "../../../packages/wire/v1.ts";
import { handy, useBack } from "./back.ts";
import { useWhose } from "./used.ts";
import { language } from "./words.ts";

const WORDS = {
  en: { plans: "Plan mode", left: (left: number, used: string, window: string) => `Context ${left}% left · ${used} of ${window} tokens` },
  ja: { plans: "プランモード", left: (left: number, used: string, window: string) => `コンテキスト残り ${left}% · ${window} トークン中 ${used}` },
  zh: { plans: "计划模式", left: (left: number, used: string, window: string) => `上下文剩余 ${left}% · 已用 ${used} / ${window} Token` },
  ko: { plans: "계획 모드", left: (left: number, used: string, window: string) => `컨텍스트 ${left}% 남음 · ${window} 토큰 중 ${used}` },
}[language];

export const short = (tokens: number): string => tokens < 1_000 ? String(Math.round(tokens)) : tokens < 999_500 ? `${Math.round(tokens / 1_000)}k` : `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
const RADIUS = 6, ROUND = 2 * Math.PI * RADIUS;

/** How much is left, in words: the list has them too, for its number. */
export const says = (context: Context): string => WORDS.left(leftOf(context), short(context.used), short(context.window));

/** What stands behind the model: that it only plans, and how full its memory of the conversation is. */
export const Standing = ({ plans, context }: Pick<Runs, "plans" | "context">) => <>
  {plans && <span className="flex-none text-xs text-dim @max-[16rem]:sr-only" role="img" aria-label={WORDS.plans} title={WORDS.plans}><ClipboardList size={14} className="@min-[28rem]:hidden" aria-hidden /><span className="hidden @min-[28rem]:inline" aria-hidden>{WORDS.plans}</span></span>}
  {context && <Ring {...context} />}
</>;

/** Drawn without its number, which a press tells. */
function Ring(context: Context) {
  const left = leftOf(context), told = says(context);
  const [open, setOpen] = useState(false), whose = useWhose();
  // the box keeps the keyboard: what is typed there is not covered, and Escape closes this and stops no agent
  useEffect(() => {
    if (!open) return;
    const heard = new AbortController(), { signal } = heard, close = (): void => setOpen(false);
    document.addEventListener("input", close, { signal });
    document.addEventListener("keydown", (event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } }, { signal, capture: true });
    return () => heard.abort();
  }, [open]);
  useBack(() => setOpen(false), open && handy());
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger className={`relative flex-none rounded-full after:absolute after:-inset-2 touch:after:-inset-x-2.5 touch:after:-inset-y-3.75 ${left <= 20 ? "text-blocked" : left <= 35 ? "text-notice" : "text-dim hover:text-strong"}`} aria-label={told} title={told}
      // the keyboard of the box stays where it is
      onMouseDown={(event) => event.preventDefault()}>
      <svg viewBox="0 0 16 16" className="size-3.5" fill="none" strokeWidth={2.5} aria-hidden>
        <circle cx={8} cy={8} r={RADIUS} className="stroke-line-strong" />
        <circle cx={8} cy={8} r={RADIUS} stroke="currentColor" strokeLinecap="round" strokeDasharray={`${ROUND * (100 - left) / 100} ${ROUND}`} transform="rotate(-90 8 8)" />
      </svg>
    </Popover.Trigger>
    <Popover.Portal {...whose}><Popover.Positioner side="top" align="end" sideOffset={10}>
      <Popover.Popup initialFocus={false} className="max-w-[calc(100vw-1rem)] rounded-md border border-hair-strong bg-pop px-2.5 py-1.5 text-xs text-text tabular-nums shadow-menu outline-none">{told}</Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}
