import { CLIPBOARD_PLUGIN, callNative, hasNativeMethod } from "./nativeApp.ts";

export type ClipboardContent = { text: string } | { image: Blob };

export function hasNativeClipboardReadText(): boolean {
  return hasNativeMethod(CLIPBOARD_PLUGIN, "readText");
}

export function hasNativeClipboardRead(): boolean {
  return hasNativeMethod(CLIPBOARD_PLUGIN, "read");
}

function decodeBase64Bytes(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export async function readClipboardText(): Promise<string> {
  if (hasNativeClipboardReadText()) {
    requirePasteGesture();
    const answer = await callNative<{ text?: unknown }>(CLIPBOARD_PLUGIN, "readText");
    return typeof answer?.text === "string" ? answer.text : "";
  }
  if (typeof navigator !== "undefined" && typeof navigator.clipboard?.readText === "function") {
    return await navigator.clipboard.readText();
  }
  throw new Error("clipboard read unavailable");
}

export async function readClipboardContent(includeImage: boolean): Promise<ClipboardContent> {
  if (includeImage && hasNativeClipboardRead()) {
    requirePasteGesture();
    const answer = await callNative<{ text?: unknown; image?: { type?: unknown; data?: unknown } }>(CLIPBOARD_PLUGIN, "read");
    if (typeof answer?.text === "string" && answer.text.length > 0) return { text: answer.text };
    if (answer?.image && typeof answer.image.type === "string" && typeof answer.image.data === "string") {
      return { image: new Blob([decodeBase64Bytes(answer.image.data)], { type: answer.image.type }) };
    }
    return { text: "" };
  }
  if (!includeImage && hasNativeClipboardReadText()) {
    return { text: await readClipboardText() };
  }
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (includeImage && typeof clipboard?.read === "function") {
    const items = await clipboard.read();
    // text first, as a paste into the grid: an image copied from a page often carries its address too.
    const texts = items.filter((item) => item.types.includes("text/plain"));
    const text = (await Promise.all(texts.map(async (item) => (await item.getType("text/plain")).text()))).join("");
    if (text.length > 0) return { text };
    for (const item of items) {
      const type = item.types.find((kind) => kind.startsWith("image/"));
      if (type !== undefined) return { image: await item.getType(type) };
    }
    return { text };
  }
  if (typeof clipboard?.readText === "function") {
    return { text: await clipboard.readText() };
  }
  throw new Error("clipboard read unavailable");
}

// Both the Paste key and the terminal double-tap start the read synchronously in their handler.
// This protects the bundled client; a PC serving its own JS is checked by the native plugin.
function requirePasteGesture(): void {
  if (!navigator.userActivation?.isActive) throw new Error("Paste requires a user gesture");
}
