import type { Way } from "../client/way.ts";
import { downloadLeavesApp, fileFromResponse, FileSaveTooLargeError, fileSaveRoute, saveInApp, shareFile } from "../../apps/web/src/lib/saveImage.ts";
import { RelayResourceTooLargeError } from "../../apps/web/src/lib/relay/resources.ts";
import type { PhonePc } from "./pcs.ts";

/** What became of a file, as the page says it. */
export type Saved = Awaited<ReturnType<NonNullable<Way["download"]>>>;
/** How long an address that a link was given stays, for a browser that begins to read it only later. */
const HELD_MS = 60_000;
/** A file that was fetched, but could only be handed on with another press: iOS opens its sheet for a press alone. A later one is for the file as it is by then. */
let held: { readonly url: string; readonly file: File; readonly until: number } | undefined;

/** Where a file is fetched; the id tells its PC from the others. */
type From = Pick<PhonePc, "fetch" | "address"> & { readonly candidate: Pick<PhonePc["candidate"], "server_id"> };

/** Puts the file at `target` of `pc` where today's Ovis puts one on this device: among the downloads, or in the hands of the phone's sheet. */
export async function download(pc: From, target: string): Promise<Saved> {
  const route = fileSaveRoute(), name = new URL(target, location.href).searchParams.get("path")?.split(/[\\/]/).at(-1) || PICTURE;
  if (route === "update") return "update";
  // an iPhone's app on a plain address: it has no sheet there, and a link would put the file in the page's place
  if (route === "link" && downloadLeavesApp()) return "failed";
  if (route === "link") {
    const over = new AbortController(), link = document.createElement("a"), address = await pc.address(target, over.signal).catch(tooLarge);
    if (address === null) return "too_large";
    link.href = address;
    link.download = name;
    link.click();
    setTimeout(() => { over.abort(); }, HELD_MS);
    return null;
  }
  const url = pc.candidate.server_id + target, file = held?.url === url && Date.now() < held.until ? held.file : await fileFromResponse(await pc.fetch(target), name, "").then(named).catch(tooLarge);
  held = undefined;
  if (!file) return "too_large";
  // another press would not help
  if (route === "share" && navigator.canShare?.({ files: [file] }) === false) return "failed";
  const end = route === "app" ? await saveInApp(file, "saveFile") : await shareFile(file);
  if (end === "saved" || end === "shared" || end === "cancelled") return end === "saved" ? "saved" : null;
  if (route === "app") return "failed";
  held = { url, file, until: Date.now() + HELD_MS };
  return "again";
}

/** What has no path is a picture out of a conversation. Android and iOS know it by its ending. */
const PICTURE = "picture", ENDINGS: Readonly<Record<string, string>> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const named = (file: File): File => file.name === PICTURE && ENDINGS[file.type] ? new File([file], `${PICTURE}.${ENDINGS[file.type]}`, { type: file.type }) : file;

function tooLarge(error: unknown): null {
  if (error instanceof FileSaveTooLargeError || error instanceof RelayResourceTooLargeError) return null;
  throw error;
}
