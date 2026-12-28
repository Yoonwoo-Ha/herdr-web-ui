import { bare } from "./bare.ts";
import { soon } from "./soon.ts";

/** What an iPhone takes. Safari alone can draw it. */
export const isHeic = ({ type, name }: File): boolean => /^image\/hei[cf]$/.test(type) || /\.hei[cf]$/i.test(name);
/** A photo is no longer than this: an agent sees no more, and a phone sends one in a moment. But a long one, as a page that was scrolled, stays wide enough to read. */
const LONG = 2048, WIDE = 1024;
const drawn = new WeakMap<File, Promise<File>>();
let last: Promise<File | void> = Promise.resolve();
/** So long one may take; and once one took longer, the next. */
const DRAWS_MS = 10_000, NEXT_MS = 3_000;
let patience = DRAWS_MS;

/**
 * A photo of a phone as a JPEG: agents open no HEIC, and drawn anew it does not tell any more where it was taken. A JPEG
 * that this browser does not draw in time goes without that place at least; a HEIC, and any other file, as it is. Each is
 * drawn once, and one after the other: so large they would not all fit into a phone's memory.
 */
export function photo(file: File): Promise<File> {
  if (file.type !== "image/jpeg" && !isHeic(file)) return Promise.resolve(file);
  const known = drawn.get(file);
  if (known) return known;
  const now = last.then(async () => {
    const over = new AbortController(), drawn = await soon(draw(file, over.signal), patience, "draw");
    // nobody waits for it now: the next one needs its room
    over.abort();
    patience = drawn === undefined ? NEXT_MS : DRAWS_MS;
    return drawn ?? await bare(file).catch(() => file);
  });
  last = now;
  drawn.set(file, now);
  return now;
}

/** null where this browser cannot. */
async function draw(file: File, over: AbortSignal): Promise<File | null> {
  const url = URL.createObjectURL(file), image = new Image(), canvas = document.createElement("canvas");
  // Safari gives the room of a canvas back late, unless it is made small
  over.addEventListener("abort", () => { image.src = ""; canvas.width = canvas.height = 0; URL.revokeObjectURL(url); });
  try {
    // `decode` would wait until somebody looks at the page
    await new Promise((done, failed) => { image.onload = done; image.onerror = failed; image.src = url; });
    const { naturalWidth: width, naturalHeight: height } = image, by = Math.min(1, Math.max(LONG / Math.max(width, height), WIDE / Math.min(width, height)));
    canvas.width = Math.round(width * by);
    canvas.height = Math.round(height * by);
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", .85));
    return jpeg ? new File([jpeg], `${file.name.replace(/\.\w+$/, "")}.jpg`, { type: jpeg.type }) : null;
  } catch { return null; }
}
