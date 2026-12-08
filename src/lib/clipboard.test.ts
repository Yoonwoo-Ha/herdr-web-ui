import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  canReadClipboardFiles,
  canReadClipboardText,
  clipboardPlatform,
  clipboardReadRefusal,
  copyText,
  readClipboardContent,
  readClipboardText,
  writeOsc52Clipboard,
} from "./clipboard.ts";

// bun:test has no DOM: the few pieces copyText touches are stood in for, and the copy command
// "copies" whatever text field is focused and selected when it runs
class FakeElement { focused = 0; focus(): void { this.focused += 1; dom.active = this; } }
class FakeInput extends FakeElement {
  selectionStart = 0; selectionEnd = 0; selectionDirection = "none";
  setSelectionRange(start: number, end: number): void { this.selectionStart = start; this.selectionEnd = end; }
}
class FakeTextArea extends FakeElement {
  value = ""; readOnly = false; style: Record<string, string> = {}; selected = false; attached = false;
  selectionStart = 0; selectionEnd = 0; selectionDirection = "none";
  select(): void { this.selected = true; }
  remove(): void { this.attached = false; }
}

const dom = {
  active: null as FakeElement | null,
  fields: [] as FakeTextArea[],
  copyWorks: true,
  copied: null as string | null,
};
const names = ["document", "window", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "Capacitor"] as const;
const saved = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
const savedClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const savedActivation = Object.getOwnPropertyDescriptor(navigator, "userActivation");
const savedPermissions = Object.getOwnPropertyDescriptor(navigator, "permissions");

