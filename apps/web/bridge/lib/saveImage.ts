/**
 * Saving a picture where a download link would not save it (#3118). The iOS app's web view has no
 * download handler, so Capacitor lets a link to the PC's own address in as a page, and a
 * home-screen web app follows it the same way: the picture replaced the app, with no way back.
 * There the picture goes to the share sheet instead, whose Save Image keeps it. The Android app's
 * WebView drops a download link without a word and has no share sheet (#3153): there the app saves
 * the picture's bytes to Downloads itself. Everywhere else the link downloads as before. The file
 * viewer's Download takes the same routes for any file (`fileSaveRoute`).
 */
import { callNative, hasNativeMethod, inAndroidApp, inNativeApp } from "./nativeApp.ts";

export function downloadLeavesApp(): boolean {
  if (typeof navigator === "undefined") return false;
  return (navigator as Navigator & { standalone?: boolean }).standalone === true || (inNativeApp() && !inAndroidApp());
}

export const SAVE_PLUGIN = "OvisSave";

/** The app's limit (SavedImage.MAX_BYTES), checked here before the bytes are copied into base64. */
export const SAVE_MAX_BYTES = 20 * 1024 * 1024;

/** The Android app's method that saves a file of any type (SaveImagePlugin.saveFile). */
const SAVE_FILE = "saveFile";

/**
 * How the file viewer's Download saves a file here: a download link, the share sheet, the Android
 * app, or, in an Android app built before it could save files, nowhere ("update"): its WebView drops
 * the link without a word, so the viewer asks for a newer app instead.
 */
export function fileSaveRoute(): "link" | "share" | "app" | "update" {
  if (hasNativeMethod(SAVE_PLUGIN, SAVE_FILE)) return "app";
  if (inAndroidApp()) return "update";
  return downloadLeavesApp() && globalThis.isSecureContext
    && typeof navigator.share === "function" && typeof navigator.canShare === "function" ? "share" : "link";
}

export class FileSaveTooLargeError extends Error {
  override name = "FileSaveTooLargeError";
}

/** Keeps only a whole file within the save limit, even when the PC ignores Range. */
export async function fileFromResponse(response: Response, name: string, type: string): Promise<File> {
  const discard = () => { void response.body?.cancel().catch(() => {}); };
  if (!response.ok) { discard(); throw new Error(`HTTP ${response.status}`); }
  const total = response.status === 206 ? /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") ?? "") : null;
  if (Number(response.headers.get("content-length")) > SAVE_MAX_BYTES || Number(total?.[2]) > SAVE_MAX_BYTES) {
    discard();
    throw new FileSaveTooLargeError();
  }
  const reader = response.body?.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  if (reader) {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > SAVE_MAX_BYTES) throw new FileSaveTooLargeError();
        chunks.push(value.slice());
      }
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  if (response.status === 206 && (Number(total?.[1]) + 1 !== size || Number(total?.[2]) !== size)) {
    throw new Error("Incomplete file response");
  }
  return new File(chunks, name, { type: type || response.headers.get("content-type")?.split(";")[0]?.trim() } as FilePropertyBag);
}

export type ShareOutcome = "shared" | "cancelled" | "failed";

/**
 * Hands `file` to the Android app (a picture to `saveImage`, any file to `saveFile`), which puts it in Downloads ("saved"), or on Android 8 and 9, which
 * give an app no Downloads of its own without the storage permission, opens the share sheet with it
 * ("shared").
 */
export async function saveInApp(file: File, method: "saveImage" | "saveFile" = "saveImage"): Promise<"saved" | "shared" | "failed"> {
  if (file.size === 0 || file.size > SAVE_MAX_BYTES) return "failed";
  try {
    const { saved } = await callNative<{ saved?: string }>(SAVE_PLUGIN, method, { name: file.name, type: file.type, data: base64(new Uint8Array(await file.arrayBuffer())) });
    return saved === "downloads" ? "saved" : "shared";
  } catch {
    return "failed";
  }
}

function base64(bytes: Uint8Array): string {
  let text = "";
  // in slices, as one call with every byte as an argument overflows the stack
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/**
 * Offers `file` to the share sheet. WebKit opens it only within the tap that asked, so the file
 * must be in hand before the tap: call this first thing in the click.
 */
export async function shareFile(file: File): Promise<ShareOutcome> {
  const data = { files: [file] };
  if (typeof navigator.share !== "function" || navigator.canShare?.(data) === false) return "failed";
  try {
    await navigator.share(data);
    return "shared";
  } catch (error) {
    return error instanceof Error && error.name === "AbortError" ? "cancelled" : "failed";
  }
}
