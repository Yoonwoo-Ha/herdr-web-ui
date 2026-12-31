import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { preferencesConflict } from "../../../packages/wire/preferences.ts";

const store = new Map<string, string>();
const styles = new Map<string, string>();
const dataset: Record<string, string> = {};
let pushRegistered = false;

const subscription = {
  endpoint: "https://push.example/sub1",
  options: { applicationServerKey: new Uint8Array(0).buffer },
  toJSON: () => ({ endpoint: "https://push.example/sub1", keys: { p256dh: "k1", auth: "a1" } }),
  unsubscribe: async () => true,
};

Object.assign(globalThis, {
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  },
  CSS: { supports: () => true },
  Notification: { permission: "default", requestPermission: async () => "granted" },
  PushManager: function PushManager() {},
  caches: { open: async () => ({ put: async () => {}, delete: async () => true }) },
  location: { href: "http://127.0.0.1/next/settings", pathname: "/next/settings", hash: "", search: "", origin: "http://127.0.0.1", protocol: "http:" },
  navigator: {
    language: "en-US", userAgent: "Bun", platform: "Linux x86_64", maxTouchPoints: 0,
    locks: { request: async (...given: unknown[]) => await (given.at(-1) as () => Promise<unknown>)() },
    serviceWorker: {
      ready: Promise.resolve({ scope: "/", pushManager: { getSubscription: async () => pushRegistered ? subscription : null, subscribe: async () => subscription } }),
      getRegistration: async () => ({ scope: "/", pushManager: { getSubscription: async () => pushRegistered ? subscription : null, subscribe: async () => subscription } }),
      register: async () => ({ scope: "/", pushManager: { getSubscription: async () => pushRegistered ? subscription : null, subscribe: async () => subscription } }),
    },
  },
  getComputedStyle: () => ({
    get fontFamily() { return styles.get("--font-ui") ?? '"Ovis Sans", sans-serif'; },
    getPropertyValue: () => "#111316",
  }),
  document: {
    documentElement: {
      dataset,
      style: {
        setProperty: (p: string, v: string) => { styles.set(p, v); },
        removeProperty: (p: string) => { styles.delete(p); },
        getPropertyValue: (p: string) => styles.get(p) ?? "",
      },
    },
    body: {},
    head: { append() {} },
    createElement: () => ({}),
    querySelector: () => null,
    adoptedStyleSheets: [],
    addEventListener() {},
    removeEventListener() {},
  },
  window: globalThis,
  performance: { getEntriesByType: () => [], now: () => 0 },
});

const settingsMod = await import("./settings.ts");
const syncMod = await import("./settings-sync.ts");
const takenMod = await import("./taken.ts");
const brought = await import("./own-themes.ts");
const chatMod = await import("./chat/settings.ts");
const termMod = await import("./terminal/settings.ts");
const { startsWith } = await import("./starts.ts");
const { choice, choose, glanceAt } = await import("./allowance.ts");

const realFetch = globalThis.fetch;

// The PC's delayed replies and the page's saves run on the same clock. Let a reply's
// promise chain settle before advancing to the next timer, including one it starts.
const delay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
const turn = () => new Promise<void>((resolve) => { setImmediate(resolve); });
async function advance(ms: number): Promise<void> {
  await turn();
  for (let left = ms; left > 0; left -= 10) {
    jest.advanceTimersByTime(Math.min(left, 10));
    await turn();
  }
}

beforeEach(() => {
  jest.useFakeTimers();
  store.clear();
  styles.clear();
  pushRegistered = false;
  (globalThis.Notification as { permission: string }).permission = "default";
  for (const k of Object.keys(dataset)) delete dataset[k];
  for (const k of Object.keys(settingsMod.all)) delete settingsMod.all[k];
  for (const k of Object.keys(settingsMod.heard)) delete settingsMod.heard[k];
  settingsMod.said.byPc = {};
  (syncMod as { resetSyncForTest?: () => void }).resetSyncForTest?.();
  globalThis.fetch = (async () => new Response(JSON.stringify({ revision: 1, settings: {}, fonts: [] }), { status: 200 })) as unknown as typeof fetch;
});

afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = realFetch;
});

const reqUrl = (input: RequestInfo | URL): string => typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

it("gives the bars of a phone the colour of the header beside them, or the one that a page without a header names", async () => {
  const page = document as unknown as { querySelector: () => unknown }, style = globalThis as unknown as { getComputedStyle: () => object }, had = [page.querySelector, style.getComputedStyle] as const;
  const bar = { dataset: {} as { of?: string }, said: "", setAttribute(_name: string, to: string) { this.said = to; } };
  page.querySelector = () => bar;
  style.getComputedStyle = () => ({ getPropertyValue: (name: string) => ` ${{ "--chrome": "#111316", "--panel": "#1b1e24" }[name]!}` });
  try {
    await settingsMod.paint();
    expect(bar.said).toBe("#111316");
    bar.dataset.of = "--panel";
    await settingsMod.paint();
    expect(bar.said).toBe("#1b1e24");
  } finally { [page.querySelector, style.getComputedStyle] = had; }
});

it("speaks what somebody chose, or the first of the browser's languages that Ovis has, as the earlier screens do", () => {
  const of = (languages?: string[], language?: string): string => {
    store.set("ovis:settings", JSON.stringify({ language }));
    Object.defineProperty(navigator, "languages", { value: languages, configurable: true });
    return settingsMod.speaks();
  };
  try {
    expect([of(["fr-FR", "ja-JP"]), of(["fr", "zh-Hant-TW", "en"]), of(["KO-kr", "en"]), of(["en-GB", "ko"]), of(["kok-IN", "zh"])]).toEqual(["ja", "zh", "ko", "en", "zh"]);
    expect([of(["fr-FR"]), of([]), of()]).toEqual(["en", "en", "en"]);
    expect([of(["ja"], "zh"), of(["fr", "ja"], "en"), of(["ja"], "system"), of(["ja"], "fr")]).toEqual(["zh", "en", "ja", "ja"]);
  } finally { store.delete("ovis:settings"); Reflect.deleteProperty(navigator, "languages"); }
});

it("set() writes exact old-client storage keys, updates live getters, applies CSS variables, and clears followHerdrFocus", () => {
  settingsMod.set("uiFontSize", 16);
  expect(settingsMod.uiSize()).toBe(16);
  expect(styles.get("--ui")).toBe(String(16 / 14));
  expect(JSON.parse(store.get("ovis:settings")!)["uiFontSize"]).toBe(16);

  settingsMod.set("fileFontSize", 18);
  expect(settingsMod.fileSize()).toBe(18);
  expect(store.get("ovis:file-font-size")).toBe("18");

  settingsMod.set("chatWidth", "wide");
  expect(settingsMod.settings.chatWidth).toBe("wide");
  expect(dataset["chat"]).toBe("wide");

  settingsMod.set("expandThinking", true);
  expect(chatMod.chatSettings.thoughtsOpen).toBe(true);
  expect(store.get("ovis:expand-thinking")).toBe("true");

  settingsMod.set("terminalDisplayMode", "original");
  expect(termMod.terminalSettings.wide).toBe("original");
  expect(store.get("ovis:terminal-display-mode")).toBe('"original"');

  // Point 13: switching off releasePaneAway also clears followHerdrFocus
  settingsMod.change({ releasePaneAway: true, followHerdrFocus: true });
  settingsMod.set("releasePaneAway", false);
  expect(JSON.parse(store.get("ovis:settings")!)["releasePaneAway"]).toBe(false);
  expect(JSON.parse(store.get("ovis:settings")!)["followHerdrFocus"]).toBe(false);
});

it("keeps alertInput and alertDone device-only (no /api/preferences PUT, works when watching) and syncs across windows", async () => {
  const puts: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    puts.push(`${init?.method ?? "GET"} ${reqUrl(input)}`);
    return new Response(JSON.stringify({ revision: 1, settings: {} }), { status: 200 });
  }) as unknown as typeof fetch;

  // Point 5: watch-only device can still change alertInput / alertDone and sends zero /api/preferences PUTs
  settingsMod.set("alertDone", "always", { address: "", watch: true });
  settingsMod.set("alertInput", false, { address: "", watch: true });
  await advance(650);
  expect(settingsMod.alertsOf.done).toBe("always");
  expect(settingsMod.alertsOf.question).toBe(false);
  expect(puts.some((c) => c.includes("/api/preferences"))).toBe(false);

  // Point 4: another window modifies ovis:alert-filters & ovis:settings; toggling another filter here preserves it
  store.set("ovis:alert-filters", JSON.stringify({ permission: false, pcsOff: ["pc-2"] }));
  store.set("ovis:settings", JSON.stringify({ alertDone: "off", alertInput: true }));
  settingsMod.set("alertFilters", { error: false });
  const savedFilters = JSON.parse(store.get("ovis:alert-filters")!) as Record<string, unknown>;
  expect(savedFilters["permission"]).toBe(false);
  expect(savedFilters["pcsOff"]).toEqual(["pc-2"]);
  expect(savedFilters["error"]).toBe(false);
  expect(settingsMod.alertsOf.done).toBe("off");
  expect(settingsMod.alertsOf.question).toBe(true);
});

it("keeps what two devices changed of the order and the hidden accounts of the usage", async () => {
  let rev = 1, there: Record<string, unknown> = { usageOrder: ["a", "b", "c"], usageHidden: ["a"] };
  const own = { address: "", watch: false }, asked: unknown[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? "GET") !== "PUT") return new Response(JSON.stringify({ revision: rev, settings: there }), { status: 200 });
    const body = JSON.parse(typeof init!.body === "string" ? init!.body : "") as { settings: Record<string, unknown>; expected_revision?: number };
    if (rev === 1) {
      // another device shows the first again and has a new account at the end
      rev = 2; there = { usageOrder: ["a", "b", "c", "d"], usageHidden: [] };
      return new Response(JSON.stringify(preferencesConflict({ revision: rev, settings: there })), { status: 409 });
    }
    asked.push(body.expected_revision);
    rev++; there = { ...there, ...body.settings };
    return new Response(JSON.stringify({ revision: rev, settings: there }), { status: 200 });
  }) as unknown as typeof fetch;
  settingsMod.said.byPc = { ...there };
  settingsMod.set("usageHidden", ["a", "b"], own);
  settingsMod.set("usageOrder", ["b", "a", "c"], own);
  await advance(700);
  expect(there).toMatchObject({ usageOrder: ["b", "a", "c", "d"], usageHidden: ["b"] });
  expect(asked).toEqual([2]);
});

