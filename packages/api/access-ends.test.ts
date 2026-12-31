import { afterEach, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNext, type Host, type Until } from "./index.ts";
import type { Runtime } from "./runtime.ts";
import { Pieces } from "./upload.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

/** A device whose access can end. */
function device() {
  const ends = new Set<() => void>(), until: Until = (end) => { ends.add(end); return () => { ends.delete(end); }; };
  return { until, end: () => { for (const end of ends) end(); }, listens: () => ends.size };
}

/** A PC whose runtime says where a pane works only once it is `free`, and what it was asked to start again. */
function pc() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "next-access-"))), asked = Promise.withResolvers<void>(), free = Promise.withResolvers<void>(), started: (boolean | undefined)[] = [];
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const runtime = { kind: "herdr", read: async () => ({ version: "1", workspaces: [], tabs: [], panes: [], marks: new Map() }), running: async () => { asked.resolve(); await free.promise; return { folder: root, processes: [], session: null }; } } as unknown as Runtime;
  const host = { usage: () => false, hidden: () => null, order: () => [], kept: [], others: () => [], muted: () => false, finish: () => undefined, server: () => undefined, run: () => undefined, stopped: { offers: () => undefined, again: async (_: unknown, access?: AbortSignal) => { asked.resolve(); await free.promise; started.push(access?.aborted); return { panes: [] }; } } } as unknown as Host;
  const next = createNext(runtime, null, host);
  cleanup.push(() => next.stop());
  const kept = (): string[] => existsSync(join(root, ".ovis")) ? readdirSync(join(root, ".ovis")).filter((name) => name !== ".gitignore") : [];
  return { next, asked: asked.promise, free: () => free.resolve(), started, kept };
}
const post = (path: string, body: string | ReadableStream<Uint8Array> = "one"): Request => new Request(`http://pc${path}`, { method: "POST", body });
const piece = (): string => `/v1/panes/p/pieces?name=a.txt&of=${crypto.randomUUID()}&by=w&size=3&at=0`;

for (const [what, path] of [["whole", () => "/v1/panes/p/files?name=a.txt"], ["in pieces", piece]] as const) it(`keeps no file that is sent ${what} once the access of who sends it has ended`, async () => {
  for (const ends of [false, true]) {
    const { next, asked, free, kept } = pc(), phone = device(), answer = next.fetch(post(path()), phone.until);
    await asked;
    if (ends) phone.end();
    free();
    expect([ends, (await answer)!.status, kept().length, phone.listens()]).toEqual(ends ? [true, 403, 0, 0] : [false, 200, 1, 0]);
  }
});

it("leaves nothing of a file whose sender loses their access while it comes, and does not wait for the rest", async () => {
  // of what says to be a picture the beginning is waited for before there is a file, and no more than that
  for (const [name, came, begun] of [["a.txt", 3, 1], ["a.png", 3, 0], ["a.png", 5_000, 1]] as const) {
    const { next, free, kept } = pc(), phone = device();
    let parts!: ReadableStreamDefaultController<Uint8Array>, isLeft = false;
    free();
    const answer = next.fetch(post(`/v1/panes/p/files?name=${name}`, new ReadableStream<Uint8Array>({ start(stream) { parts = stream; }, cancel() { isLeft = true; } })), phone.until);
    parts.enqueue(new Uint8Array(came));
    while (parts.desiredSize! < 1 || kept().length < begun) await Bun.sleep(1);
    expect([name, came, kept().length]).toEqual([name, came, begun]);
    phone.end();
    expect([name, came, (await answer)!.status, kept(), phone.listens(), isLeft]).toEqual([name, came, 403, [], 0, true]);
  }
});

it("keeps nothing of a piece whose sender loses their access while it is written, and what came before it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "next-access-")), pieces = new Pieces(folder), over = new AbortController(), keeps = async (): Promise<string> => "whole";
  cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
  const add = (at: number, access?: AbortSignal) => pieces.add("of-one-file", "", 9, at, new Uint8Array(3), keeps, access);
  /** Ends as the bytes are there: the first look at it is before they are written. */
  const ends = (): AbortSignal => { let looks = 0; return { get aborted() { return looks > 0; }, throwIfAborted() { if (looks++ > 0) throw new Error("no access"); } } as unknown as AbortSignal; };
  await expect(add(0, ends())).rejects.toThrow("no access");
  expect(readdirSync(folder)).toEqual([]);
  expect(await add(0)).toBe(3);
  await expect(add(3, ends())).rejects.toThrow("no access");
  expect(await pieces.there("of-one-file", "", 9)).toBe(3);
  over.abort();
  await expect(add(3, over.signal)).rejects.toThrow();
  expect([await pieces.there("of-one-file", "", 9), await add(3)]).toEqual([3, 6]);
});

it("tells whoever starts agents again that the access of who asked has ended, and asks nobody where it had before", async () => {
  const { next, asked, free, started } = pc(), phone = device(), again = (until: Until) => next.fetch(post("/v1/stopped", JSON.stringify({ restart: "r", do: "start", panes: ["p"] })), until);
  const answer = again(phone.until);
  await asked;
  phone.end();
  free();
  await answer;
  expect(started).toEqual([true]);
  expect((await again((end) => { end(); return () => {}; }))!.status).toBe(403);
  expect(started).toEqual([true]);
});

it("ends what another Ovis passed on for a device by the name it gave that, also where the word comes first, and for no other Ovis", async () => {
  const name = crypto.randomUUID(), path = `/v1/panes/p/files?name=a.txt&access=${name}`;
  const says = async (next: ReturnType<typeof pc>["next"], owner: string, of: string = name): Promise<number> => (await next.fetch(post(`/v1/access/ended?access=${of}`), undefined, owner))!.status;
  for (const [who, status] of [["desk", 403], ["another", 200]] as const) {
    const { next, asked, free, kept } = pc(), answer = next.fetch(post(path), undefined, "desk");
    await asked;
    expect(await says(next, who)).toBe(204);
    free();
    expect([who, (await answer)!.status, kept().length]).toEqual([who, status, status === 200 ? 1 : 0]);
  }
  const { next, free, kept } = pc();
  free();
  expect([await says(next, "desk"), await says(next, "desk", "short")]).toEqual([204, 400]);
  expect([(await next.fetch(post(path), undefined, "desk"))!.status, kept()]).toEqual([403, []]);
});
