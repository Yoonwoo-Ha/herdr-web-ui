import { X } from "lucide-react";
import type { ReactNode } from "react";

import { isDismissible, type ComposerNotice } from "../lib/composerNotices.ts";
import { useT } from "../lib/i18n.ts";
import { cn } from "./ui/cn.ts";
import { frameClasses, UiFramePanel } from "./ui/Frame.tsx";

export const COMPOSER_NOTICE_ACTION_CLASS =
  "btn composer-notice-action h-[var(--bar-control-h)] min-h-[var(--bar-control-h)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] px-[var(--space-2-5)] text-meta no-underline";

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
    <section className={cn("composer-notices", frameClasses("mb-[var(--space-2)]", { radius: "lg" }))} aria-label={label ?? t("Notices")}>
      <UiFramePanel className="divide-y divide-border-hairline overflow-hidden">
        {notices.map((notice) => {
          const dismissible = isDismissible(notice);
          return (
            <div
              key={notice.id}
              className={cn(
                "composer-notice relative box-content flex flex-wrap items-center gap-x-[var(--space-2)] gap-y-[var(--space-1)] min-h-[var(--control-h)] pl-[var(--space-3)] py-[var(--space-1)] text-meta leading-[var(--lh-base)]",
                notice.warning ? "is-warning bg-notice-tint text-notice" : "text-text-dim",
                dismissible
                  ? "pr-[calc(var(--control-h)+var(--space-1))] [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:pr-[calc(var(--touch-target)+var(--space-1))]"
                  : "pr-[var(--space-2)]",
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
                    className="composer-notice-dismiss absolute top-0 right-0 inline-grid place-items-center w-[var(--control-h)] h-[var(--control-h)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)] p-0 border-0 rounded-sm bg-transparent text-text-dim cursor-pointer hover-fine:hover:bg-hover hover-fine:hover:text-text focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] [&_svg]:w-[var(--fs-md)] [&_svg]:h-[var(--fs-md)]"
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
      </UiFramePanel>
    </section>
  );
}