it("debounces rapid edits, skips pending keys in take(), and merges quickReplies on 409 revision_conflict", async () => {
  const puts: { settings: Record<string, unknown>; expected_revision?: number }[] = [];
  let rev = 1;
  let serverSettings: Record<string, unknown> = { quickReplies: ["a", "b"] };
  let bumpedOnce = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.endsWith("/api/preferences") && (init?.method ?? "GET") === "GET") {
      return new Response(JSON.stringify({ revision: rev, settings: serverSettings }), { status: 200 });
    }
    if (url.endsWith("/api/preferences") && init?.method === "PUT") {
      const body = JSON.parse(typeof init.body === "string" ? init.body : "") as { settings: Record<string, unknown>; expected_revision?: number };
      puts.push(body);
      if (!bumpedOnce && body.expected_revision === 1) {
        bumpedOnce = true;
        rev = 2;
        serverSettings = { quickReplies: ["a", "b", "from-other"] };
        return new Response(JSON.stringify(preferencesConflict({ revision: rev, settings: serverSettings })), { status: 409 });
      }
      rev++;
      serverSettings = { ...serverSettings, ...body.settings };
      return new Response(JSON.stringify({ revision: rev, settings: serverSettings }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;

  settingsMod.said.byPc = { quickReplies: ["a", "b"] };
  settingsMod.change({ quickReplies: ["a", "b"] });

  // Point 2: rapid keystrokes debounce into one PUT and take() skips pending keys
  settingsMod.set("quickReplies", ["a", "b", "f"]);
  settingsMod.set("quickReplies", ["a", "b", "from-here"]);
  takenMod.take({ quickReplies: ["a", "b"] });
  expect(chatMod.chatSettings.quickReplies).toEqual(["a", "b", "from-here"]);
  expect(puts.length).toBe(0);

  // The save and its 409 retry begin only after the full debounce.
  await advance(599);
  expect(puts).toHaveLength(0);
  await advance(1);
  expect(puts.length).toBe(2);
  expect(puts[0]!.expected_revision).toBe(1);
  expect(puts[1]!.expected_revision).toBe(2);
  expect(serverSettings["quickReplies"]).toEqual(["a", "b", "from-other", "from-here"]);
  expect(chatMod.chatSettings.quickReplies).toEqual(["a", "b", "from-other", "from-here"]);

  // Non-list shared edits omit expected_revision
  settingsMod.set("theme", "light");
  await advance(700);
  expect(puts.at(-1)!.settings["theme"]).toBe("light");
  expect(puts.at(-1)!.expected_revision).toBeUndefined();
});

it("clears imported customThemes on the PC while keeping its themes list", async () => {
  const puts: Record<string, unknown>[] = [];
  const serverCustom = { themes: [{ id: "imp1", name: "Mine" }], dark: "imp1", light: "imp2" };
  store.set("ovis:custom-themes", JSON.stringify(serverCustom));
  settingsMod.said.byPc = { customThemes: { dark: "imp1", light: "imp2" } };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.endsWith("/api/preferences") && (init?.method ?? "GET") === "GET") {
      return new Response(JSON.stringify({ revision: 3, settings: { customThemes: serverCustom } }), { status: 200 });
    }
    if (url.endsWith("/api/preferences") && init?.method === "PUT") {
      const body = JSON.parse(typeof init.body === "string" ? init.body : "") as { settings: Record<string, unknown> };
      puts.push(body.settings);
      return new Response(JSON.stringify({ revision: 4, settings: { customThemes: body.settings["customThemes"], darkTheme: body.settings["darkTheme"] } }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;

  settingsMod.set("darkTheme", "amber");
  await advance(700);
  expect(puts.length).toBe(1);
  expect(puts[0]!["darkTheme"]).toBe("amber");
  expect(puts[0]!["customThemes"]).toEqual({ themes: [{ id: "imp1", name: "Mine" }], dark: null, light: "imp2" });
});

it("rolls back local edits on 403 and exposes alert sync failure with retry", async () => {
  // Point 12: 403 rolls back local edit and sets blocked
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.endsWith("/api/preferences") && init?.method === "PUT") return new Response(JSON.stringify({ error: { code: "read_only" } }), { status: 403 });
    return new Response(JSON.stringify({ revision: 1, settings: {} }), { status: 200 });
  }) as unknown as typeof fetch;

  settingsMod.set("theme", "light", { address: "", watch: false });
  expect(settingsMod.settings.theme).toBe("light");
  await advance(700);
  expect(settingsMod.settings.theme).toBeNull();
  expect((syncMod as { saveStateNow?: () => { blocked: boolean; failed: string | null } }).saveStateNow?.().blocked).toBe(true);

  // Point 6: failed stayOn() sets failed state, retrySave() retries /v1/alerts and clears it
  (syncMod as { resetSyncForTest?: () => void }).resetSyncForTest?.();
  pushRegistered = true;
  (globalThis.Notification as { permission: string }).permission = "granted";
  let alertFail = true;
  let alertPuts = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.includes("/v1/alerts")) {
      if (alertFail) return new Response(null, { status: 503 });
      if (init?.method === "PUT") { alertPuts++; return new Response(null, { status: 204 }); }
      return new Response(JSON.stringify({ key: "" }), { status: 200 });
    }
    return new Response(JSON.stringify({ revision: 1, settings: {} }), { status: 200 });
  }) as unknown as typeof fetch;

  settingsMod.set("alertDone", "always", { address: "", watch: true });
  await advance(50);
  expect((syncMod as { saveStateNow?: () => { failed: string | null } }).saveStateNow?.().failed).not.toBeNull();
  alertFail = false;
  await syncMod.retrySave({ address: "", watch: true });
  expect(alertPuts).toBe(1);
  expect((syncMod as { saveStateNow?: () => { failed: string | null } }).saveStateNow?.().failed).toBeNull();
});

it("does not pile up chosen fonts across apply() calls and sends zero telemetry POSTs", async () => {
  const telemetryCalls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.includes("/api/telemetry")) telemetryCalls.push(`${init?.method ?? "GET"} ${url}`);
    return new Response(JSON.stringify({ revision: 1, settings: {}, fonts: [] }), { status: 200 });
  }) as unknown as typeof fetch;

  // Point 11: repeated apply() and font switches never pile up
  settingsMod.apply();
  settingsMod.set("uiFontFamily", '"FontA"');
  settingsMod.apply();
  settingsMod.apply();
  expect(styles.get("--font-ui")).toBe('"FontA", "Ovis Sans", sans-serif');
  settingsMod.set("uiFontFamily", '"FontB"');
  expect(styles.get("--font-ui")).toBe('"FontB", "Ovis Sans", sans-serif');
  expect(styles.get("--font-ui")).not.toContain("FontA");

  // Point 10: no telemetry requests sent
  await advance(50);
  expect(telemetryCalls).toEqual([]);
});

