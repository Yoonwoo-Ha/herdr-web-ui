import type { Way } from "../client/way.ts";
import { nextHome } from "./lib/nextShell.ts";
import type { Saved } from "./files.ts";
import type { PhonePc, PhonePcs } from "./pcs.ts";
import { inAndroidApp, inNativeApp } from "./lib/nativeApp.ts";
import { reserveTab } from "./lib/externalLink.ts";
import { ready } from "./ready.ts";
import { ITSELF, says, type Shown, until } from "./shown.ts";
import { LateSocket } from "./socket.ts";

// Chrome is not to offer by itself, in a bar over the page, to install it
window.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); });

/** How long an address that a tab was given stays, for a browser that begins to read it only later. */
const HELD_MS = 60_000;

/** Whether this build carries the client of 0.5.19 as well, at an address of its own under that of each PC. It is what a PC whose Ovis is that old is used with. */
export const hasBefore = (): boolean => document.querySelector('meta[name="ovis-before"]') !== null;
export const beforeAt = (serverId: string, hash = ""): string => `/s/${serverId}/before/${hash}`;

/** The page of today's Ovis for the PC at `address`, or for that of `page`, and the pane there. `how`: "today", and it does not lead on to the new screens again. */
export function todays(page: string, address = "", pane?: string, view?: string, how?: "today"): string {
  const [, id = page, behind = "local"] = /^\/pc\/([0-9a-f]{32})(?:\/pc\/([^/]+))?$/.exec(address) ?? [];
  // with it today's page opens another pane there where this one is closed by now
  const workspace = /^(.+):/.exec(pane ?? "")?.[1];
  const place = new URLSearchParams({ ...how && !hasBefore() && { [how]: "" }, ...behind === "local" ? {} : { machine: decodeURIComponent(behind) }, ...pane === undefined ? how && address ? { sidebar: "shown" } : {} : { ...workspace && { ws: workspace }, pane }, ...view ? { view } : {} }).toString();
  return hasBefore() ? beforeAt(id, place && `#${place}`) : `/s/${id}/${place && `#${place}`}`;
}

/**
 * What asks a PC that this device reaches by itself, each over a connection of its own, by the relay or without it. A
 * request that names no PC is for `page`. What it takes to reach one is large, and comes beside the page.
 */
export function reach(load: Promise<PhonePcs>, page = ""): Pick<Way, "fetch" | "openSocket" | "openAlone"> & Required<Pick<Way, "address" | "download">> {
  /** What stands behind such a PC, `/pc/<id>/…` again, that one passes on itself. */
  const find = async (url: string): Promise<{ pc: PhonePc | undefined; target: string }> => {
    const [, id = page, target = url] = ITSELF.exec(url) ?? [];
    return { pc: await (await load).find(id), target };
  };
  const addressOf = async (url: string, signal: AbortSignal): Promise<string> => {
    const { pc, target } = await until(find(url), signal);
    if (!pc) throw new Error("This PC is not known here");
    return pc.address(target, signal);
  };
  const failed = (error: unknown): "failed" => { console.warn("Ovis: the file was not handed over", error); return "failed"; };
  return {
    fetch: async (url, init = {}) => {
      const found = await ready(find(url), init);
      return found instanceof Response ? found : await found.pc?.fetch(found.target, init) ?? says(503, "machine_offline");
    },
    openSocket: (url) => new LateSocket(async (signal) => {
      const { pc, target } = await until(find(url), signal);
      if (!pc) throw new Error("This PC is not known here");
      return pc.openSocket(target, signal);
    }) as unknown as WebSocket,
    address: addressOf,
    download: async (url): Promise<Saved> => {
      try {
        const { pc, target } = await find(url);
        return pc ? await (await import("./files.ts")).download(pc, target) : "failed";
      } catch (error) { return failed(error); }
    },
    // the apps hand an address to the phone's browser, which finds nothing at one of this page's own
    ...inNativeApp() ? {} : { openAlone: (url: string) => {
      const tab = reserveTab(), over = new AbortController();
      if (tab) addressOf(url, over.signal).then((address) => { tab.location.replace(address); setTimeout(() => { over.abort(); }, HELD_MS); }, (error: unknown) => { failed(error); tab.close(); });
    } },
  };
}

/** The way the hosted shell and the phone apps have today, as the new client takes it (next/client/way.ts). The list as it was last stands before any PC is reached. */
export function nextWay(shown: Shown, load: Promise<PhonePcs>): Way {
  return {
    ...reach(load, shown.page),
    home: nextHome(shown.page),
    ...inNativeApp() ? { app: inAndroidApp() ? "android-app" : "ios-app" } : {},
    served: false,
    page: shown.page,
    drawsIn: `/s/${shown.page}/~render`,
    pcs: shown,
    today: (address, pane, view) => todays(shown.page, address, pane, view, "today"),
  };
}
