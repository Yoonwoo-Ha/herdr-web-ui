import { CLIPBOARD_PLUGIN, callNative, hasNativeMethod, inAndroidApp, inIosApp, onIos } from "./nativeApp.ts";
import type { Osc52Reservation } from "./osc52Clipboard.ts";
import type { Translate } from "./i18n.ts";
import { getTransport } from "./transport.ts";

/**
 * OS and runtime clipboard adapters. Native iOS and Android shells expose `OvisClipboard`
 * (UIPasteboard / ClipboardManager), bypassing WebView gesture-timeout and plain-HTTP limits;
 * browsers and older app builds without the plugin fall back to the Web Clipboard API and
 * DOM copy command.
 */
export type ClipboardPlatform = "ios-app" | "android-app" | "ios-web" | "android-web" | "desktop-web";

const MAX_CLIPBOARD_TEXT_UNITS = 2 * 1024 * 1024;

export type ClipboardContent = { text: string } | { image: Blob };

export function clipboardPlatform(env?: { userAgent: string; maxTouchPoints: number }): ClipboardPlatform {
  if (inIosApp()) return "ios-app";
  if (inAndroidApp()) return "android-app";
  const probe = env ?? (typeof navigator !== "undefined"
    ? { userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints ?? 0 }
    : { userAgent: "", maxTouchPoints: 0 });
  if (onIos(probe)) return "ios-web";
  if (/Android/i.test(probe.userAgent)) return "android-web";
  return "desktop-web";
}

export function hasNativeClipboardWrite(): boolean {
  return hasNativeMethod(CLIPBOARD_PLUGIN, "writeText");
}

export function hasNativeClipboardReadText(): boolean {
  return hasNativeMethod(CLIPBOARD_PLUGIN, "readText");
}

export function hasNativeClipboardRead(): boolean {
  return hasNativeMethod(CLIPBOARD_PLUGIN, "read");
}

async function writeNativeText(text: string): Promise<boolean> {
  if (!hasNativeClipboardWrite()) return false;
  try {
    await callNative(CLIPBOARD_PLUGIN, "writeText", { text });
    return true;
  } catch {
    return false;
  }
}

function decodeBase64Bytes(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Whether a picture can go on the clipboard here: only the clipboard API takes one, and only in a secure context. */
export function canCopyImage(): boolean {
  return typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function";
}

/**
 * Copies a picture the page has shown. The clipboard takes PNG alone, so a PNG goes as its own
 * bytes (the browser has them cached) and anything else is drawn on a canvas and encoded. The
 * clipboard item is made in the click itself and the bytes follow: Safari refuses a write that
 * begins after the gesture is over. Returns whether the picture is on the clipboard.
 */
export async function copyImage(image: HTMLImageElement): Promise<boolean> {
  if (!canCopyImage()) return false;
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngOf(image) })]);
    return true;
  } catch {
    return false;
  }
}

async function pngOf(image: HTMLImageElement): Promise<Blob> {
  try {
    const response = await getTransport().fetch(image.currentSrc);
    const blob = await response.blob();
    if (response.ok && blob.type.split(";", 1)[0] === "image/png") return blob;
  } catch {
  }
  return drawnPng(image);
}

export async function drawnPng(image: HTMLImageElement): Promise<Blob> {
  if (image.naturalWidth === 0 || image.naturalHeight === 0) throw new Error("image not decoded");
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas unavailable");
  context.drawImage(image, 0, 0);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("png encoding failed"))), "image/png");
  });
}

export function selectContents(node: HTMLElement): void {
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/**
 * Copies text. Native iOS and Android shells write directly through `OvisClipboard` so focus
 * and secure-context limits never interfere. Elsewhere the clipboard API runs first, then the
 * browser's copy command on a plain-HTTP LAN address or denied async permission. If copying is
 * refused, it selects the given node instead, ready for a long press or Ctrl+C.
 * Returns whether the text is on the clipboard.
 */
export async function copyText(text: string, fallback?: HTMLElement | null): Promise<boolean> {
  if (text.length > MAX_CLIPBOARD_TEXT_UNITS) return false;
  const initiator = document.activeElement;
  if (await writeNativeText(text)) return true;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
  }
  // A refusal can come late. If focus has moved on by then, the user is elsewhere (the message box,
  // a terminal, perhaps mid-IME): taking focus to copy would cut into what they are typing.
  if (document.activeElement !== initiator) return false;
  const active = document.activeElement;
  const selection = window.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange()) : [];
  const inputSelection = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
    ? { start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection } : null;
  const input = document.createElement("textarea");
  input.value = text;
  input.readOnly = true;
  input.style.position = "fixed";
  input.style.opacity = "0";
  document.body.appendChild(input);
  let copied = false;
  try {
    input.focus({ preventScroll: true });
    input.select();
    copied = document.execCommand("copy");
  } catch {
  } finally {
    input.remove();
    if (active instanceof HTMLElement) active.focus({ preventScroll: true });
    if (inputSelection && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && inputSelection.start !== null && inputSelection.end !== null) {
      active.setSelectionRange(inputSelection.start, inputSelection.end, inputSelection.direction ?? undefined);
    }
    selection?.removeAllRanges();
    for (const range of ranges) selection?.addRange(range);
  }
  if (copied) return true;
  if (fallback instanceof HTMLTextAreaElement || fallback instanceof HTMLInputElement) {
    fallback.focus();
    fallback.select();
  } else if (fallback) {
    selectContents(fallback);
  }
  return false;
}

/**
 * Completes a pane's OSC 52 clipboard write. Native phone apps write directly through
 * `OvisClipboard` without waiting on a WebKit gesture reservation; web browsers fulfill
 * a reserved write from the click gesture or fall back to navigator.clipboard.writeText.
 */
export function writeOsc52Clipboard(text: string, reserved: Osc52Reservation | null): Promise<boolean> | undefined {
  if (hasNativeClipboardWrite()) {
    reserved?.cancel();
    return writeNativeText(text);
  }
  if (reserved) return reserved.fulfil(text);
  return navigator.clipboard?.writeText(text).then(() => true, () => false);
}

export function canReadClipboardText(): boolean {
  return hasNativeClipboardReadText() || (typeof navigator !== "undefined" && typeof navigator.clipboard?.readText === "function");
}

export function canReadClipboardFiles(): boolean {
  return hasNativeClipboardRead() || (typeof navigator !== "undefined" && typeof navigator.clipboard?.read === "function");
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

/**
 * What a refused clipboard read says. A page the browser has blocked from the clipboard (Chrome's site
 * setting, which the prompt's Block sets) is never asked again, so the note names where to allow it;
 * any other refusal (the prompt dismissed, the app's own reader failing) leaves the keyboard's own paste.
 */
export async function clipboardReadRefusal(t: Translate): Promise<string> {
  let state: PermissionState | null = null;
  // the apps read through their own plugin: an app has no site settings to name
  if (!hasNativeClipboardReadText()) {
    try {
      state = (await navigator.permissions.query({ name: "clipboard-read" as PermissionName })).state;
    } catch {
      // Firefox and Safari know no clipboard-read permission: the plain note is all there is to say
    }
  }
  return state === "denied"
    ? t("The browser blocks the clipboard here: allow it in this site's settings")
    : t("The clipboard was not read: use the keyboard's own paste");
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
