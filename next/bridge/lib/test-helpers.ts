/**
 * Replaces own properties on `target` (preserving getters/setters from `overrides` when present) and returns an
 * idempotent `restore()` that puts back every original descriptor or deletes properties that did not exist before.
 */
export function stubProperties(target: object, overrides: Record<PropertyKey, unknown>): () => void {
  const keys = Reflect.ownKeys(overrides);
  const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(target, key)] as const);
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(overrides, key);
    if (!desc) continue;
    Object.defineProperty(
      target,
      key,
      "get" in desc || "set" in desc
        ? { ...desc, configurable: true, enumerable: desc.enumerable ?? true }
        : { configurable: true, writable: true, value: desc.value },
    );
  }
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(target, key, desc);
      else Reflect.deleteProperty(target, key);
    }
  };
}
/** Replaces properties on `globalThis` and returns an idempotent `restore()`. */
export function stubGlobals(overrides: Record<PropertyKey, unknown>): () => void {
  return stubProperties(globalThis, overrides);
}

/** Runs sync or async `fn` with `overrides` stubbed on `target`, restoring them on return or throw. */
export function withProperties<T>(target: object, overrides: Record<PropertyKey, unknown>, fn: () => T): T;
export function withProperties(target: object, overrides: Record<PropertyKey, unknown>, fn: () => unknown): unknown {
  const restore = stubProperties(target, overrides);
  try {
    const result = fn();
    if (result instanceof Promise) return result.finally(restore);
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

/** Runs sync or async `fn` with `overrides` stubbed on `globalThis`, restoring them on return or throw. */
export function withGlobals<T>(overrides: Record<PropertyKey, unknown>, fn: () => T): T {
  return withProperties(globalThis, overrides, fn);
}

/** Runs sync or async `fn` with `navigator.languages` stubbed, restoring it on return or throw. */
export function withLanguages<T>(languages: readonly string[], fn: () => T): T {
  return withProperties(navigator, { languages }, fn);
}

/** In-memory `Storage` implementation for tests that isolate `localStorage` / `sessionStorage`. */
export function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    get length() { return data.size; },
    key: (index) => [...data.keys()][index] ?? null,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: (key) => { data.delete(key); },
    clear: () => { data.clear(); },
  };
}

/** Only for in-memory fixtures whose operations advance through microtasks. */
export async function until(holds: () => boolean, what: string): Promise<void> {
  for (let turn = 0; turn < 10_000; turn++) { if (holds()) return; await Promise.resolve(); }
  throw new Error(`gave up waiting for ${what}`);
}
