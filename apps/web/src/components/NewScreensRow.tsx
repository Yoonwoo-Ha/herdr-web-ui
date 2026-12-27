import { Sparkles } from "lucide-react";
import { useT } from "../lib/i18n.ts";
import { newFirst, openNew } from "../lib/newScreens.ts";
import { leavePageFromSheet } from "../lib/sheetHistory.ts";

/** The way back to the new screens, at the foot of the list, on a PC that opens those first. */
export function NewScreensRow({ closeDrawer }: { closeDrawer: (() => void) | undefined }) {
  const t = useT();
  // The drawer's entry goes first. Replace the page underneath it so Back gets past both.
  const replace = closeDrawer && ((url: string) => { closeDrawer(); leavePageFromSheet(url, true); });
  return newFirst() && <button type="button" className="btn btn-ghost sidebar-footer-action sidebar-footer-pc" onClick={() => openNew(replace)}>
    <Sparkles aria-hidden="true" /><span className="sidebar-footer-pc-name">{t("Open the new screens")}</span>
  </button>;
}
