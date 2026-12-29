import { expect, it } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Receipts, type Result } from "./receipts.ts";

it("acts once for a request, also after a restart, and not at all for one a crash cut off", async () => {
  const folder = mkdtempSync(join(tmpdir(), "receipts-"));
  try {
    const file = join(folder, "requests.jsonl");
    let acts = 0;
    const act = async (): Promise<Result> => { acts++; await Bun.sleep(1); return { result: "gone", now: null }; };
    const first = new Receipts(file);
    const gone = { request: "a", result: "gone", now: null } as const;
    expect(await Promise.all([first.once("a", act), first.once("a", act)])).toEqual([gone, gone]);
    // Ovis ends while it types
    void first.once("b", () => new Promise(() => {}));
    appendFileSync(file, '{"request":"c');
    const second = new Receipts(file);
    expect([await second.once("a", act), await second.once("b", act)]).toEqual([gone, { request: "b", result: "unclear" }]);
    expect(acts).toBe(1);
    // cut off before it was written down whole, so before anything was typed for it
    const cut = { ...gone, request: "c" };
    expect([await second.once("c", act), await new Receipts(file).once("c", act), acts]).toEqual([cut, cut, 2]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("types nothing while it cannot read what was kept, or write it down", async () => {
  let acts = 0;
  for (const file of ["/dev/null/requests.jsonl", "/nowhere/requests.jsonl"]) {
    expect(await new Receipts(file).once("a", async () => { acts++; return { result: "delivered" }; })).toEqual({ request: "a", result: "refused", why: "failed" });
  }
  expect(acts).toBe(0);
});

it("keeps what became of a request that went another way, also where it cannot write that down", async () => {
  const folder = mkdtempSync(join(tmpdir(), "receipts-")), act = (): never => { throw new Error("It is not done again"); }, went = { request: "a", result: "delivered" } as const;
  try {
    const file = join(folder, "requests.jsonl");
    // no file can be read there, and in the other none can be written
    for (const place of ["/nowhere/requests.jsonl", "/dev/null/requests.jsonl", file]) {
      const receipts = new Receipts(place);
      receipts.tell("a", { result: "delivered" });
      expect(await receipts.once("a", act)).toEqual(went);
    }
    expect(await new Receipts(file).once("a", act)).toEqual(went);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
