import { within } from "./outbox.ts";
import { fetch, PAGE } from "./way.ts";

/** What GET /api/fonts lists: the font files somebody put on the PC for its devices (packages/protocol/user-fonts.ts). */
interface Font { file: string; family: string; weight: number; style: string; version: string }

const LIST_MS = 10_000, FILE_MS = 120_000, AGAIN_MS = 5_000, MOST_MS = 5 * 60_000;
/** Where today's page keeps them too; its worker clears away what it does not know. */
const KEPT = "ovis-files-v1";

const plain = (name: string): string => name.trim().replace(/\s+/g, " ").replace(/^(["'])(.*)\1$/, "$2").normalize("NFC").toLowerCase();

/** A font is megabytes: only this device's own cache spares them at each start, as a way through the relay has none. */
async function bytesOf({ file, version }: Font): Promise<ArrayBuffer> {
  const path = `/api/fonts/${encodeURIComponent(file)}`, url = `${path}?v=${encodeURIComponent(version)}`;
  // every PC's page on app.ovis.sh shares that address: today's page has them under this one (its lib/userFonts.ts)
  const place = `${PAGE === null ? "" : `/s/${PAGE}`}${path}`, key = `${place}?v=${encodeURIComponent(version)}`;
  // there is none without https
  const cache = typeof caches === "undefined" ? null : await caches.open(KEPT).catch(() => null), kept = await cache?.match(key).catch(() => undefined);
  if (kept) return kept.arrayBuffer();
  const answer = await fetch(url, { signal: within(FILE_MS) });
  if (!answer.ok) throw new Error(`${path} answered ${answer.status}`);
  const bytes = await answer.arrayBuffer();
  try {
    for (const old of await cache?.keys() ?? []) if (new URL(old.url).pathname === new URL(place, location.href).pathname) await cache!.delete(old);
    await cache?.put(key, new Response(bytes));
  } catch (error) { console.warn(error); }
  return bytes;
}

async function listed(): Promise<readonly Font[]> {
  const answer = await fetch("/api/fonts", { signal: within(LIST_MS) });
  // an Ovis from before has none
  if (answer.status === 404) return [];
  if (!answer.ok) throw new Error(`/api/fonts answered ${answer.status}`);
  return ((await answer.json()) as { fonts: Font[] }).fonts;
}

/** By their file and version: one that is no font is not asked for again, nor one that did not come so many times. */
const faces = new Map<string, Promise<boolean>>(), fails = new Map<string, number>(), TRIES = 3;
const add = (font: Font): Promise<boolean> => {
  const key = `${font.file} ${font.version}`, failed = fails.get(key) ?? 0;
  if (failed === TRIES) return Promise.resolve(false);
  const coming = faces.get(key) ?? bytesOf(font).then(async (bytes) => {
    const face = new FontFace(font.family, bytes, { weight: String(font.weight), style: font.style });
    if (!await face.load().then(() => true, () => false)) { console.warn(`${font.file} is no font`); return false; }
    document.fonts.add(face);
    return true;
  }).catch((error: unknown) => { faces.delete(key); fails.set(key, failed + 1); throw error; });
  faces.set(key, coming);
  return coming;
};

/**
 * The fonts among `wanted`, as a style names them, that the PC of this page has for its devices: a phone has none of a
 * PC's own. `came` hears of each file once the page draws with it, the others may be long after it. Where the PC is not
 * reached it is asked again for as long as that takes; a file that does not come over a line that is there is
 * megabytes each time, and soon left alone.
 */
export async function fontsOfPc(wanted: string, came?: () => void): Promise<void> {
  const names = new Set(wanted.split(",").map(plain)), here = new Set<string>();
  for (let wait = AGAIN_MS; ; wait = Math.min(2 * wait, MOST_MS)) {
    try {
      const all = await Promise.allSettled((await listed()).filter(({ family }) => names.has(plain(family))).map(async (font) => {
        if (await add(font) && !here.has(font.file)) { here.add(font.file); came?.(); }
      })), missing = all.find((one) => one.status === "rejected");
      if (!missing) return;
      throw missing.reason;
    } catch (error) {
      console.warn(error);
      await new Promise((done) => setTimeout(done, wait));
    }
  }
}
