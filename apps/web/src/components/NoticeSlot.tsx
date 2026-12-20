import { ChevronDown, ChevronUp } from "lucide-react";
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import { useT } from "../lib/i18n.ts";
import { Button } from "./ui/Button.tsx";
import { cn } from "./ui/cn.ts";
import "./NoticeSlot.css";

interface NoticeSlotProps {
  readonly children: ReactNode;
}

const ACTIVE_ALERT_SELECTOR = [
  '[role="alert"]',
  "[data-notice-urgent]",
  '[data-testid="security-notice"].is-security',
  "[data-restore-held]",
  ".pane-notice",
  ".is-exposed",
  ".is-failure",
].join(", ");

const MUTATION_ATTRIBUTES = [
  "role",
  "data-security-notice",
  "data-notice-urgent",
  "class",
  "hidden",
];

const DANGER_TONE_SELECTOR = ".is-danger, .is-exposed, .is-failure";
const WARNING_TONE_SELECTOR = ".is-warning, .is-tone-warning, .is-security";

type NoticeTone = "neutral" | "warning" | "danger";

function toneOfNode(node: HTMLElement | undefined): NoticeTone {
  if (!node) return "neutral";
  if (node.matches(DANGER_TONE_SELECTOR) || node.querySelector(DANGER_TONE_SELECTOR) !== null) return "danger";
  if (node.matches(WARNING_TONE_SELECTOR) || node.querySelector(WARNING_TONE_SELECTOR) !== null) return "warning";
  return "neutral";
}

function isActiveAlert(node: HTMLElement): boolean {
  return node.matches(ACTIVE_ALERT_SELECTOR) || node.querySelector(ACTIVE_ALERT_SELECTOR) !== null;
}

/** Collects text separated by spaces across sibling elements so adjacent spans/buttons keep word boundaries. */
function collectSpacedText(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? "";
  let out = "";
  for (let child = node.firstChild; child !== null; child = child.nextSibling) {
    const part = collectSpacedText(child);
    if (part) out = out ? `${out} ${part}` : part;
  }
  return out;
}

/**
 * Per-notice content signature (never DOM-node identity).
 * Normalizes ticking countdown numbers so timer updates do not hijack manual paging,
 * while any new error message or security downgrade produces a distinct signature.
 */
function noticeSignature(node: HTMLElement): string {
  const attrs = [
    node.tagName,
    node.getAttribute("role") ?? "",
    node.getAttribute("data-testid") ?? "",
    node.getAttribute("data-security-notice") ?? "",
    node.getAttribute("data-notice-urgent") ?? "",
    node.className,
  ].join("|");
  const stableText = collectSpacedText(node)
    .replace(/\b\d+\s*(?:s|sec|secs|second|seconds|min|mins|minute|minutes)\b/gi, "#")
    .replace(/\s+/g, " ")
    .trim();
  return `${attrs}::${stableText}`;
}

/**
 * Consolidates passive pane-column notices into one compact toast/status slot so multiple
 * informational banners never stack into a wall over the terminal/chat pane while keeping
 * every message and action reachable via cycling or expanding. Actionable PC/pairing requests
 * live outside this slot and are never folded.
 */