it("60e A: guards customThemes with expected_revision so a concurrent import on another device is not deleted", async () => {
  let rev = 1;
  let serverCustom = { themes: [{ id: "imp1", name: "One" }], dark: "imp1" as string | null, light: null as string | null };
  const puts: { settings: Record<string, unknown>; expected_revision?: number }[] = [];
  store.set("ovis:custom-themes", JSON.stringify(serverCustom));
  settingsMod.said.byPc = { customThemes: { dark: "imp1", light: null } };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.endsWith("/api/preferences") && (init?.method ?? "GET") === "GET") {
      return new Response(JSON.stringify({ revision: rev, settings: { customThemes: serverCustom } }), { status: 200 });
    }
    if (url.endsWith("/api/preferences") && init?.method === "PUT") {
      const body = JSON.parse(typeof init.body === "string" ? init.body : "") as { settings: Record<string, unknown>; expected_revision?: number };
      puts.push(body);
      if (body.expected_revision !== undefined && body.expected_revision !== rev) {
        return new Response(JSON.stringify(preferencesConflict({ revision: rev, settings: { customThemes: serverCustom } })), { status: 409 });
      }
      rev++;
      serverCustom = body.settings["customThemes"] as typeof serverCustom;
      return new Response(JSON.stringify({ revision: rev, settings: { ...body.settings, customThemes: serverCustom } }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;

  syncMod.loadPreferences({ address: "", watch: false });
  await advance(20);
  // Another device imports imp2 while settings are open here
  rev = 2;
  serverCustom = { themes: [{ id: "imp1", name: "One" }, { id: "imp2", name: "Two" }], dark: "imp1", light: null };

  settingsMod.set("darkTheme", "amber");
  await advance(700);
  expect(puts[0]!.expected_revision).toBe(1);
  expect(puts.length).toBe(2);
  expect(serverCustom).toEqual({ themes: [{ id: "imp1", name: "One" }, { id: "imp2", name: "Two" }], dark: null, light: null });
});

it("60e B: removing or editing a quick reply added by another device after an older base does not bring it back", async () => {
  let rev = 1;
  let serverReplies = ["a"];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.endsWith("/api/preferences") && (init?.method ?? "GET") === "GET") {
      return new Response(JSON.stringify({ revision: rev, settings: { quickReplies: serverReplies } }), { status: 200 });
    }
    if (url.endsWith("/api/preferences") && init?.method === "PUT") {
      const body = JSON.parse(typeof init.body === "string" ? init.body : "") as { settings: Record<string, unknown>; expected_revision?: number };
      if (body.expected_revision !== undefined && body.expected_revision !== rev) {
        return new Response(JSON.stringify(preferencesConflict({ revision: rev, settings: { quickReplies: serverReplies } })), { status: 409 });
      }
      rev++;
      serverReplies = body.settings["quickReplies"] as string[];
      return new Response(JSON.stringify({ revision: rev, settings: { quickReplies: serverReplies } }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;

  syncMod.loadPreferences({ address: "", watch: false });
  await advance(20);
  // Another device adds "c" and it shows here via take()
  rev = 2;
  serverReplies = ["a", "c"];
  takenMod.take({ quickReplies: ["a", "c"] });

  // Removing "c" here must not bring "c" back on 409
  settingsMod.set("quickReplies", ["a"]);
  await advance(700);
  expect(serverReplies).toEqual(["a"]);
  expect(settingsMod.all["quickReplies"]).toEqual(["a"]);

  // Another device adds "c" again; editing "c" -> "cd" must not leave both
  rev = 4;
  serverReplies = ["a", "c"];
  takenMod.take({ quickReplies: ["a", "c"] });
  settingsMod.set("quickReplies", ["a", "cd"]);
  await advance(700);
  expect(serverReplies).toEqual(["a", "cd"]);
  expect(settingsMod.all["quickReplies"]).toEqual(["a", "cd"]);
});

it("goes on from what the PC has just kept when somebody types on during a save and another device adds a reply", async () => {
  let rev = 1, serverReplies = ["a"], puts = 0;
  const answer = (status = 200): Response => new Response(JSON.stringify(status === 200 ? { revision: rev, settings: { quickReplies: serverReplies } } : preferencesConflict({ revision: rev, settings: { quickReplies: serverReplies } })), { status });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!reqUrl(input).endsWith("/api/preferences")) return new Response("{}", { status: 200 });
    if ((init?.method ?? "GET") === "GET") return answer();
    const body = JSON.parse(typeof init!.body === "string" ? init!.body : "") as { settings: Record<string, unknown>; expected_revision?: number };
    if (body.expected_revision !== rev) return answer(409);
    rev++;
    serverReplies = body.settings["quickReplies"] as string[];
    const kept = answer();
    if (++puts === 1) {
      await delay(100);
      // the other device is quicker than the next save from here
      rev++;
      serverReplies = [...serverReplies, "c"];
    }
    return kept;
  }) as unknown as typeof fetch;
  syncMod.loadPreferences({ address: "", watch: false });
  await advance(20);
  takenMod.take({ quickReplies: ["a"] });
  settingsMod.set("quickReplies", ["a", "b"]);
  await advance(650);
  settingsMod.set("quickReplies", ["a", "bb"]);
  await advance(900);
  expect([...serverReplies].sort()).toEqual(["a", "bb", "c"]);
});

it("60e C & G: storage events preserve pending keys across two windows and ignore non-settings keys", () => {
  settingsMod.set("quickReplies", ["a", "ab"]);
  const beforeVer = settingsMod.settingsVersion();

  // G: non-settings ovis:* keys do zero work
  for (const noisy of ["ovis:last-viewed-pane", "ovis:composer-draft:p1", "ovis:next-places"]) {
    store.set(noisy, '"x"');
    globalThis.dispatchEvent(Object.assign(new Event("storage"), { key: noisy }));
  }
  expect(settingsMod.settingsVersion()).toBe(beforeVer);

  // C: Window B writes an older echo to ovis:settings; Window A keeps its pending quickReplies
  store.set("ovis:settings", JSON.stringify({ quickReplies: ["a"], density: "compact" }));
  globalThis.dispatchEvent(Object.assign(new Event("storage"), { key: "ovis:settings" }));
  expect(settingsMod.settingsVersion()).toBeGreaterThan(beforeVer);
  expect(settingsMod.all["quickReplies"]).toEqual(["a", "ab"]);
  expect(settingsMod.all["density"]).toBe("compact");
});

it("60e D, E, F, H: times out requests, keeps alert retry alive, clears 403 block on grant/reconnect, and sends keepalive during in-flight save", async () => {
  // E: rapid two alert edits where first succeeds and second fails -> Retry still works
  pushRegistered = true;
  (globalThis.Notification as { permission: string }).permission = "granted";
  let alertPutCount = 0;
  let alertCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.includes("/v1/alerts")) {
      if (init?.method === "PUT") {
        const n = ++alertCalls;
        if (n === 1) { await delay(10); alertPutCount++; return new Response(null, { status: 204 }); }
        if (n === 2) { await delay(30); return new Response(null, { status: 503 }); }
        alertPutCount++; return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({ key: "" }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;

  settingsMod.set("alertDone", "always", { address: "", watch: true });
  settingsMod.set("alertInput", false, { address: "", watch: true });
  await advance(80);
  expect(syncMod.saveStateNow().failed).not.toBeNull();
  await syncMod.retrySave({ address: "", watch: true });
  expect(alertPutCount).toBe(2);
  expect(syncMod.saveStateNow().failed).toBeNull();

  // F: 403 block clears when watch permission is granted back or PC reconnects
  syncMod.resetSyncForTest();
  let mode: "403" | "500" | "ok" = "403";
  let sawSignal = false;
  let keepalivePuts: Record<string, unknown>[] = [];
  let releaseHold: (() => void) | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.endsWith("/api/preferences")) {
      if (init?.signal instanceof AbortSignal) sawSignal = true;
      if ((init?.method ?? "GET") === "GET") return new Response(JSON.stringify({ revision: 1, settings: {} }), { status: 200 });
      if (init?.keepalive) {
        keepalivePuts.push((JSON.parse(typeof init.body === "string" ? init.body : "{}") as { settings: Record<string, unknown> }).settings);
        return new Response(JSON.stringify({ revision: 2, settings: {} }), { status: 200 });
      }
      if (releaseHold) await new Promise<void>((r) => { const prev = releaseHold!; releaseHold = () => { prev(); r(); }; });
      if (mode === "403") return new Response(JSON.stringify({ error: { code: "read_only" } }), { status: 403 });
      if (mode === "500") return new Response(JSON.stringify({ error: { message: "down" } }), { status: 500 });
      return new Response(JSON.stringify({ revision: 2, settings: (JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { settings: Record<string, unknown> }).settings }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;

  const syncPc = (syncMod as { syncPc?: (pc: { address: string; watch: boolean; connection: string }) => void }).syncPc;
  syncPc?.({ address: "", watch: false, connection: "live" });
  settingsMod.set("theme", "light", { address: "", watch: false });
  await advance(700);
  expect(sawSignal).toBe(true);
  expect(syncMod.saveStateNow().blocked).toBe(true);
  // Permission granted back (watch flips true -> false) clears block
  mode = "ok";
  syncPc?.({ address: "", watch: true, connection: "live" });
  syncPc?.({ address: "", watch: false, connection: "live" });
  expect(syncMod.saveStateNow().blocked).toBe(false);
  settingsMod.set("theme", "light", { address: "", watch: false });
  await advance(700);
  expect(settingsMod.settings.theme).toBe("light");

  // H (pagehide keepalive while save in flight): edit made during in-flight PUT goes out on pagehide
  let unblock!: () => void;
  releaseHold = () => {};
  const holdPromise = new Promise<void>((r) => { unblock = r; });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.endsWith("/api/preferences") && init?.method === "PUT") {
      const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as { settings: Record<string, unknown> };
      if (init.keepalive) { keepalivePuts.push(body.settings); return new Response(JSON.stringify({ revision: 3, settings: body.settings }), { status: 200 }); }
      await holdPromise;
      return new Response(JSON.stringify({ revision: 3, settings: body.settings }), { status: 200 });
    }
    return new Response(JSON.stringify({ revision: 2, settings: {} }), { status: 200 });
  }) as unknown as typeof fetch;

  settingsMod.set("showThinking", true, { address: "", watch: false });
  await advance(650);
  // First PUT is now in flight; edit another shared key and close page
  settingsMod.set("showQuickReplies", true, { address: "", watch: false });
  globalThis.dispatchEvent(new Event("pagehide"));
  expect(keepalivePuts.some((p) => p["showQuickReplies"] === true)).toBe(true);
  unblock();
  await advance(20);
});

/** A PC that keeps what it is told and counts its revisions as the real one does. `before` answers in its place, where it answers at all. */
function pcWith(settings: Record<string, unknown>, before: (method: string, body: { settings: Record<string, unknown>; expected_revision?: number }) => Promise<Response | null> | Response | null = () => null) {
  const pc = { revision: 1, settings, puts: [] as { settings: Record<string, unknown>; expected_revision?: number }[], gets: 0 };
  const doc = (): { revision: number; settings: Record<string, unknown> } => ({ revision: pc.revision, settings: pc.settings });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!reqUrl(input).endsWith("/api/preferences")) return new Response("{}", { status: 200 });
    const method = init?.method ?? "GET", body = JSON.parse(typeof init?.body === "string" ? init.body : '{"settings":{}}') as { settings: Record<string, unknown>; expected_revision?: number };
    if (method === "GET") pc.gets++; else pc.puts.push(body);
    const instead = await before(method, body);
    if (instead) return instead;
    if (method === "GET") return Response.json(doc());
    if (body.expected_revision !== undefined && body.expected_revision !== pc.revision) return Response.json(preferencesConflict(doc()), { status: 409 });
    pc.revision++;
    pc.settings = { ...pc.settings, ...body.settings };
    return Response.json(doc());
  }) as unknown as typeof fetch;
  return pc;
}
const refusal = (): Response => Response.json({ error: { code: "read_only" } }, { status: 403 });
const kept = (key: string): Record<string, unknown> => JSON.parse(store.get(key) ?? "{}") as Record<string, unknown>;

it("puts both themes and both brought themes back when a PC refuses two theme changes at once", async () => {
  const custom = { themes: [{ id: "imp1" }, { id: "imp2" }], dark: "imp1", light: "imp2" }, themes = { darkTheme: "codex", lightTheme: "codex" };
  store.set("ovis:settings", JSON.stringify({ theme: "dark", ...themes }));
  store.set("ovis:themes", JSON.stringify(themes));
  store.set("ovis:custom-themes", JSON.stringify(custom));
  settingsMod.refresh(false);
  pcWith({}, (method) => method === "PUT" ? refusal() : null);
  settingsMod.set("darkTheme", "amber", { address: "", watch: false });
  settingsMod.set("lightTheme", "charcoal", { address: "", watch: false });
  expect(settingsMod.chosen("dark")).toBe("amber");
  await advance(700);
  expect(syncMod.saveStateNow().blocked).toBe(true);
  expect([settingsMod.chosen("dark"), settingsMod.chosen("light")]).toEqual(["codex", "codex"]);
  expect(kept("ovis:themes")).toEqual(themes);
  expect(kept("ovis:custom-themes")).toEqual(custom);
});