function stand(name: string, value: unknown): void {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
function clipboardApi(value: unknown): void {
  Object.defineProperty(navigator, "clipboard", { value, configurable: true });
}
function installNativeClipboard(
  platform: "ios" | "android",
  handler: (plugin: string, method: string, options?: Record<string, unknown>) => Promise<unknown>,
  methods: readonly string[] = ["writeText", "readText", "read"],
): void {
  stand("Capacitor", {
    isNativePlatform: () => true,
    getPlatform: () => platform,
    PluginHeaders: [{ name: "OvisClipboard", methods: methods.map((name) => ({ name })) }],
    nativePromise: handler,
  });
}

beforeEach(() => {
  Object.assign(dom, { active: null, fields: [], copyWorks: true, copied: null });
  stand("Capacitor", undefined);
  stand("HTMLElement", FakeElement);
  stand("HTMLInputElement", FakeInput);
  stand("HTMLTextAreaElement", FakeTextArea);
  stand("window", { getSelection: () => ({ rangeCount: 0, removeAllRanges() {}, addRange() {} }) });
  stand("document", {
    get activeElement() { return dom.active; },
    body: { appendChild: (field: FakeTextArea) => { field.attached = true; } },
    createElement: () => { const field = new FakeTextArea(); dom.fields.push(field); return field; },
    execCommand: (command: string) => {
      const field = dom.active;
      if (command !== "copy" || !dom.copyWorks || !(field instanceof FakeTextArea) || !field.attached || !field.selected) return false;
      dom.copied = field.value;
      return true;
    },
  });
});

afterEach(() => {
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  if (savedClipboard) Object.defineProperty(navigator, "clipboard", savedClipboard);
  else delete (navigator as { clipboard?: unknown }).clipboard;
  if (savedActivation) Object.defineProperty(navigator, "userActivation", savedActivation);
  else Reflect.deleteProperty(navigator, "userActivation");
  if (savedPermissions) Object.defineProperty(navigator, "permissions", savedPermissions);
  else Reflect.deleteProperty(navigator, "permissions");
});

describe("clipboardPlatform", () => {
  it("distinguishes iOS/Android native apps and iOS/Android/desktop browsers", () => {
    expect(clipboardPlatform({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", maxTouchPoints: 5 })).toBe("ios-web");
    expect(clipboardPlatform({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 })).toBe("ios-web");
    expect(clipboardPlatform({ userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36", maxTouchPoints: 5 })).toBe("android-web");
    expect(clipboardPlatform({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 })).toBe("desktop-web");

    installNativeClipboard("ios", async () => ({}));
    expect(clipboardPlatform()).toBe("ios-app");
    installNativeClipboard("android", async () => ({}));
    expect(clipboardPlatform()).toBe("android-app");
  });
});

describe("copyText", () => {
  it("never retries oversized text through a different clipboard writer", async () => {
    let writes = 0;
    clipboardApi({ writeText: async () => { writes++; } });
    installNativeClipboard("android", async () => { writes++; throw new Error("too_large"); });
    expect(await copyText("x".repeat(2 * 1024 * 1024 + 1))).toBe(false);
    expect(writes).toBe(0);
    expect(dom.fields).toEqual([]);
  });

  it("copies with the browser's copy command where there is no clipboard API (plain HTTP)", async () => {
    clipboardApi(undefined);
    const button = new FakeElement();
    button.focus();
    expect(await copyText("make test")).toBe(true);
    expect(dom.copied).toBe("make test");
    expect(dom.fields.map((field) => field.attached)).toEqual([false]);
    expect(dom.active).toBe(button);
  });

  it("falls back to the copy command when the clipboard API refuses", async () => {
    clipboardApi({ writeText: () => Promise.reject(new DOMException("Denied", "NotAllowedError")) });
    expect(await copyText("ls -la")).toBe(true);
    expect(dom.copied).toBe("ls -la");
  });

  it("leaves focus where the user moved it while a refused clipboard API kept them waiting", async () => {
    const button = new FakeElement();
    const composer = new FakeInput();
    button.focus();
    clipboardApi({ writeText: () => { composer.focus(); return Promise.reject(new DOMException("Denied", "NotAllowedError")); } });
    expect(await copyText("late")).toBe(false);
    expect(dom.active).toBe(composer);
    expect(composer.focused).toBe(1);
    expect(dom.fields).toEqual([]);
  });

  it("reports failure, not success, when the copy command is refused too", async () => {
    clipboardApi(undefined);
    dom.copyWorks = false;
    expect(await copyText("never copied")).toBe(false);
    expect(dom.copied).toBeNull();
    expect(dom.fields.map((field) => field.attached)).toEqual([false]);
  });

  it("writes directly through OvisClipboard in the native iOS/Android apps without touching DOM focus", async () => {
    clipboardApi(undefined);
    const calls: Array<{ plugin: string; method: string; options?: Record<string, unknown> }> = [];
    installNativeClipboard("ios", async (plugin, method, options) => {
      calls.push({ plugin, method, options });
      return {};
    });
    expect(await copyText("native ios copy")).toBe(true);
    expect(calls).toEqual([{ plugin: "OvisClipboard", method: "writeText", options: { text: "native ios copy" } }]);
    expect(dom.fields).toEqual([]);
  });

  it("falls back to web clipboard when the native plugin rejects", async () => {
    clipboardApi(undefined);
    installNativeClipboard("android", async () => { throw new Error("unavailable"); });
    expect(await copyText("fallback copy")).toBe(true);
    expect(dom.copied).toBe("fallback copy");
  });
});

describe("native clipboard reads and OSC 52", () => {
  it("does not start either native paste reader outside a user gesture", async () => {
    const calls: string[] = [];
    installNativeClipboard("ios", async (_plugin, method) => { calls.push(method); return { text: "fixture" }; });
    Object.defineProperty(navigator, "userActivation", { configurable: true, value: { isActive: false } });
    await expect(readClipboardText()).rejects.toThrow();
    await expect(readClipboardContent(true)).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it("reads text and base64 images via OvisClipboard on native apps", async () => {
    Object.defineProperty(navigator, "userActivation", { configurable: true, value: { isActive: true } });
    clipboardApi(undefined);
    const pngBase64 = btoa("\x89PNG");
    installNativeClipboard("android", async (_plugin, method) => {
      if (method === "readText") return { text: "from android" };
      if (method === "read") return { image: { type: "image/png", data: pngBase64 } };
      return {};
    });
    expect(canReadClipboardText()).toBe(true);
    expect(canReadClipboardFiles()).toBe(true);
    expect(await readClipboardText()).toBe("from android");
    const clip = await readClipboardContent(true);
    expect("image" in clip).toBe(true);
    if ("image" in clip) {
      expect(clip.image.type).toBe("image/png");
      expect(clip.image.size).toBe(4);
    }
  });

  it("bypasses web gesture reservation for OSC 52 on native apps", async () => {
    clipboardApi(undefined);
    let cancelled = 0;
    let written = "";
    installNativeClipboard("ios", async (_plugin, method, options) => {
      if (method === "writeText") written = String(options?.text ?? "");
      return {};
    });
    const reservation = {
      pending: true,
      fulfil: async () => false,
      cancel: () => { cancelled += 1; },
    };
    expect(await writeOsc52Clipboard("osc52 text", reservation)).toBe(true);
    expect(cancelled).toBe(1);
    expect(written).toBe("osc52 text");
  });
});

describe("clipboardReadRefusal", () => {
  const permissions = (query: (descriptor: { name: string }) => Promise<{ state: string }>): void => {
    Object.defineProperty(navigator, "permissions", { value: { query }, configurable: true });
  };
  const t = (key: string): string => key;
  it("names the site's settings when the browser has the clipboard blocked for the page", async () => {
    const asked: string[] = [];
    permissions(async ({ name }) => { asked.push(name); return { state: "denied" }; });
    expect(await clipboardReadRefusal(t)).toBe("The browser blocks the clipboard here: allow it in this site's settings");
    expect(asked).toEqual(["clipboard-read"]);
  });
  it("leaves the keyboard's own paste for a prompt that was dismissed or a browser that cannot say", async () => {
    permissions(async () => ({ state: "prompt" }));
    expect(await clipboardReadRefusal(t)).toBe("The clipboard was not read: use the keyboard's own paste");
    permissions(async () => { throw new TypeError("clipboard-read is not a valid permission name"); });
    expect(await clipboardReadRefusal(t)).toBe("The clipboard was not read: use the keyboard's own paste");
  });
  it("never names site settings in the apps, whose own reader failed", async () => {
    installNativeClipboard("android", async () => ({}));
    let asked = 0;
    permissions(async () => { asked += 1; return { state: "denied" }; });
    expect(await clipboardReadRefusal(t)).toBe("The clipboard was not read: use the keyboard's own paste");
    expect(asked).toBe(0);
  });
});
