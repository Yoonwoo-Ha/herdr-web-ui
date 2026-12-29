import { readClipboardContent, readClipboardText } from "./lib/clipboard.ts";
import { callNative, CLIPBOARD_PLUGIN, hasNativeMethod, tellAppWhichPc } from "./lib/nativeApp.ts";
import { nextPc } from "./lib/nextShell.ts";
import { nativeTransport } from "./lib/transport.ts";
import type { Pc } from "../../../packages/wire/v1.ts";
import type { Shown } from "./alerts.ts";

export { chooseAnotherPc } from "./lib/nativeApp.ts";

/**
 * What a phone app gives the new client on a page that a PC serves itself: its WebView lets no page read the clipboard, and has none at
 * all on a plain address. The client asks the browser's clipboard, so the app's takes that place (OvisClipboardPlugin). An app
 * from before the plugin leaves the browser's.
 */
export function useAppsClipboard(): void {
  const has = (method: string): boolean => hasNativeMethod(CLIPBOARD_PLUGIN, method);
  if (!has("readText") || !has("writeText")) return;
  // the app's is read for a press alone, which WebKit tells of only since iOS 16.4: before, the browser's own can still be asked
  if (!("userActivation" in navigator) && "clipboard" in navigator) return;
  const writeText = async (text: string): Promise<void> => { await callNative(CLIPBOARD_PLUGIN, "writeText", { text }); };
  const read = async (): Promise<Pick<ClipboardItem, "types" | "getType">[]> => {
    const found = await readClipboardContent(true), blob = "image" in found ? found.image : new Blob([found.text], { type: "text/plain" });
    return [{ types: [blob.type], getType: async () => blob }];
  };
  const write = async (items: readonly ClipboardItem[]): Promise<void> => { for (const item of items) await writeText(await (await item.getType("text/plain")).text()); };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: readClipboardText, writeText, write, ...has("read") && { read } } });
}

/** As boot.ts: WebKit shows a page that somebody comes back to as it was left, and nothing that it waits for of the app comes any more. */
export function startsAnew(): void { window.addEventListener("pageshow", ({ persisted }) => { if (persisted) location.reload(); }); }

const warn = (error: unknown): void => { console.warn("Ovis: this device's alerts were not looked after", error); };
/** How an alert names a PC, and where that stands on a page a PC serves itself. */
const addressOf = (machine: string): string => machine === "local" || !machine ? "" : machine.startsWith("shell-pc-") ? nextPc("", machine) : `/pc/${encodeURIComponent(machine)}`;
/** So long until one that failed is tried again, and twice as long each time, up to an hour. */
const AGAIN_MS = 30_000, MOST_MS = 3_600_000;
let latest: Shown = [], settled = false, stayed = false, tried = false, waits = AGAIN_MS, again: ReturnType<typeof setTimeout> | undefined, looking: Promise<void> | undefined, told = "";

/**
 * As boot.ts does for a PC that the relay reaches: the push relay gives an address up after 60 quiet days, and the phone may
 * get another, so the PC is told at each start and whenever somebody comes back and finds it otherwise. A WebView has no
 * push of its own, so the client does not look after that.
 */
async function lookAfter(): Promise<void> {
  try {
    const { isAmiss, stayRegistered } = await import("./alerts.ts");
    if (stayed && !await isAmiss()) return;
    // from here on the phone may have an address that the PC does not know yet
    stayed = false;
    // where that fails, the line that says so has to look
    await stayRegistered(null, nativeTransport).finally(() => { tried = true; });
    stayed = true;
    clearTimeout(again);
    waits = AGAIN_MS;
  } catch (error) {
    clearTimeout(again);
    again = setTimeout(look, waits);
    waits = Math.min(waits * 2, MOST_MS);
    throw error;
  }
}
const isLive = (): boolean => latest.find(({ address }) => address === "")?.connection === "live";
/** What somebody wishes for is otherwise now, and the PC is to know. */
export function stayAnew(): Promise<void> { stayed = false; return lookAfter(); }
export const pcHere = (): Promise<typeof nativeTransport> => isLive() ? Promise.resolve(nativeTransport) : Promise.reject(new Error("This PC is not reached"));
/** Not while nobody sees the page or its PC is away: it looks anew once that is over. */
const look = (): void => { if (settled && !document.hidden && isLive()) looking ??= lookAfter().catch(warn).finally(() => { looking = undefined; }); };
const tidy = (): void => { if (settled) import("./alerts.ts").then(({ tidyAlerts }) => tidyAlerts(addressOf, () => latest)).catch(warn); };

/** Hears what the PCs show: an alert that was answered elsewhere goes from the phone, and the app learns which PC this is. */
export function appHears(now: Shown): void {
  const was = isLive();
  latest = now;
  // one that is on its way still may fail for the line that broke: the next one then comes soon
  if (!was && isLive()) { waits = AGAIN_MS; if (!stayed) look(); }
  const own = now.find(({ address, connection }) => address === "" && connection === "live")?.entities.get("pc") as Pc | undefined;
  if (own && own.name + own.server !== told) { told = own.name + own.server; tellAppWhichPc({ serverId: own.server ?? "", name: own.name }); }
  tidy();
}
/** From when what somebody came to see is there. */
export function lookAfterAlerts(): void {
  setTimeout(() => { settled = true; look(); tidy(); }, 5_000);
  document.addEventListener("visibilitychange", look);
}
/** What today's line tells of them; not before they were looked after at this start. */
export const troubledHere = async () => tried ? (await import("./alerts.ts")).troubled(nativeTransport) : undefined;
