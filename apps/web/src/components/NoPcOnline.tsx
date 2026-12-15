import { useT } from "../lib/i18n.ts";

export function NoPcOnline({ onCheck }: { readonly onCheck: () => void }) {
  const t = useT();
  return (
    <section className="relay-shell-none-online" data-none-online>
      <h2 className="relay-shell-title m-0 mb-2 text-lg leading-[var(--lh-tight)] font-semibold tracking-[var(--tracking-tight)] wrap-anywhere text-text-strong">{t("No PC is online")}</h2>
      <p className="relay-shell-copy m-0 text-md leading-[var(--lh-base)] text-text-dim text-pretty">{t("Turn on a PC that runs Ovis, then check again.")}</p>
      <div className="relay-shell-actions mt-5 flex flex-col gap-2 [&_.btn]:h-auto [&_.btn]:min-h-[var(--touch-target)] [&_.btn]:w-full [&_.btn]:min-w-0 [&_.btn]:py-2 [&_.btn]:text-center [&_.btn]:leading-[var(--lh-tight)] [&_.btn]:whitespace-normal [&_.btn]:wrap-anywhere"><button type="button" className="btn btn-primary" onClick={onCheck}>{t("Check again")}</button></div>
    </section>
  );
}
