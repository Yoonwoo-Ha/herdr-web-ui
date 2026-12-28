import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readClipboardContent, readClipboardText } from "./clipboard.ts";

// bun:test has no DOM: the few pieces that this touches are stood in for, and the copy command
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
    expect(await readClipboardText()).toBe("from android");
    const clip = await readClipboardContent(true);
    expect("image" in clip).toBe(true);
    if ("image" in clip) {
      expect(clip.image.type).toBe("image/png");
      expect(clip.image.size).toBe(4);
    }
  });
});
