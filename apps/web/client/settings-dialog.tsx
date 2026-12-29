import { Drawer } from "@base-ui/react/drawer";
import { useEffect, useRef } from "react";
import { closeOver } from "./go.ts";
import { Held } from "./held.tsx";
import type { ScreenProps } from "./main.tsx";
import { OverDialog } from "./over-dialog.tsx";
import { SettingsView, useNarrow } from "./settings-screen.tsx";
import { t } from "./words.ts";
import type { SettingsWords } from "./words/settings/en.ts";

const EDITOR = "key-bar";
export function SettingsDialog({ open, w, ...props }: ScreenProps & { open: boolean; w: SettingsWords }) {
  const narrow = useNarrow(), popup = useRef<HTMLDivElement>(null), typed = useRef<EventTarget>(null), out = useRef<Event>(null);
  /** On its way out it shows what it did. */
  const last = useRef(props.at);
  if (open) last.current = props.at;
  const at = last.current, page = at["page"];
  /** The page that is open, in the list; on a phone the way back to the list, and there the page somebody comes from. In the editor of the key bar the way back, and behind it the way there. */
  const from = useRef(page), here = (): HTMLElement | null => popup.current?.querySelector<HTMLElement>(from.current === EDITOR && page === "terminal" ? `a[href$="/${EDITOR}"]` : page === EDITOR ? "header a" : narrow ? page ? "header a" : `nav a[href$="/settings/${from.current}"]` : "nav a[aria-current]") ?? popup.current;
  // a link that led to another page may be gone with the list it stood in
  useEffect(() => { if (open && document.activeElement === document.body) here()?.focus(); from.current = page; }, [open, page]);
  return (
    <OverDialog {...{ open, narrow, popup }} label={t.settings} focus={here} sheet="h-[min(92%,calc(100%-env(safe-area-inset-top,0px)-.5rem))]" wide="h-full max-h-180 max-w-256.25">
      {/* who typed into a field and then presses Escape wants out of that first */}
      <Drawer.Content className="h-full" onInput={({ target }) => { typed.current = target; }} onKeyDownCapture={({ key, target, nativeEvent }) => {
        if (key !== "Escape" || target !== typed.current || nativeEvent.isComposing || !popup.current?.contains(target as Node)) return;
        typed.current = null;
        out.current = nativeEvent;
      }} onKeyDown={(event) => { if (event.nativeEvent === out.current) { event.stopPropagation(); popup.current?.focus(); } }}>
        <Held of={page} as="screen"><SettingsView {...props} at={at} w={w} close={closeOver} /></Held>
      </Drawer.Content>
    </OverDialog>
  );
}
