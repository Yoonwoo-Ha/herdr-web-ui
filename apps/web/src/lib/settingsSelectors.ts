import { useCallback, useContext, useRef, useSyncExternalStore } from "react";
import type { Language } from "../../../../next/bridge/lib/i18n/language.ts";
import type { Settings } from "./settings-model.ts";
import { ResolvedLanguageContext, SettingsStoreContext, type SettingsStore } from "./settings-context.ts";
import * as settingsModule from "./settings.ts";

const NOOP_SUBSCRIBE = () => () => {};

/** Shallow structural equality for plain selector objects returned by `useSettingsSelector`. */
export function shallowEqual<T extends Record<string, unknown>>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i]!;
    if (!Object.prototype.hasOwnProperty.call(b, key) || !Object.is(a[key], b[key])) return false;
  }
  return true;
}

/** Falls back to `settingsModule.useSettings()` when a component test mocks `useSettings` without mounting `SettingsProvider`. */
function readFallbackSettings(): ReturnType<typeof settingsModule.useSettings> {
  return settingsModule.useSettings();
}

/** Stable store handle (`own`, `watch`, `update`) that never changes reference when settings update. */
export function useSettingsStore(): SettingsStore {
  const store = useContext(SettingsStoreContext);
  if (store !== null) return store;
  const fallback = readFallbackSettings();
  return {
    own: fallback.own ?? (() => fallback.settings),
    watch: fallback.watch ?? NOOP_SUBSCRIBE,
    update: fallback.update,
  };
}

/** Narrow language subscription: re-renders only when the active UI language changes, not on unrelated settings updates. */
export function useResolvedLanguage(): Language {
  const language = useContext(ResolvedLanguageContext);
  if (language !== null) return language;
  return readFallbackSettings().resolvedLanguage;
}

/** Subscribes to a selected slice of Settings via `useSyncExternalStore`, skipping re-renders when unrelated fields change. */
export function useSettingsSelector<T>(
  selector: (settings: Settings) => T,
  equals: (a: T, b: T) => boolean = Object.is,
): T {
  const store = useContext(SettingsStoreContext);
  const fallback = store === null ? readFallbackSettings() : null;
  const selectorRef = useRef(selector);
  const equalsRef = useRef(equals);
  selectorRef.current = selector;
  equalsRef.current = equals;
  const cacheRef = useRef<{ has: boolean; value: T }>({ has: false, value: undefined as T });
  const getSnapshot = useCallback((): T => {
    const current = store !== null ? store.own() : fallback!.settings;
    const next = selectorRef.current(current);
    if (cacheRef.current.has && equalsRef.current(cacheRef.current.value, next)) {
      return cacheRef.current.value;
    }
    cacheRef.current = { has: true, value: next };
    return next;
  }, [store, fallback]);
  return useSyncExternalStore(store !== null ? store.watch : NOOP_SUBSCRIBE, getSnapshot, getSnapshot);
}
