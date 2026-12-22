import { CloudOff } from "lucide-react";

import { useT } from "../lib/i18n.ts";
import type { UserFailure } from "../lib/userError.ts";
import { FailureDetails, failureLine } from "./ChatFallback.tsx";
import { Skeleton } from "./Skeleton.tsx";
import { Button } from "./ui/Button.tsx";
import { cn } from "./ui/cn.ts";

const LINE = "h-[var(--space-3)] rounded-sm";
const ANSWERS: readonly (readonly string[])[] = [["w-[30%]", "w-[92%]", "w-[84%]", "w-[58%]"], ["w-[24%]", "w-[88%]", "w-[46%]"]];

/**
 * A conversation's shape while its first read is on its way: a message at the right, the answer's lines at the left.
 * It comes in after a moment, so a read that answers at once shows no flash of it; the words for a screen reader are
 * the footer's status line.
 */
export function ChatLoading() {
  return <div className="chat-loading flex flex-col gap-[var(--space-6)] pt-[var(--space-2)] opacity-100 transition-opacity delay-[calc(var(--dur-base)*2)] duration-[var(--dur-base)] ease-out starting:opacity-0 motion-reduce:duration-0" aria-hidden="true">
    {ANSWERS.map((lines, index) => <div key={index} className="flex flex-col gap-[var(--space-3)]">
      <Skeleton className={cn("self-end h-[calc(var(--control-h)+var(--space-2))] rounded-tl-xl rounded-tr-xl rounded-br-sm rounded-bl-xl mb-[var(--space-3)]", index === 0 ? "w-[56%]" : "w-[38%]")} />
      {lines.map((width) => <Skeleton key={width} className={cn(LINE, width)} />)}
    </div>)}
  </div>;
}

/** The first read failed and nothing of the conversation is on screen: what happened, and the two ways on. The advice for
 * every failure but a lost sign-in is to try again, so the button is there for each of them. */
export function ChatFirstReadFailure({ failure, onRetry, onOpenTerminal }: { failure: UserFailure; onRetry: () => void; onOpenTerminal?: (() => void) | undefined }) {
  const t = useT();
  return <div className="chat-first-failure chat-failure flex flex-1 flex-col items-center justify-center gap-[var(--space-2)] min-h-[calc(var(--row-h)*8)] px-[var(--space-4)] text-center text-text-dim text-sm" role="alert">
    <CloudOff className="w-[var(--space-6)] h-[var(--space-6)] mb-[var(--space-1)]" aria-hidden="true" />
    <p className="chat-failure-line m-0 text-text-strong font-medium wrap-anywhere">{failureLine(t("Couldn't load the conversation"), failure, t)}</p>
    {failure.advice !== null && <p className="m-0 max-w-[40ch] text-balance wrap-anywhere">{failure.advice}</p>}
    <div className="flex flex-wrap justify-center gap-[var(--space-2)] mt-[var(--space-2)]">
      {failure.kind !== "signed-out" && <Button className="chat-failure-retry" onClick={onRetry}>{t("Try again")}</Button>}
      {onOpenTerminal && <Button variant="ghost" onClick={onOpenTerminal}>{t("Open Terminal")}</Button>}
    </div>
    {failure.detail !== null && <FailureDetails advice={null} detail={failure.detail} />}
  </div>;
}