it("goes back to what the PC took last, and not to what stood here before that, when it refuses the next change", async () => {
  let puts = 0;
  const pc = pcWith({ quickReplies: ["a"], darkTheme: "codex" }, async (method) => {
    if (method !== "PUT") return null;
    if (++puts > 1) return refusal();
    await delay(150);
    return null;
  });
  store.set("ovis:settings", JSON.stringify({ quickReplies: ["a"], darkTheme: "codex", lightTheme: "codex" }));
  settingsMod.refresh(false);
  settingsMod.said.byPc = { quickReplies: ["a"], darkTheme: "codex" };
  settingsMod.set("quickReplies", ["a", "b"], { address: "", watch: false });
  settingsMod.set("darkTheme", "amber", { address: "", watch: false });
  await advance(650);
  settingsMod.set("quickReplies", ["a", "bb"], { address: "", watch: false });
  settingsMod.set("darkTheme", "charcoal", { address: "", watch: false });
  await advance(900);
  expect(pc.settings["quickReplies"]).toEqual(["a", "b"]);
  expect(settingsMod.all["quickReplies"]).toEqual(["a", "b"]);
  expect(kept("ovis:settings")["quickReplies"]).toEqual(["a", "b"]);
  expect(settingsMod.chosen("dark")).toBe("amber");
});

it("goes on from the replies that the PC has, though another window keeps older ones on this device", async () => {
  const pc = pcWith({ quickReplies: ["alpha"] });
  store.set("ovis:settings", JSON.stringify({ quickReplies: ["alpha"] }));
  settingsMod.refresh(false);
  settingsMod.set("quickReplies", ["hello"], { address: "", watch: false });
  await advance(650);
  expect(pc.settings["quickReplies"]).toEqual(["hello"]);
  // it hears of that only later, and keeps what it was told before
  store.set("ovis:settings", JSON.stringify({ quickReplies: ["alpha"] }));
  globalThis.dispatchEvent(Object.assign(new Event("storage"), { key: "ovis:settings" }));
  expect([settingsMod.all["quickReplies"], chatMod.chatSettings.quickReplies]).toEqual([["hello"], ["hello"]]);
  settingsMod.set("quickReplies", ["hello world"]);
  await advance(650);
  expect(pc.settings["quickReplies"]).toEqual(["hello world"]);
});

it("goes back to the replies that another device has made meanwhile when the PC refuses those of this one", async () => {
  let refuse!: () => void;
  const held = new Promise<void>((go) => { refuse = go; });
  const pc = pcWith({ quickReplies: ["alpha"] }, async (method) => { if (method !== "PUT") return null; await held; return Response.json({ error: { code: "preferences_unwritable", message: "save failed" } }, { status: 500 }); });
  store.set("ovis:settings", JSON.stringify({ quickReplies: ["alpha"] }));
  settingsMod.refresh(false);
  takenMod.take({ quickReplies: ["alpha"] });
  // the settings were open, and have what the PC answered
  syncMod.loadPreferences({ address: "", watch: false });
  await advance(10);
  settingsMod.set("quickReplies", ["mine"], { address: "", watch: false });
  await advance(650);
  pc.settings = { quickReplies: ["alpha", "theirs"] };
  takenMod.take({ quickReplies: ["alpha", "theirs"] });
  expect(settingsMod.all["quickReplies"]).toEqual(["mine"]);
  refuse();
  await advance(50);
  expect([settingsMod.all["quickReplies"], chatMod.chatSettings.quickReplies, syncMod.sharedValue("quickReplies"), kept("ovis:settings")["quickReplies"]]).toEqual(Array(4).fill(["alpha", "theirs"]));
});

it("keeps the reply another device added while the settings of the PC were still on their way here", async () => {
  let release!: () => void;
  const held = new Promise<void>((go) => { release = go; });
  let first = true;
  const pc = pcWith({ quickReplies: ["a"] }, async (method) => { if (method === "GET" && first) { first = false; await held; } return null; });
  store.set("ovis:settings", JSON.stringify({ quickReplies: ["a"] }));
  settingsMod.refresh(false);
  syncMod.loadPreferences({ address: "", watch: false });
  settingsMod.set("quickReplies", ["a", "local"]);
  pc.revision = 2;
  pc.settings = { quickReplies: ["a", "remote"] };
  release();
  await advance(750);
  expect(pc.settings["quickReplies"]).toEqual(["a", "remote", "local"]);
  expect(settingsMod.all["quickReplies"]).toEqual(["a", "remote", "local"]);
});

it("keeps the reply another device added before the first read, which only the save itself makes", async () => {
  const pc = pcWith({ quickReplies: ["a", "remote"] });
  store.set("ovis:settings", JSON.stringify({ quickReplies: ["a"] }));
  settingsMod.refresh(false);
  settingsMod.set("quickReplies", ["a", "local"]);
  await advance(700);
  expect(pc.settings["quickReplies"]).toEqual(["a", "remote", "local"]);
});

it("keeps the reply another device added while a setting of another kind was being saved", async () => {
  const pc = pcWith({ quickReplies: ["a"] }, async (method, { settings }) => {
    if (method === "PUT" && "theme" in settings) await delay(200);
    return null;
  });
  store.set("ovis:settings", JSON.stringify({ quickReplies: ["a"] }));
  settingsMod.refresh(false);
  syncMod.loadPreferences({ address: "", watch: false });
  await advance(20);
  settingsMod.set("theme", "light");
  await advance(650);
  // the answer to that save has the reply of the other device, and this page has not shown it yet
  pc.revision = 2;
  pc.settings = { quickReplies: ["a", "remote"] };
  settingsMod.set("quickReplies", ["a", "local"]);
  await advance(900);
  expect(pc.settings["quickReplies"]).toEqual(["a", "remote", "local"]);
});

it("sends nothing while the PC cannot be read first, says so, and sends it with the revision once it can", async () => {
  let down = true;
  const pc = pcWith({ quickReplies: ["a"] }, (method) => method === "GET" && down ? new Response(null, { status: 503 }) : null);
  store.set("ovis:settings", JSON.stringify({ quickReplies: ["a"] }));
  settingsMod.refresh(false);
  settingsMod.set("quickReplies", ["a", "local"]);
  await advance(700);
  expect(pc.puts).toEqual([]);
  expect(syncMod.saveStateNow().failed).not.toBeNull();
  // closing the page now must not replace a list nobody here has read either
  globalThis.dispatchEvent(new Event("pagehide"));
  await advance(10);
  expect(pc.puts).toEqual([]);
  down = false;
  pc.revision = 7;
  pc.settings = { quickReplies: ["a", "remote"] };
  await syncMod.retrySave({ address: "", watch: false });
  expect(pc.puts.map((put) => put.expected_revision)).toEqual([7]);
  expect(pc.settings["quickReplies"]).toEqual(["a", "remote", "local"]);
  expect(syncMod.saveStateNow().failed).toBeNull();
});

it("sends a reply with the revision it was made from when the page is closed at once", async () => {
  const pc = pcWith({ quickReplies: ["a"] });
  store.set("ovis:settings", JSON.stringify({ quickReplies: ["a"] }));
  settingsMod.refresh(false);
  syncMod.loadPreferences({ address: "", watch: false });
  await advance(20);
  settingsMod.set("quickReplies", ["a", "local"]);
  globalThis.dispatchEvent(new Event("pagehide"));
  await advance(10);
  expect(pc.puts).toMatchObject([{ settings: { quickReplies: ["a", "local"] }, expected_revision: 1 }]);
});

it("shows what the PC took also after another window had written an older value while it was being saved", async () => {
  pcWith({}, async (method) => { if (method === "PUT") await delay(150); return null; });
  settingsMod.set("darkTheme", "amber", { address: "", watch: false });
  settingsMod.set("showThinking", true, { address: "", watch: false });
  await advance(650);
  store.set("ovis:settings", JSON.stringify({ ...kept("ovis:settings"), darkTheme: "codex", showThinking: false }));
  store.set("ovis:themes", JSON.stringify({ darkTheme: "codex" }));
  globalThis.dispatchEvent(Object.assign(new Event("storage"), { key: "ovis:settings" }));
  await advance(250);
  settingsMod.refresh();
  expect(settingsMod.pending.size).toBe(0);
  expect(settingsMod.all["showThinking"]).toBe(true);
  expect(settingsMod.chosen("dark")).toBe("amber");
  expect(kept("ovis:settings")).toMatchObject({ darkTheme: "amber", showThinking: true });
});

it("keeps the size and the wrapping of a terminal for the page where the browser stores nothing, until another window stores them", () => {
  const setItem = localStorage.setItem.bind(localStorage);
  store.set("ovis:terminal-display-mode", '"wrap"');
  localStorage.setItem = () => { throw new Error("QuotaExceededError"); };
  try { termMod.keepSize(17); termMod.keepWrap(false); } finally { localStorage.setItem = setItem; }
  expect(termMod.terminalSettings.size).toBe(17);
  expect(termMod.terminalSettings.wide).toBe("original");
  store.set("ovis:terminal-font-size", JSON.stringify({ value: 11, mirrored: null }));
  store.set("ovis:terminal-display-mode", '"fit"');
  expect(termMod.terminalSettings.size).toBe(11);
  expect(termMod.terminalSettings.wide).toBe("fit");
  store.set("ovis:terminal-font-size", JSON.stringify({ value: null, mirrored: null }));
  expect(termMod.terminalSettings.size).toBe(13);
});