export function NoticeSlot({ children }: NoticeSlotProps) {
  const t = useT();
  const itemsRef = useRef<HTMLDivElement>(null);
  const knownSignaturesRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);
  const userNavRef = useRef(false);
  const [count, setCount] = useState(0);
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [tone, setTone] = useState<NoticeTone>("neutral");

  const sync = useCallback((currentIndex: number, isExpanded: boolean): void => {
    const host = itemsRef.current;
    if (!host) return;
    const nodes = [...host.children].filter((node): node is HTMLElement => node instanceof HTMLElement && !node.hidden);
    const nextCount = nodes.length;
    setCount((prev) => (prev === nextCount ? prev : nextCount));
    if (nextCount <= 1 && isExpanded) setExpanded(false);

    const signatures = nodes.map(noticeSignature);
    const isUserNav = userNavRef.current;
    userNavRef.current = false;

    let targetIndex = nextCount === 0 ? 0 : Math.min(currentIndex, nextCount - 1);

    if (initializedRef.current && !isUserNav && nextCount > 0) {
      const alertArrival = nodes.findIndex((node, i) => isActiveAlert(node) && !knownSignaturesRef.current.has(signatures[i]!));
      if (alertArrival >= 0) targetIndex = alertArrival;
    }

    knownSignaturesRef.current = new Set(signatures);
    initializedRef.current = true;

    const nextTone = isExpanded ? "neutral" : toneOfNode(nodes[targetIndex]);
    setTone((prev) => (prev === nextTone ? prev : nextTone));
    if (targetIndex !== currentIndex) setIndex(targetIndex);
    for (let i = 0; i < nodes.length; i += 1) {
      const folded = !isExpanded && i !== targetIndex;
      if (folded) nodes[i]!.setAttribute("data-notice-folded", "true");
      else nodes[i]!.removeAttribute("data-notice-folded");
    }
  }, []);

  useLayoutEffect(() => {
    sync(index, expanded);
    const host = itemsRef.current;
    if (!host || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => sync(index, expanded));
    observer.observe(host, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: MUTATION_ATTRIBUTES,
    });
    return () => observer.disconnect();
  }, [children, index, expanded, sync]);

  const activeIndex = count === 0 ? 0 : Math.min(index, count - 1);

  return (
    <div
      className={cn(
        "notice-slot flex items-center gap-[var(--space-2)] flex-none min-w-0 bg-elevated data-[notice-tone=warning]:bg-notice-tint data-[notice-tone=danger]:bg-danger-tint data-[notice-tone=danger]:text-danger-text border-t [border-top-width:var(--hairline)] border-border-hairline data-[count='0']:hidden [@media(max-width:768px)]:flex-col [@media(max-width:768px)]:items-stretch [@media(max-width:768px)]:gap-0",
        expanded && "flex-col items-stretch gap-0 max-h-[min(40dvh,20rem)] overflow-y-auto",
      )}
      role="region"
      aria-label={t("Notices")}
      data-count={count}
      data-notice-tone={expanded ? "neutral" : tone}
      data-expanded={expanded ? "true" : undefined}
    >
      <div
        className={cn(
          "notice-slot-items flex-auto min-w-0",
          !expanded && "[&>[data-notice-folded='true']]:hidden [&>*]:border-b-0",
        )}
        ref={itemsRef}
      >
        {children}
      </div>
      {count > 1 && (
        <div
          className={cn(
            "notice-slot-controls inline-flex items-center gap-[var(--space-1)] flex-none text-text-dim text-meta tabular-nums",
            expanded
              ? "justify-end py-[var(--space-1)] px-[var(--space-3)] border-t [border-top-width:var(--hairline)] border-border-hairline bg-surface-well"
              : "py-[var(--space-1)] pr-[var(--space-2)] pl-0 bg-transparent [@media(max-width:768px)]:justify-end [@media(max-width:768px)]:py-[var(--space-1)] [@media(max-width:768px)]:px-[var(--space-3)] [@media(max-width:768px)]:border-t [@media(max-width:768px)]:[border-top-width:var(--hairline)] [@media(max-width:768px)]:border-border-hairline",
          )}
        >
          <span className="notice-slot-counter px-[var(--space-1)] whitespace-nowrap" aria-live="polite">{`${activeIndex + 1} / ${count}`}</span>
          {!expanded && (
            <>
              <Button
                variant="icon"
                className="notice-slot-step w-[var(--pointer-target)] h-[var(--pointer-target)] [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)] [@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]"
                aria-label={t("Previous notice")}
                title={t("Previous notice")}
                onClick={() => { userNavRef.current = true; setIndex((current) => (current - 1 + count) % count); }}
              >
                <ChevronUp aria-hidden="true" />
              </Button>
              <Button
                variant="icon"
                className="notice-slot-step w-[var(--pointer-target)] h-[var(--pointer-target)] [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)] [@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]"
                aria-label={t("Next notice")}
                title={t("Next notice")}
                onClick={() => { userNavRef.current = true; setIndex((current) => (current + 1) % count); }}
              >
                <ChevronDown aria-hidden="true" />
              </Button>
            </>
          )}
          <button
            type="button"
            className="notice-slot-toggle h-[var(--pointer-target)] px-[var(--space-2)] border-[length:var(--hairline)] border-solid border-border-hairline rounded-sm bg-transparent text-text text-meta font-medium whitespace-nowrap cursor-pointer hover-fine:hover:bg-hover hover-fine:hover:text-text-strong [@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]"
            aria-expanded={expanded}
            onClick={() => { userNavRef.current = true; setExpanded((open) => !open); }}
          >
            {expanded ? t("Collapse") : t("Show all")}
          </button>
        </div>
      )}
    </div>
  );
}
