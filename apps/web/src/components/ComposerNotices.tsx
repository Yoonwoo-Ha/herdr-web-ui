import { X } from "lucide-react";
import type { ReactNode } from "react";

import { isDismissible, type ComposerNotice } from "../lib/composerNotices.ts";
import { useT } from "../lib/i18n.ts";
import { cn } from "./ui/cn.ts";

export const COMPOSER_NOTICE_ACTION_CLASS =
  "composer-notice-action inline-flex items-center min-h-[var(--control-h)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] px-[var(--space-3)] py-0 [border:var(--hairline)_solid_var(--border)] rounded-sm bg-elevated text-text text-xs font-medium no-underline cursor-pointer hover:[&:not(:disabled)]:border-accent disabled:opacity-55 disabled:cursor-default focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]";

export interface ComposerNoticeRow extends ComposerNotice {
  warning: boolean;
  mark: ReactNode;
  text: ReactNode;
  actions?: ReactNode;
}

interface ComposerNoticesProps {
  notices: readonly ComposerNoticeRow[];
  onDismiss: (notice: ComposerNoticeRow) => void;
  label?: string;
}

export function ComposerNotices({ notices, onDismiss, label }: ComposerNoticesProps) {
  const t = useT();
  return (
    <section className="composer-notices flex flex-col mb-[var(--space-2)] pt-[var(--space-1)] [border-top:var(--hairline)_solid_var(--border)]" aria-label={label ?? t("Notices")}>
      {notices.map((notice, index) => {
        const dismissible = isDismissible(notice);
        return (
          <div
            key={notice.id}
            className={cn(
              "composer-notice relative box-content flex flex-wrap items-center gap-x-[var(--space-2)] gap-y-[var(--space-1)] min-h-[var(--control-h)] pl-[var(--space-3)] text-xs leading-[var(--lh-base)]",
              notice.warning ? "is-warning text-status-working" : "text-text-dim",
              index > 0 && "[border-top:var(--hairline)_solid_var(--border)]",
              dismissible && "pr-[calc(var(--control-h)+var(--space-1))] [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:pr-[calc(var(--touch-target)+var(--space-1))]",
            )}
            role="status"
          >
            <span className="composer-notice-mark inline-flex flex-none [&_svg]:w-[1em] [&_svg]:h-[1em]" aria-hidden="true">{notice.mark}</span>
            <span className="composer-notice-text flex-[1_1_12rem] min-w-0 [overflow-wrap:anywhere] [&_code]:inline-block [&_code]:max-w-[32ch] [&_code]:overflow-hidden [&_code]:align-bottom [&_code]:font-mono [&_code]:text-text [&_code]:text-ellipsis [&_code]:whitespace-nowrap">{notice.text}</span>
            <span className="composer-notice-actions inline-flex flex-[0_1_auto] flex-wrap justify-end items-center gap-[var(--space-1)] min-w-0 ml-auto [&_.icon-button]:text-text-dim">
              {notice.actions}
              {dismissible && (
                <button
                  type="button"
                  className="composer-notice-dismiss absolute top-0 right-0 inline-grid place-items-center w-[var(--control-h)] h-[var(--control-h)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)] p-0 border-0 rounded-sm bg-transparent text-text-dim cursor-pointer hover:bg-hover hover:text-text focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] [&_svg]:w-[var(--fs-md)] [&_svg]:h-[var(--fs-md)]"
                  aria-label={t("Dismiss notice")}
                  title={t("Dismiss notice")}
                  onClick={() => onDismiss(notice)}
                >
                  <X aria-hidden="true" />
                </button>
              )}
            </span>
          </div>
        );
      })}
    </section>
  );
}