it("gives a terminal the usual size again, at once and on the next page, once somebody puts the defaults back", () => {
  settingsMod.set("terminalFontSize", 17);
  expect(termMod.terminalSettings.size).toBe(17);
  settingsMod.set("terminalFontSize", null);
  expect(termMod.terminalSettings.size).toBe(13);
  settingsMod.refresh();
  expect(termMod.terminalSettings.size).toBe(13);
});

it("gives a terminal on a phone letters of the usual size, unless somebody chose their own", () => {
  const screen = termMod.smallScreen as { matches: boolean };
  settingsMod.set("terminalFontSize", null);
  screen.matches = true;
  try {
    expect(termMod.terminalSettings.size).toBe(13);
    termMod.keepSize(12);
    expect(termMod.terminalSettings.size).toBe(12);
    settingsMod.set("terminalFontSize", null);
    expect(termMod.terminalSettings.size).toBe(13);
  } finally { screen.matches = false; }
});

it("asks a PC that cannot answer for its settings once, however often its list changes, and again after it was away", async () => {
  const pc = pcWith({}, (method) => method === "GET" ? new Response(null, { status: 503 }) : null), live = { address: "", watch: false, connection: "live" };
  for (let i = 0; i < 20; i++) { syncMod.syncPc(live); await advance(2); }
  expect(pc.gets).toBe(1);
  syncMod.syncPc({ ...live, connection: "lost" });
  syncMod.syncPc(live);
  expect(pc.gets).toBe(2);
});

const LIVE = { address: "", watch: false, connection: "live" }, down = (): Response => Response.json({ error: { message: "down" } }, { status: 500 });

it("never saves a permission that was not saved by itself, whatever else is changed and however often the PC comes back, until somebody tries it again", async () => {
  let fails = true;
  const pc = pcWith({ claudeLaunchMode: "default" }, (method) => method === "PUT" && fails ? down() : null);
  syncMod.syncPc(LIVE);
  await advance(20);
  settingsMod.set("claudeLaunchMode", "bypassPermissions", LIVE);
  await advance(700);
  expect(syncMod.saveStateNow().failed).toBe("down");
  fails = false;
  for (let i = 0; i < 2; i++) { syncMod.syncPc({ ...LIVE, connection: "lost" }); syncMod.syncPc(LIVE); await advance(20); }
  expect(pc.settings["claudeLaunchMode"]).toBe("default");
  expect([syncMod.sharedValue("claudeLaunchMode"), syncMod.saveStateNow().failed]).toEqual(["default", "down"]);
  await syncMod.retrySave(LIVE);
  expect(pc.settings["claudeLaunchMode"]).toBe("bypassPermissions");
  expect([syncMod.sharedValue("claudeLaunchMode"), syncMod.saveStateNow().failed]).toEqual(["bypassPermissions", null]);
});

it("keeps a permission on this device, where its other windows and its next page find it, only once the PC has it", async () => {
  store.set("ovis:settings", JSON.stringify({ claudeLaunchMode: "plan", darkTheme: "codex", lightTheme: "codex" }));
  settingsMod.refresh(false);
  let answer!: () => void;
  const answered = new Promise<void>((r) => { answer = r; });
  pcWith({ claudeLaunchMode: "plan" }, async (method) => { if (method === "PUT") await answered; return null; });
  settingsMod.set("claudeLaunchMode", "bypassPermissions", LIVE);
  settingsMod.set("agentPermissions", { agy: "on" }, LIVE);
  settingsMod.set("showThinking", true, LIVE);
  expect([syncMod.sharedValue("claudeLaunchMode"), syncMod.sharedValue("agentPermissions")]).toEqual(["bypassPermissions", { agy: "on" }]);
  await advance(700);
  expect(kept("ovis:settings")).toMatchObject({ claudeLaunchMode: "plan", showThinking: true });
  expect("agentPermissions" in kept("ovis:settings")).toBe(false);
  // what another window keeps meanwhile takes nothing of it away here
  globalThis.dispatchEvent(Object.assign(new Event("storage"), { key: "ovis:settings" }));
  expect(syncMod.sharedValue("claudeLaunchMode")).toBe("bypassPermissions");
  answer();
  await advance(20);
  expect(kept("ovis:settings")).toMatchObject({ claudeLaunchMode: "bypassPermissions", agentPermissions: { agy: "on" } });
});

it("tries only what was chosen here again, and leaves what another device made stricter since", async () => {
  let fails = true;
  const pc = pcWith({ agentPermissions: { agy: "on" }, quickReplies: ["a"] }, (method) => method === "PUT" && fails ? down() : null);
  store.set("ovis:settings", JSON.stringify({ quickReplies: ["a"] }));
  settingsMod.refresh(false);
  syncMod.loadPreferences(LIVE);
  await advance(20);
  settingsMod.set("agentPermissions", { agy: "on", grok: "plan" }, LIVE);
  settingsMod.set("quickReplies", ["a", "mine"], LIVE);
  await advance(700);
  expect(syncMod.saveStateNow().failed).toBe("down");
  fails = false;
  settingsMod.set("showThinking", true, LIVE);
  await advance(700);
  expect(pc.settings["showThinking"]).toBe(true);
  pc.revision++;
  pc.settings = { ...pc.settings, agentPermissions: {}, quickReplies: ["b"] };
  await syncMod.retrySave(LIVE);
  expect(pc.settings["agentPermissions"]).toEqual({ grok: "plan" });
  expect(pc.settings["quickReplies"]).toEqual(["b", "mine"]);
  expect(syncMod.saveStateNow().failed).toBeNull();
});

it("shows what the PC has where it saved a change and only its answer was lost", async () => {
  const pc = pcWith({ piApprovals: true, agentPermissions: {} }, (method, body) => {
    if (method === "GET") return null;
    pc.revision++; pc.settings = { ...pc.settings, ...body.settings };
    return new Response(null, { status: 504 });
  });
  syncMod.loadPreferences(LIVE);
  await advance(20);
  settingsMod.set("piApprovals", false, LIVE);
  settingsMod.set("agentPermissions", { agy: "on" }, LIVE);
  await advance(700);
  expect([syncMod.sharedValue("piApprovals"), syncMod.sharedValue("agentPermissions")]).toEqual([false, { agy: "on" }]);
  expect(syncMod.saveStateNow()).toMatchObject({ failed: null, saving: false });
  expect(kept("ovis:settings")).toMatchObject({ piApprovals: false, agentPermissions: { agy: "on" } });
  expect(pc.puts).toHaveLength(1);
});

it("sends what was chosen while another change was being refused", async () => {
  let puts = 0;
  const pc = pcWith({}, async (method) => { if (method !== "PUT" || puts++ > 0) return null; await delay(700); return down(); });
  settingsMod.set("claudeLaunchMode", "bypassPermissions", LIVE);
  await advance(620);
  settingsMod.set("codexLaunchMode", "readOnly", LIVE);
  await advance(900);
  expect(pc.settings).toEqual({ codexLaunchMode: "readOnly" });
  expect(syncMod.saveStateNow()).toMatchObject({ failed: "down", saving: false });
});

it.each([["says that a change was not saved whose save the line lost", ["dark"], "light", "Load failed"], ["sends a change that was chosen again after the line lost its save", ["dark", "light", "dark"], "dark", null]] as const)("%s, once the page had its time to go", async (_, chosen, has, failed) => {
  let puts = 0;
  const pc = pcWith({ theme: "light" }, (method) => { if (method === "PUT" && puts++ === 0) throw new TypeError("Load failed"); return null; });
  settingsMod.said.byPc = { theme: "light" };
  settingsMod.set("theme", chosen[0], LIVE);
  await advance(700);
  for (const theme of chosen.slice(1)) settingsMod.set("theme", theme, LIVE);
  expect([pc.puts.length, syncMod.sharedValue("theme"), syncMod.saveStateNow()]).toMatchObject([1, "dark", { failed: null, saving: true }]);
  await advance(3_000);
  expect([pc.settings["theme"], syncMod.sharedValue("theme"), syncMod.saveStateNow()]).toMatchObject([has, has, { failed, saving: false }]);
});

it("gives up a save of themes that somebody brought along once where the PC cannot be read", async () => {
  store.set("ovis:custom-themes", JSON.stringify({ themes: [{ id: "imp1" }], dark: "imp1", light: null }));
  const pc = pcWith({}, () => down());
  settingsMod.set("darkTheme", "amber", LIVE);
  await advance(700);
  expect([syncMod.saveStateNow().failed, pc.puts.length, settingsMod.pending.size]).toEqual(["down", 0, 0]);
  expect(pc.gets).toBeLessThan(4);
});

it.each([["was refused", { claudeLaunchMode: "plan" }, true], ["was taken", { claudeLaunchMode: "bypassPermissions" }, false]] as const)("does not send a permission again once somebody comes back to the page it was sent from as that was left, and says so where it %s", async (_, now, failed) => {
  store.set("ovis:settings", JSON.stringify({ claudeLaunchMode: "default", darkTheme: "codex", lightTheme: "codex" }));
  settingsMod.refresh(false);
  const pc = pcWith({ claudeLaunchMode: "default" }, (method) => method === "PUT" ? down() : null);
  settingsMod.set("claudeLaunchMode", "bypassPermissions", LIVE);
  globalThis.dispatchEvent(new Event("pagehide"));
  await advance(10);
  expect(pc.puts).toHaveLength(1);
  // hours later: another device has chosen since, or the PC took it
  pc.settings = now;
  globalThis.dispatchEvent(new Event("pageshow"));
  await advance(700);
  expect(pc.puts).toHaveLength(1);
  expect([syncMod.sharedValue("claudeLaunchMode"), syncMod.saveStateNow().failed !== null, settingsMod.pending.size]).toEqual([now.claudeLaunchMode, failed, 0]);
  expect(kept("ovis:settings")["claudeLaunchMode"]).not.toBe(failed ? "bypassPermissions" : "default");
});

it("tells the page of the way of typing that the button of a terminal was pressed for", () => {
  let heard = 0;
  const stop = settingsMod.subscribeSettings(() => { heard++; });
  termMod.keepLine(true);
  stop();
  expect([termMod.terminalSettings.line, heard]).toEqual([true, 1]);
});


