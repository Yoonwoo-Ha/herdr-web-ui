import { afterAll, beforeAll, expect, it, spyOn } from "bun:test";
import * as disk from "node:fs/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import { Failure, Piece } from "../wire/v1.ts";
import { createNext } from "./index.ts";
import type { Runtime } from "./runtime.ts";

// somebody's own folder for files is not one for these
const root = mkdtempSync(join(tmpdir(), "upload-")), own = process.env["OVIS_PASTE_DIR"];
beforeAll(() => { delete process.env["OVIS_PASTE_DIR"]; });
afterAll(() => { rmSync(root, { recursive: true, force: true }); if (own !== undefined) process.env["OVIS_PASTE_DIR"] = own; });

/** What a disk says as it does not take a file, and what whoever sent that is told of it. */
const SAYS = { ENOSPC: "no_room", EDQUOT: "no_room", EACCES: "not_allowed", EPERM: "not_allowed", EROFS: "not_allowed", EIO: "failed", ENOTDIR: "failed", EMFILE: "failed" } as const;
it("says why a file could not be kept, at whichever step and in however many pieces it came, and keeps it once there is room (#4612)", async () => {
  let nth = 0;
  await fc.assert(fc.asyncProperty(fc.constantFrom(...Object.keys(SAYS) as (keyof typeof SAYS)[]), fc.constantFrom("mkdir", "open", "write", "write less"), fc.integer({ min: 1, max: 4 }), fc.nat(3), async (code, step, pieces, fails) => {
    const home = join(root, String(nth++)), of = crypto.randomUUID(), whole = Buffer.from("0123456789abcdef".repeat(pieces));
    const next = createNext({ kind: "herdr", read: async () => ({ version: "1", workspaces: [], tabs: [], panes: [], marks: new Map() }), running: async () => ({ folder: join(home, "shop"), processes: [], session: null }) } as unknown as Runtime, join(home, "state"));
    const sends = async (at: number): Promise<{ status: number; said: unknown }> => {
      const answer = (await next.fetch(new Request(`http://pc/v1/panes/p/pieces?${new URLSearchParams({ name: "shot.png", of, by: "me", sum: "", size: String(whole.length), at: String(at) })}`, { method: "POST", body: whole.subarray(at, at + 16) })))!;
      return { status: answer.status, said: await answer.json() };
    };
    try {
      const last = 16 * (pieces - 1), isFull = fails % pieces, refuses = (): never => { throw Object.assign(new Error(`${code}: the disk does not take it`), { code }); };
      for (let at = 0; at <= last; at += 16) {
        if (at === 16 * isFull) {
          const { open } = disk, { status, said } = await (async () => {
            const less = async () => ({ bytesWritten: 0, buffer: new Uint8Array() });
            using _ = step.startsWith("write") ? spyOn(disk, "open").mockImplementation(async (...given) => { const file = await open(...given); file.write = (step === "write" ? refuses : less) as unknown as typeof file.write; file.writeFile = refuses; return file; }) : spyOn(disk, step as "mkdir").mockImplementation(refuses);
            return await sends(at);
          })();
          // a folder that is there already needs nothing any more
          if (status !== 200) expect([status, Failure.parse(said).error.code]).toEqual([500, step === "write less" ? "no_room" : SAYS[code]]); else expect(step).toBe("mkdir");
        }
        expect(Piece.parse((await sends(at)).said).there).toBe(Math.min(at + 16, whole.length));
      }
    } finally { await next.stop(); }
  }), { numRuns: 60, examples: [["ENOSPC", "write", 1, 0], ["EIO", "write less", 2, 1], ["EACCES", "mkdir", 1, 0]] });
}, 20_000);
