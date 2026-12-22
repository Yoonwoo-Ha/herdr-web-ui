import { SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "../lib/i18n.ts";
import { COMPOSER_NOTICE_ACTION_CLASS, ComposerNotices } from "./ComposerNotices.tsx";

/** In the composer's place under a conversation Chat reads and cannot send to: that, and the way to the terminal. */
export function ReadOnlyComposer({ inert, notices, onOpenTerminal }: { inert: boolean; notices: ReactNode; onOpenTerminal: (() => void) | undefined }) {
  const t = useT();
  return <div className="composer is-read-only" inert={inert || undefined}>
    {notices}
    <ComposerNotices label={t("Read only")} onDismiss={() => {}} notices={[{
      // an activity has no Dismiss: this line stands as long as there is no composer
      id: "read-only", priority: "activity", revision: "", warning: false, mark: <SquareTerminal />,
      text: t("This PC can't send to the selected conversation. Your draft stayed here. Use the terminal."),
      actions: onOpenTerminal && <button type="button" className={COMPOSER_NOTICE_ACTION_CLASS} onClick={onOpenTerminal}>{t("Open Terminal")}</button>,
    }]} />
  </div>;
}