it("73: rolls back failed permission/model saves so they never look saved, supports Discard and Retry, and never piggybacks failed edits", async () => {
  let fail = true;
  const puts: Record<string, unknown>[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (!url.endsWith("/api/preferences")) return new Response("{}", { status: 200 });
    if ((init?.method ?? "GET") === "GET") return new Response(JSON.stringify({ revision: 1, settings: { claudeLaunchMode: "default" } }), { status: 200 });
    const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { settings: Record<string, unknown> };
    puts.push(body.settings);
    if (fail) return new Response(JSON.stringify({ error: { message: "disk full" } }), { status: 500 });
    return new Response(JSON.stringify({ revision: 2, settings: { claudeLaunchMode: "default", ...body.settings } }), { status: 200 });
  }) as unknown as typeof fetch;

  syncMod.loadPreferences({ address: "", watch: false }, true);
  await advance(20);
  settingsMod.set("claudeLaunchMode", "bypassPermissions", { address: "", watch: false });
  await advance(700);
  // Failed save immediately rolled back — neither sharedValue nor localStorage looks saved
  expect(syncMod.sharedValue("claudeLaunchMode")).toBe("default");
  expect(JSON.parse(store.get("ovis:settings") ?? "{}")["claudeLaunchMode"]).toBeUndefined();
  expect(syncMod.saveStateNow().failed).toBe("disk full");

  // Unrelated edit while previous permission save failed must NOT piggyback bypassPermissions
  fail = false;
  settingsMod.set("agentLocks", true, { address: "", watch: false });
  await advance(700);
  expect(puts.at(-1)).toEqual({ agentLocks: true });
  expect(syncMod.sharedValue("claudeLaunchMode")).toBe("default");

  // Explicit Retry sends the failed batch and commits only on 200
  await syncMod.retrySave({ address: "", watch: false });
  expect(puts.at(-1)).toEqual({ claudeLaunchMode: "bypassPermissions" });
  expect(syncMod.sharedValue("claudeLaunchMode")).toBe("bypassPermissions");
  expect(syncMod.saveStateNow().failed).toBeNull();

  // Discard clears a failed save and keeps confirmed value
  fail = true;
  settingsMod.set("codexLaunchMode", "fullAccess", { address: "", watch: false });
  await advance(700);
  expect(syncMod.sharedValue("codexLaunchMode")).toBeUndefined();
  expect(syncMod.saveStateNow().failed).toBe("disk full");
  syncMod.discardFailed();
  expect(syncMod.saveStateNow().failed).toBeNull();
  fail = false;
  await syncMod.retrySave({ address: "", watch: false });
  expect(puts.at(-1)).toEqual({ codexLaunchMode: "fullAccess" }); // no new PUT after discard
});

it("73: merges 409 conflicts on agentPermissions and agentModels while preserving unknown values and keys", async () => {
  let rev = 1;
  let serverSettings: Record<string, unknown> = {
    claudeLaunchMode: "futureMode",
    agentPermissions: { agy: "strict", futureAgent: "keep-me" },
    agentModels: { agy: { model: "gemini-next", effort: "turbo" }, futureAgent: { model: "x-1", effort: "" } },
  };
  let bumped = false;
  const puts: { settings: Record<string, unknown>; expected_revision?: number }[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (!url.endsWith("/api/preferences")) return new Response("{}", { status: 200 });
    if ((init?.method ?? "GET") === "GET") return new Response(JSON.stringify({ revision: rev, settings: serverSettings }), { status: 200 });
    const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { settings: Record<string, unknown>; expected_revision?: number };
    puts.push(body);
    if (!bumped && body.expected_revision === 1) {
      bumped = true;
      rev = 2;
      serverSettings = {
        ...serverSettings,
        agentPermissions: { ...(serverSettings["agentPermissions"] as Record<string, unknown>), omp: "write" },
        agentModels: { ...(serverSettings["agentModels"] as Record<string, unknown>), omp: { model: "omp-pro", effort: "" } },
      };
      return new Response(JSON.stringify(preferencesConflict({ revision: rev, settings: serverSettings })), { status: 409 });
    }
    rev++;
    serverSettings = { ...serverSettings, ...body.settings };
    return new Response(JSON.stringify({ revision: rev, settings: serverSettings }), { status: 200 });
  }) as unknown as typeof fetch;

  syncMod.loadPreferences({ address: "", watch: false }, true);
  await advance(20);
  expect(syncMod.sharedValue("claudeLaunchMode")).toBe("futureMode");
  const basePerms = syncMod.sharedValue("agentPermissions") as Record<string, unknown>;
  const baseModels = syncMod.sharedValue("agentModels") as Record<string, unknown>;

  settingsMod.set("agentPermissions", { ...basePerms, opencode: "on" }, { address: "", watch: false });
  settingsMod.set("agentModels", { ...baseModels, pi: { model: "pi-1", effort: "" } }, { address: "", watch: false });
  await advance(750);

  expect(puts[0]!.expected_revision).toBe(1);
  expect(puts[1]!.expected_revision).toBe(2);
  expect(serverSettings["claudeLaunchMode"]).toBe("futureMode");
  expect(serverSettings["agentPermissions"]).toEqual({ agy: "strict", futureAgent: "keep-me", omp: "write", opencode: "on" });
  expect(serverSettings["agentModels"]).toEqual({ agy: { model: "gemini-next", effort: "turbo" }, futureAgent: { model: "x-1", effort: "" }, omp: { model: "omp-pro", effort: "" }, pi: { model: "pi-1", effort: "" } });
});

it("73: mirrors usageSort/usageSource to legacy storage, clears local next-usage override, and rolls back on failure", async () => {
  store.set("ovis:next-usage", JSON.stringify({ count: "used", sort: "used", source: "*" }));
  let fail = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!reqUrl(input).endsWith("/api/preferences")) return new Response("{}", { status: 200 });
    if ((init?.method ?? "GET") === "GET") return new Response(JSON.stringify({ revision: 1, settings: { usageSort: "manual" } }), { status: 200 });
    if (fail) return new Response(JSON.stringify({ error: { message: "err" } }), { status: 500 });
    const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { settings: Record<string, unknown> };
    return new Response(JSON.stringify({ revision: 2, settings: body.settings }), { status: 200 });
  }) as unknown as typeof fetch;

  settingsMod.set("usageSort", "remaining", { address: "", watch: false });
  await advance(700);
  expect(store.get("ovis:usage-sort")).toBe('"remaining"');
  expect(JSON.parse(store.get("ovis:next-usage") ?? "{}")["sort"]).toBeUndefined();

  fail = true;
  settingsMod.set("usageSource", "mini", { address: "", watch: false });
  await advance(700);
  expect(store.get("ovis:usage-source")).toBeUndefined();
  expect(syncMod.sharedValue("usageSource")).toBeUndefined();
});

it("keeps what another device added to a map of the agents while another setting was being saved, and before the first read", async () => {
  const pc = pcWith({ agentPermissions: { agy: "strict" } }, async (method, { settings }) => { if (method === "PUT" && "theme" in settings) await delay(200); return null; });
  syncMod.loadPreferences({ address: "", watch: false }, true);
  await advance(20);
  settingsMod.set("theme", "light", { address: "", watch: false });
  await advance(650);
  const shown = syncMod.sharedValue("agentPermissions") as Record<string, unknown>;
  pc.revision = 2;
  pc.settings = { agentPermissions: { agy: "strict", omp: "write" } };
  settingsMod.set("agentPermissions", { ...shown, pi: "on" }, { address: "", watch: false });
  await advance(900);
  expect(pc.settings["agentPermissions"]).toEqual({ agy: "strict", omp: "write", pi: "on" });
});

it("puts every choice of the limits back that this device had for itself when two are refused at once", async () => {
  store.set("ovis:next-usage", JSON.stringify({ count: "used", sort: "used", source: "*" }));
  pcWith({}, (method) => method === "PUT" ? refusal() : null);
  settingsMod.set("usageCount", "left", { address: "", watch: false });
  settingsMod.set("usageSort", "remaining", { address: "", watch: false });
  await advance(700);
  expect(kept("ovis:next-usage")).toEqual({ count: "used", sort: "used", source: "*" });
  expect(store.get("ovis:usage-sort")).toBeUndefined();
});

