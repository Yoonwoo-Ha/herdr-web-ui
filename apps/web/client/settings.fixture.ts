import { preferencesConflict } from "../../../packages/wire/preferences.ts";

/** Install before importing the settings modules that read the page at startup. */
export function settingsPage() {
  const store = new Map<string, string>(), events = new EventTarget();
  const given = {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value), removeItem: (key: string) => void store.delete(key) },
    CSS: { supports: () => true },
    navigator: { language: "en-US", userAgent: "Bun", platform: "Linux x86_64", maxTouchPoints: 0 },
    location: new URL("http://127.0.0.1/"),
    document: Object.assign(new EventTarget(), { hidden: false, documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} } }, body: {}, querySelector: () => null }), getComputedStyle: () => ({ fontFamily: "", getPropertyValue: () => "" }), window: globalThis,
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events),
  };
  const before = Object.keys(given).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, given);
  function restore() {
    for (const [key, descriptor] of before) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
  return { store, restore };
}

/** Another device can write before the revision check or after the server prepared its response. */
export function settingsPc(settings: Record<string, unknown> = {}) {
  const pc = { revision: 1, settings, puts: 0, meanwhile: [] as (() => void)[], late: [] as (() => void)[] };
  const current = () => ({ revision: pc.revision, settings: pc.settings });
  const answer = async (_url: string, init?: RequestInit) => {
    if (init?.method !== "PUT") return Response.json(current());
    pc.meanwhile.shift()?.();
    const edit = JSON.parse(init.body as string) as { settings: Record<string, unknown>; expected_revision: number };
    if (edit.expected_revision !== pc.revision) return Response.json(preferencesConflict(current()), { status: 409 });
    pc.puts++;
    pc.revision++;
    Object.assign(pc.settings, edit.settings);
    const response = Response.json(current());
    pc.late.shift()?.();
    return response;
  };
  return { pc, answer };
}
