import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

/** No server has this name: whatever is asked for there comes out of the app, or is not there. */
const CARRIED = "https://carried.invalid";

/**
 * The release that a desktop app carries in `folder`: the files it has on GitHub, the programs among them compressed
 * (`<name>.zst`). The installer reads them as it reads GitHub's (scripts/server-install.ts), so what comes with the app is
 * held to the same signature, and a PC sets Ovis up with no connection.
 */
export function carriedRelease(folder: string): { readonly releases: string; readonly fetchFile: typeof fetch } {
  const read = (name: string): Uint8Array<ArrayBuffer> | null => {
    const file = join(folder, name);
    if (existsSync(file)) return new Uint8Array(readFileSync(file));
    return existsSync(`${file}.zst`) ? new Uint8Array(Bun.zstdDecompressSync(readFileSync(`${file}.zst`))) : null;
  };
  const answer = (input: string | URL | Request): Response => {
    const { origin, pathname } = new URL(input instanceof Request ? input.url : input), bytes = origin === CARRIED ? read(basename(pathname)) : null;
    return bytes ? new Response(bytes) : new Response(null, { status: 404 });
  };
  return { releases: CARRIED, fetchFile: Object.assign(async (input: string | URL | Request) => answer(input), { preconnect: () => {} }) };
}