it("goes by the PC alone for what an agent may do without asking, and by this device's own only where that lets it do less", async () => {
  const keep = (all: Record<string, unknown>): void => { store.set("ovis:settings", JSON.stringify(all)); settingsMod.refresh(false); };
  const ASKED = ["claudeLaunchMode", "codexLaunchMode", "piApprovals", "agentPermissions"] as const, own = { address: "", watch: false };
  keep({ claudeLaunchMode: "bypassPermissions", codexLaunchMode: "fullAccess", piApprovals: false, agentPermissions: { omp: "yolo", grok: "always-ask" }, claudeLaunchModel: "opus[1m]", restoreLostScreen: false });
  expect(startsWith("claude", {}, undefined)).toEqual({ permission: "", model: "opus[1m]", effort: "" });
  expect([startsWith("codex", {}, {}).permission, startsWith("omp", {}, {}).permission, startsWith("grok", {}, {}).permission]).toEqual(["", "", "always-ask"]);
  // the PC it runs on may be told more, but not by this device's word
  expect([startsWith("claude", {}, { claudeLaunchMode: "auto" }).permission, startsWith("claude", { claudeLaunchMode: "bypassPermissions" }, {}).permission]).toEqual(["auto", "bypassPermissions"]);
  keep({ claudeLaunchMode: "plan", codexLaunchMode: "readOnly", claudeLaunchModel: "opus[1m]" });
  expect([startsWith("claude", {}, { claudeLaunchMode: "bypassPermissions" }).permission, startsWith("codex", undefined, undefined).permission]).toEqual(["plan", "readOnly"]);
  // where the PC lets it do all, whatever else was chosen on this device lets it do less
  keep({ agentPermissions: { muse: "on-request", gemini: "auto_edit", devin: "dangerous" } });
  expect(["muse", "gemini", "devin"].map((agent) => startsWith(agent, {}, { agentPermissions: { muse: "never", gemini: "yolo", devin: "auto" } }).permission)).toEqual(["on-request", "auto_edit", "auto"]);
  expect(startsWith("muse", {}, { agentPermissions: { muse: "untrusted" } }).permission).toBe("untrusted");

  keep({ claudeLaunchMode: "bypassPermissions", codexLaunchMode: "fullAccess", piApprovals: false, agentPermissions: { omp: "yolo" }, claudeLaunchModel: "opus[1m]", restoreLostScreen: false });
  const pc = pcWith({ agentPermissions: { agy: "strict" } });
  syncMod.loadPreferences(own, true);
  await advance(20);
  expect(ASKED.map((key) => syncMod.sharedValue(key))).toEqual([undefined, undefined, undefined, { agy: "strict" }]);
  expect([syncMod.sharedValue("restoreLostScreen"), syncMod.sharedValue("claudeLaunchModel")]).toEqual([undefined, "opus[1m]"]);
  // what this device kept goes nowhere along with a change of another agent, and stays here for today's client
  settingsMod.set("agentPermissions", { ...syncMod.sharedValue("agentPermissions") as Record<string, unknown>, grok: "always-ask" }, own);
  await advance(700);
  expect(pc.settings).toEqual({ agentPermissions: { agy: "strict", grok: "always-ask" } });
  expect(kept("ovis:settings")["claudeLaunchMode"]).toBe("bypassPermissions");

  // the same once only the list of the PCs told it
  syncMod.resetSyncForTest();
  expect(syncMod.isHeard("claudeLaunchMode")).toBe(false);
  takenMod.take({ codexLaunchMode: "auto" });
  expect([syncMod.isHeard("claudeLaunchMode"), syncMod.isHeard("restoreLostScreen")]).toEqual([true, false]);
  expect(ASKED.slice(0, 3).map((key) => syncMod.sharedValue(key))).toEqual([undefined, "auto", undefined]);
});

it("asks the PC whether this device may change settings again once it was refused that, and takes no other refusal for one", async () => {
  const own = { address: "", watch: false }, health = { role: "watch", asked: 0 };
  let why = "read_only";
  const pc = pcWith({}, (method) => method === "PUT" && why ? Response.json({ error: { code: why, message: "not this way" } }, { status: 403 }) : null), rest = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!reqUrl(input).startsWith("/api/health")) return rest(input, init);
    health.asked++;
    return Response.json({ auth: { authenticated: true, role: health.role } });
  }) as unknown as typeof fetch;
  syncMod.syncPc({ ...own, connection: "live" });
  settingsMod.set("theme", "light", own);
  await advance(700);
  expect(syncMod.saveStateNow().blocked).toBe(true);
  await syncMod.askAgain();
  expect([syncMod.saveStateNow().blocked, health.asked]).toEqual([true, 1]);
  health.role = "drive"; why = "";
  await syncMod.askAgain();
  expect([syncMod.saveStateNow().blocked, health.asked]).toEqual([false, 2]);
  // nothing that was refused is saved by itself later
  await advance(700);
  expect(pc.settings).toEqual({});
  settingsMod.set("theme", "light", own);
  await advance(700);
  expect(pc.settings).toEqual({ theme: "light" });

  why = "cross_site";
  settingsMod.set("theme", "dark", own);
  await advance(700);
  expect(syncMod.saveStateNow()).toMatchObject({ blocked: false, failed: "not this way" });
  why = "";
  await syncMod.retrySave(own);
  expect([pc.settings, syncMod.saveStateNow().failed]).toEqual([{ theme: "dark" }, null]);
});

it("does not take back what was saved here when an answer comes that the PC gave before that", async () => {
  let answer!: () => void, gets = 0;
  const late = new Promise<void>((done) => { answer = done; }), own = { address: "", watch: false };
  pcWith({ claudeLaunchMode: "auto" }, async (method) => { if (method === "PUT" || ++gets > 1) return null; await late; return Response.json({ revision: 1, settings: { claudeLaunchMode: "auto" } }); });
  syncMod.loadPreferences(own, true);
  settingsMod.set("claudeLaunchMode", "plan", own);
  await advance(700);
  expect(syncMod.sharedValue("claudeLaunchMode")).toBe("plan");
  answer();
  await advance(20);
  expect(syncMod.sharedValue("claudeLaunchMode")).toBe("plan");
});

it("has the limits beside the list go by what the PC says of them, but for what was chosen there for this device alone", async () => {
  store.set("ovis:settings", JSON.stringify({ usageCount: "left", usageGlance: "session" }));
  settingsMod.refresh(false);
  pcWith({ usageCount: "used", usageGlance: "week", usageSort: "remaining", usageSource: "mini" });
  syncMod.loadPreferences({ address: "", watch: false }, true);
  await advance(20);
  expect([choice(), glanceAt()]).toEqual([{ count: "used", sort: "remaining", source: "mini" }, "week"]);
  choose({ sort: "used" });
  syncMod.loadPreferences({ address: "", watch: false }, true);
  await advance(20);
  expect(choice()).toEqual({ count: "used", sort: "used", source: "mini" });
});

it("keeps a map that is being saved once more whole when something else of it is changed meanwhile", async () => {
  const own = { address: "", watch: false };
  let puts = 0;
  const pc = pcWith({ agentPermissions: { agy: "strict" } }, async (method) => {
    if (method !== "PUT") return null;
    if (++puts === 1) return Response.json({ error: { message: "down" } }, { status: 500 });
    if (puts === 2) await delay(200);
    return null;
  }), of = (): Record<string, unknown> => syncMod.sharedValue("agentPermissions") as Record<string, unknown>;
  syncMod.loadPreferences(own, true);
  await advance(20);
  settingsMod.set("agentPermissions", { ...of(), pi: "on" }, own);
  await advance(700);
  expect(syncMod.saveStateNow().failed).toBe("down");
  const again = syncMod.retrySave(own);
  await advance(50);
  settingsMod.set("agentPermissions", { ...of(), omp: "write" }, own);
  await advance(900);
  await again;
  expect(pc.settings["agentPermissions"]).toEqual({ agy: "strict", pi: "on", omp: "write" });
});

it("holds a choice about the limits until the page is closed where the browser stores nothing", () => {
  const setItem = localStorage.setItem.bind(localStorage);
  store.set("ovis:next-usage", JSON.stringify({ sort: "remaining" }));
  localStorage.setItem = () => { throw new DOMException("full", "QuotaExceededError"); };
  try {
    choose({ count: "used" });
    choose({ source: "mini" });
    expect(choice()).toEqual({ count: "used", sort: "remaining", source: "mini" });
    // another window could store one after all: that is the newest
    store.set("ovis:next-usage", JSON.stringify({ sort: "used" }));
    expect(choice()).toMatchObject({ count: "left", sort: "used" });
  } finally { localStorage.setItem = setItem; }
});

const seeds = (ground: string, text: string): Record<string, string> => Object.fromEntries("0123456789ABCDEF".split("").map((digit) => [`base0${digit}`, digit === "0" ? ground : digit < "8" && digit > "0" ? text : "#cc8855"]));
const themeOf = async (name: string, ground = "#101418", text = "#e0e4e8") => {
  const result = await brought.read(new File([JSON.stringify({ name, dark: seeds(ground, text) })], "theme.json"), {});
  if ("error" in result) throw new Error(result.error);
  return result.theme;
};
const told = (custom: Record<string, unknown>) => ({ customThemes: { dark: custom["dark"], light: custom["light"] } });

it("brings a theme along to those another device brought meanwhile, and keeps it here as today's client does", async () => {
  const mine = await themeOf("Mine"), theirs = await themeOf("Theirs", "#201010");
  const pc = pcWith({ customThemes: { themes: [], dark: null, light: null } });
  syncMod.loadPreferences(LIVE);
  await advance(20);
  pc.revision = 2;
  pc.settings = { customThemes: { themes: [theirs], dark: theirs.id, light: null } };
  syncMod.editThemes(brought.bring(mine), LIVE);
  await advance(20);
  // here at once, as far as this device knows them
  expect(kept("ovis:custom-themes")).toEqual({ themes: [mine], dark: mine.id, light: null });
  expect(kept("ovis:custom-theme-rows")).toMatchObject({ dark: { id: `custom:${mine.id}`, mode: "dark" } });
  await advance(700);
  expect(pc.puts.map(({ expected_revision }) => expected_revision)).toEqual([1, 2]);
  const both = { themes: [theirs, mine], dark: mine.id, light: null };
  expect(pc.settings["customThemes"]).toEqual(both);
  expect(kept("ovis:custom-themes")).toEqual(both);
  expect([settingsMod.pending.size, syncMod.saveStateNow().failed]).toEqual([0, null]);
});

it("shows the themes the PC has where it did not take one, until somebody tries it again", async () => {
  const mine = await themeOf("Mine"), before = await themeOf("Before", "#201010"), there = { themes: [before], dark: before.id, light: null };
  let fails = true;
  const pc = pcWith({ customThemes: there }, (method) => method === "PUT" && fails ? down() : null);
  store.set("ovis:custom-themes", JSON.stringify(there));
  syncMod.loadPreferences(LIVE);
  await advance(20);
  syncMod.editThemes(brought.bring(mine), LIVE);
  await advance(20);
  expect(kept("ovis:custom-themes")["dark"]).toBe(mine.id);
  await advance(700);
  expect([syncMod.saveStateNow().failed, settingsMod.pending.size]).toEqual(["down", 0]);
  expect(kept("ovis:custom-themes")).toEqual(there);
  expect(syncMod.themesNow()).toEqual(there);
  fails = false;
  await syncMod.retrySave(LIVE);
  await advance(20);
  expect(pc.settings["customThemes"]).toEqual({ themes: [before, mine], dark: mine.id, light: null });
  expect(kept("ovis:custom-themes")["dark"]).toBe(mine.id);
  expect(syncMod.saveStateNow().failed).toBeNull();
});

