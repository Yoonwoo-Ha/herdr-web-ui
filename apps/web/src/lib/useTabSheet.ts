import { useCallback, useState } from "react";

import { SHEET_QUERY } from "./sheets.ts";
import { useSettingsSelector } from "./settingsSelectors.ts";
import { useMediaQuery } from "./useMediaQuery.ts";

export function useTabSheet(owner: string | null): { tabsInHeader: boolean; sheet: HTMLElement | null; toggle: (anchor: HTMLElement) => void; close: () => void } {
  const phoneTabs = useSettingsSelector((settings) => settings.phoneTabs);
  const tabsInHeader = useMediaQuery(SHEET_QUERY) && phoneTabs === "header";
  const [open, setOpen] = useState<{ anchor: HTMLElement; owner: string } | null>(null);
  if (open !== null && (!tabsInHeader || open.owner !== owner)) setOpen(null);
  const close = useCallback(() => setOpen(null), []);
  const toggle = useCallback((anchor: HTMLElement) => {
    if (owner !== null) setOpen((was) => was ? null : { anchor, owner });
  }, [owner]);
  return { tabsInHeader, sheet: open?.anchor ?? null, toggle, close };
}
