import { useSyncExternalStore } from "react";

/**
 * The theme attributes of <html>, watched by one MutationObserver for every diagram and figure on
 * the page, made with the first one that mounts and stopped with the last one that leaves.
 */
const ATTRIBUTES = ["data-theme", "data-palette", "style", "class"];
const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (observer === null) {
    observer = new MutationObserver(() => { for (const changed of [...listeners]) changed(); });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ATTRIBUTES });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    observer?.disconnect();
    observer = null;
  };
}

const dark = (): boolean => document.documentElement.dataset.theme !== "light";
const themeKey = (): string => ATTRIBUTES.map((name) => document.documentElement.getAttribute(name) ?? "").join("\n");

export const useDarkTheme = (): boolean => useSyncExternalStore(subscribe, dark);
/** Another value whenever the theme or palette may have changed, for what reads the theme's custom properties. */
export const useThemeKey = (): string => useSyncExternalStore(subscribe, themeKey);