it("goes by the last that was chosen for a side, one of ours or a brought one, and takes a theme away everywhere", async () => {
  const one = await themeOf("One"), other = await themeOf("Other", "#201010"), there = { themes: [one, other], dark: null, light: null };
  const pc = pcWith({ customThemes: there });
  syncMod.loadPreferences(LIVE);
  await advance(20);
  const [first, second] = brought.ownThemes(there);
  syncMod.editThemes(first!.choose("dark"), LIVE);
  settingsMod.set("darkTheme", "amber", LIVE);
  syncMod.editThemes(second!.choose("dark"), LIVE);
  await advance(720);
  expect(pc.settings).toMatchObject({ darkTheme: "amber", customThemes: { ...there, dark: other.id } });
  syncMod.editThemes(second!.away, LIVE);
  await advance(720);
  expect(pc.settings["customThemes"]).toEqual({ themes: [one], dark: null, light: null });
  expect(kept("ovis:custom-themes")).toEqual({ themes: [one], dark: null, light: null });
  expect(store.has("ovis:custom-theme-rows")).toBe(false);
});

it("fetches a theme the PC tells of that this device has never had, once", async () => {
  const theme = await themeOf("Brought"), custom = { themes: [theme], dark: theme.id, light: null }, pc = pcWith({ customThemes: custom });
  takenMod.take(told(custom));
  await advance(30);
  expect(kept("ovis:custom-themes")).toEqual(custom);
  expect(kept("ovis:custom-theme-rows")).toMatchObject({ dark: { id: `custom:${theme.id}` } });
  takenMod.take(told(custom));
  await advance(30);
  expect(pc.gets).toBe(1);
});

it("asks again for a theme after the PC did not answer, and once it was taken away and brought anew", async () => {
  const theme = await themeOf("Brought"), custom = { themes: [theme], dark: theme.id, light: null }, none = { themes: [], dark: null, light: null };
  let fails = true;
  const pc = pcWith({ customThemes: custom }, () => fails ? down() : null);
  takenMod.take(told(custom));
  await advance(30);
  expect([pc.gets, store.has("ovis:custom-theme-rows")]).toEqual([1, false]);
  fails = false;
  takenMod.take(told(custom));
  await advance(30);
  expect(kept("ovis:custom-themes")).toEqual(custom);
  brought.keep(none);
  takenMod.take(told(none));
  takenMod.take(told(custom));
  await advance(30);
  expect([pc.gets, kept("ovis:custom-themes")]).toEqual([3, custom]);
});

it("asks again for a theme whose answer came while something was being saved, or did not have it yet", async () => {
  const theme = await themeOf("Brought"), custom = { themes: [theme], dark: theme.id, light: null };
  for (const why of ["being saved", "not there yet"]) {
    store.clear(); settingsMod.refresh(false);
    let early = true;
    const pc = pcWith({ customThemes: custom }, () => {
      if (!early) return null;
      early = false;
      if (why === "being saved") { settingsMod.pending.add("customThemes"); return null; }
      return Response.json({ revision: 1, settings: { customThemes: { themes: [], dark: null, light: null } } });
    });
    try {
      takenMod.take(told(custom));
      await advance(30);
      expect([pc.gets, store.has("ovis:custom-theme-rows")]).toEqual([1, false]);
      settingsMod.pending.clear();
      await advance(30_000);
      expect([pc.gets, kept("ovis:custom-themes")]).toEqual([2, custom]);
    } finally { settingsMod.pending.clear(); }
  }
});

it("does not put the answer to an earlier question over a theme that was brought meanwhile", async () => {
  const theirs = await themeOf("Theirs", "#201010"), mine = await themeOf("Mine"), before = { themes: [theirs], dark: theirs.id, light: null };
  let answer = (): void => {};
  const late = new Promise<void>((resolve) => { answer = resolve; });
  let gets = 0;
  const pc = pcWith({ customThemes: before }, async (method) => { if (method === "PUT" || ++gets > 1) return null; await late; return Response.json({ revision: 1, settings: { customThemes: before } }); });
  takenMod.take(told(before));
  await advance(20);
  syncMod.editThemes(brought.bring(mine), LIVE);
  await advance(700);
  const both = { themes: [theirs, mine], dark: mine.id, light: null };
  expect([pc.settings["customThemes"], settingsMod.pending.size]).toEqual([both, 0]);
  answer();
  await advance(30);
  expect(kept("ovis:custom-themes")).toEqual(both);
  expect(kept("ovis:custom-theme-rows")).toMatchObject({ dark: { id: `custom:${mine.id}` } });
});

it("says that a theme was refused where another device took the last room, and leaves nothing of it to be tried again", async () => {
  const themes = await Promise.all(Array.from({ length: 12 }, (_, i) => themeOf(`Theme ${i}`))), mine = await themeOf("Mine"), full = { themes, dark: null, light: null };
  let refused = 0, fails = false;
  const pc = pcWith({ customThemes: { ...full, themes: themes.slice(1) } }, (method) => method === "PUT" && fails ? down() : null), fill = (): void => { pc.revision++; pc.settings = { customThemes: full }; };
  const bringMine = (): boolean => syncMod.editThemes({ ...brought.bring(mine), refused: () => { refused++; } }, LIVE);
  syncMod.loadPreferences(LIVE);
  await advance(20);
  fill();
  expect(bringMine()).toBe(true);
  await advance(700);
  expect([refused, pc.settings["customThemes"], kept("ovis:custom-themes")]).toEqual([1, full, full]);
  expect([settingsMod.pending.size, syncMod.saveStateNow().failed]).toEqual([0, null]);
  // the same where it was only full by the time somebody tried it again
  pc.revision++; pc.settings = { customThemes: { ...full, themes: themes.slice(1) } };
  syncMod.loadPreferences(LIVE, true);
  await advance(20);
  fails = true;
  bringMine();
  await advance(700);
  expect([refused, syncMod.saveStateNow().failed]).toEqual([1, "down"]);
  fails = false; fill();
  await syncMod.retrySave(LIVE);
  await advance(20);
  expect([refused, pc.settings["customThemes"], kept("ovis:custom-themes")]).toEqual([2, full, full]);
  expect([settingsMod.pending.size, syncMod.saveStateNow().failed]).toEqual([0, null]);
});

it("only adds a theme that is tried again after something else was chosen, and takes none on a device that watches", async () => {
  const mine = await themeOf("Mine"), other = await themeOf("Other", "#201010"), none = { themes: [], dark: null, light: null };
  for (const since of ["one of ours", "a brought one"]) {
    syncMod.resetSyncForTest(); store.clear(); settingsMod.refresh(false);
    let fails = true;
    const pc = pcWith({ customThemes: none }, (method) => method === "PUT" && fails ? down() : null);
    syncMod.loadPreferences(LIVE);
    await advance(20);
    syncMod.editThemes(brought.bring(mine), LIVE);
    await advance(700);
    expect(syncMod.saveStateNow().failed).toBe("down");
    fails = false;
    if (since === "one of ours") settingsMod.set("darkTheme", "amber", LIVE); else syncMod.editThemes(brought.bring(other), LIVE);
    await advance(700);
    await syncMod.retrySave(LIVE);
    await advance(20);
    expect(pc.settings["customThemes"]).toEqual(since === "one of ours" ? { ...none, themes: [mine] } : { themes: [other, mine], dark: other.id, light: null });
  }
  expect(syncMod.editThemes(brought.bring(mine), { address: "", watch: true })).toBe(false);
});

it("says why a file brings no theme, and that there is no more room", async () => {
  const read = async (text: string, themes: unknown = {}): Promise<unknown> => { const result = await brought.read(new File([text], "Night.yaml"), themes); return "error" in result ? [result.error, result.what] : result.theme.name; };
  expect(await read("base00: '101418'\nbase05: 'e0e4e8'")).toBe("Night");
  expect(await read("base00: 101418\nbase05: green")).toEqual(["bad-color", "base05"]);
  expect(await read("{ name: 1 }")).toEqual(["not-json", undefined]);
  expect(await read("hello")).toEqual(["not-a-theme", undefined]);
  expect(await read("x".repeat(70_000))).toEqual(["too-large", undefined]);
  const themes = await Promise.all(Array.from({ length: 12 }, (_, i) => themeOf(`Theme ${i}`)));
  expect(await read("base00: '101418'\nbase05: 'e0e4e8'", { themes, dark: null, light: null })).toEqual(["full", 12]);
});

it("draws the signs of the Herdr app for whoever chose none, and leaves every choice as it is", () => {
  const drawn = (kept: string | null, own: string | null = null): string => {
    store.clear();
    if (kept !== null) store.set("ovis:settings", kept);
    if (own !== null) store.set("ovis:herdr-signs", own);
    settingsMod.refresh(false);
    settingsMod.apply();
    return settingsMod.settings.signs;
  };
  // nothing was ever changed on this device, or something else in the new screens, which write down that alone
  expect([drawn(null), drawn("{}"), drawn(JSON.stringify({ enterSends: false }))]).toEqual(["herdr", "herdr", "herdr"]);
  // as v0.5.19 and the new screens before this keep what was chosen
  for (const signs of ["classic", "dots", "symbols"]) expect(drawn(JSON.stringify({ statusIndicators: signs }))).toBe(signs);
  expect(["classic", "dots"].flatMap((beside) => [JSON.stringify(beside), JSON.stringify(`earlier:${beside}`)].map((own) => drawn(JSON.stringify({ statusIndicators: beside }), own)))).toEqual(["herdr", "earlier", "herdr", "earlier"]);
  expect([drawn("{}", '"classic"'), drawn("{}", '"earlier:classic"')]).toEqual(["herdr", "earlier"]);
  // an earlier screen took another one since
  expect(drawn(JSON.stringify({ statusIndicators: "symbols" }), '"classic"')).toBe("symbols");
  // and what is chosen here stays over a reload, whatever stood there
  for (const signs of ["classic", "herdr", "dots", "earlier", "symbols", "classic"]) {
    settingsMod.set("statusIndicators", signs, LIVE);
    expect(settingsMod.settings.signs).toBe(signs as never);
    settingsMod.refresh(false);
    settingsMod.apply();
    expect(settingsMod.settings.signs).toBe(signs as never);
  }
});
