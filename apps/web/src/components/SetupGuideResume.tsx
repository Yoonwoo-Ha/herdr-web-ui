import { useT } from "../lib/i18n.ts";

export function SetupGuideResume({ onResume }: { onResume: () => void }) {
  const t = useT();
  return (
    <p className="setup-resume flex flex-none items-center gap-[var(--space-3)] m-0 py-[var(--space-1)] px-[var(--space-3)] border-b border-border text-text-dim text-sm" role="status">
      <span>{t("Setup isn't finished.")}</span>
      <button type="button" className="btn btn-ghost" onClick={onResume}>{t("Back to setup")}</button>
    </p>
  );
}
