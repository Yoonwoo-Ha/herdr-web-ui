import { addressLabel, tailnetHost } from "../../../packages/protocol/pc-address.ts";
import type { Elsewhere } from "../client/way.ts";
import { callNative, hasNativeMethod } from "./lib/nativeApp.ts";
import { fields, kept, remember } from "./shown.ts";

/**
 * The PCs that stand at an address of their own, as Tailscale gives them one, or that another page than this one reaches. A page
 * reads only what was kept under its own address, so none of them comes into its list by itself: the phone app has them all, and
 * in a browser app.ovis.sh keeps those that were opened from it.
 */
const SHELL = "HerdrShell", ADDRESSES = "ovis:pc-addresses", MOST = 30, RELAYED = /^\/s\/([0-9a-f]{32})\/?$/;

const parsed = (text: unknown): URL | null => { try { return typeof text === "string" ? new URL(text) : null; } catch { return null; } };
const isWeb = ({ protocol }: URL): boolean => protocol === "https:" || protocol === "http:";
const hintOf = (url: URL, name: string): string => tailnetHost(url.hostname) ? "Tailscale" : url.host === name ? "" : url.host;

/** Those the phone app has saved but the one it shows. `relayed`: also those behind the relay, which a page of app.ovis.sh knows itself. */
export async function savedInApp(relayed: boolean, here = location.origin): Promise<readonly Elsewhere[]> {
  if (!hasNativeMethod(SHELL, "getState") || !hasNativeMethod(SHELL, "open")) return [];
  const { saved, names, current } = await callNative<Record<string, unknown>>(SHELL, "getState"), called = fields(names);
  return (Array.isArray(saved) ? saved as unknown[] : []).flatMap((key): Elsewhere[] => {
    const url = parsed(key);
    if (!url || typeof key !== "string" || key === current) return [];
    const given = called[key], name = typeof given === "string" ? given : "", server = RELAYED.exec(url.pathname)?.[1];
    if (server) {
      if (!relayed) return [];
      // the iPhone app has its own scheme for that address, and takes the one of the web for it
      const scope = `https://${url.host}/s/${server}/`;
      return [{ id: key, server, name: name || server.slice(0, 8), hint: "", open: async () => { await callNative(SHELL, "open", { url: `${scope}#picked`, scope }); } }];
    }
    // the first page of app.ovis.sh may be saved too, and is no PC
    if (!isWeb(url) || url.origin === here || url.pathname !== "/" || url.host === "app.ovis.sh") return [];
    const label = name || addressLabel(url);
    // not asked first whether it answers: where it does not, the app says so on a page of its own
    return [{ id: key, name: label, hint: hintOf(url, label), open: async () => { await callNative(SHELL, "open", { url: key }); } }];
  });
}

const origins = (): string[] => { const all = kept<unknown>(ADDRESSES); return Array.isArray(all) ? all.filter((one): one is string => { const url = parsed(one); return url !== null && isWeb(url) && url.origin === one; }) : []; };
/** Those opened by their address from this browser, the last one first. */
export const savedHere = (): readonly Elsewhere[] => origins().map((id) => { const url = new URL(id), name = addressLabel(url); return { id, name, hint: hintOf(url, name), open: async () => { location.assign(id); } }; });
/** Its origin alone: a code in the address is nobody's to keep. */
export function keepAddress({ origin }: URL): void { remember(ADDRESSES, [origin, ...origins().filter((one) => one !== origin)].slice(0, MOST)); }
/** False where this browser did not take the change, and it is still there. */
export function dropAddress(origin: string): boolean { remember(ADDRESSES, origins().filter((one) => one !== origin)); return !origins().includes(origin); }
