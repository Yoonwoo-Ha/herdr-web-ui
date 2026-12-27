import { expect, it, setSystemTime } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keep, Pieces } from "./upload.ts";

const body = (...parts: Uint8Array[]): ReadableStream<Uint8Array> => new ReadableStream({ start(stream) { for (const part of parts) stream.enqueue(part); stream.close(); } });

it("keeps an attached file beside the work, under a name of its own that cannot leave the folder", async () => {
  delete process.env["OVIS_PASTE_DIR"];
  const folder = mkdtempSync(join(tmpdir(), "upload-"));
  try {
    const bytes = new TextEncoder().encode("one");
    const paths = [await keep(folder, "../../나의 그림.png", body(bytes)), await keep(folder, "../../나의 그림.png", body(bytes))];
    for (const path of paths) {
      expect(path!.slice(folder.length)).toMatch(/^[\\/]\.ovis[\\/][\da-f]{8}-나의_그림\.png$/);
      expect(readFileSync(path!, "utf8")).toBe("one");
    }
    expect(paths[0]).not.toBe(paths[1]);
    expect(readFileSync(join(folder, ".ovis/.gitignore"), "utf8")).toBe("*\n");
    // too large: nothing of it stays
    expect(await keep(folder, "big", body(new Uint8Array(20 << 20), new Uint8Array(13 << 20)))).toBeNull();
    expect(readdirSync(join(folder, ".ovis"))).toHaveLength(3);
    // where .ovis is a link to a folder of somebody's, that one is not hidden from Git
    const other = join(folder, "other"), linked = join(folder, "linked");
    for (const path of [other, linked]) await Bun.write(join(path, "there"), "");
    symlinkSync(other, join(linked, ".ovis"));
    await keep(linked, "a", body(bytes));
    expect(readdirSync(other).filter((name) => name === ".gitignore")).toEqual([]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("puts the pieces of a file together, whatever comes twice, too early or after this PC has begun anew", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pieces-")), name = "of-one-file", whole = Buffer.from("one two three");
  const kept: string[] = [], keeps = async (all: ReadableStream<Uint8Array>): Promise<string> => { kept.push(await new Response(all).text()); return "/kept"; };
  try {
    let pieces = new Pieces(folder);
    const add = (at: number, to: number) => pieces.add(name, "", whole.length, at, whole.subarray(at, to), keeps), there = () => pieces.there(name, "", whole.length);
    expect(await there()).toBe(0);
    expect(await add(0, 4)).toBe(4);
    // one before it is missing
    expect(await add(8, 13)).toBe(4);
    pieces = new Pieces(folder);
    expect(await there()).toBe(4);
    expect(await add(0, 3)).toBe(4);
    expect(await add(4, 8)).toBe(8);
    expect(await Promise.all([add(8, 13), add(8, 13)])).toEqual(["/kept", "/kept"]);
    expect(await add(8, 13)).toBe("/kept");
    expect(await there()).toBe("/kept");
    expect(kept).toEqual([whole.toString()]);
    // nobody went on with it
    await pieces.add("left-over", "", 9, 0, whole.subarray(0, 4), keeps);
    utimesSync(join(folder, "left-over-9-"), 0, 0);
    await pieces.add("another", "", 9, 0, whole.subarray(0, 4), keeps);
    expect(readdirSync(folder)).toEqual(["another-9-"]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("keeps a file once, and leaves nothing of it, where a piece comes twice at once and the last one is through before it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pieces-")), whole = Buffer.from("one two"), pieces = new Pieces(folder), kept: string[] = [];
  try {
    // so many others are looked through before the first piece of one goes in, and the last one does not wait for that
    for (let i = 0; i < 300; i++) writeFileSync(join(folder, `other-${i}`), "");
    const add = (at: number) => pieces.add("of-one-file", "", whole.length, at, whole.subarray(at, at + 4), async (all) => { kept.push(await new Response(all).text()); return "/kept"; });
    expect(await add(0)).toBe(4);
    // the one that was asked first may be through first all the same: then there are four of it
    const [first, last] = await Promise.all([add(0), add(4)]);
    expect([[4, "/kept"].includes(first!), last]).toEqual([true, "/kept"]);
    // and nothing of it is left lying there
    expect([kept, readdirSync(folder).filter((name) => name.startsWith("of"))]).toEqual([["one two"], []]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("lets one window send a file at a time, another once that one is silent, and keeps it once", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pieces-")), of = "of-one-file", kept: string[] = [], keeps = async (all: ReadableStream<Uint8Array>): Promise<string> => { kept.push(await new Response(all).text()); return "/kept"; };
  try {
    const pieces = new Pieces(folder), waits = expect.any(Number), send = async (by: string, sum: string, at: number, text: string) => {
      const ends = pieces.begins(of, by);
      if (typeof ends === "number") return { waits: ends };
      try { return await pieces.add(of, sum, 6, at, Buffer.from(text), keeps); } finally { ends(); }
    };
    expect(await send("a", "", 0, "one")).toBe(3);
    const { waits: rest } = await send("b", "", 3, "two") as { waits: number };
    setSystemTime(Date.now() + rest + 1);
    // it was drawn anew there: other bytes, which begin from the first
    expect(await send("b", "x", 0, "ON")).toBe(2);
    expect(await send("a", "", 3, "two")).toEqual({ waits });
    // a piece that was cut ends late, while the next one of the same window is on its way
    const cut = pieces.begins(of, "b") as () => void;
    pieces.begins(of, "b");
    cut();
    setSystemTime(Date.now() + rest + 1);
    expect(await send("a", "", 3, "two")).toEqual({ waits });
    expect(await send("b", "x", 2, "ETWO")).toBe("/kept");
    expect(await send("a", "", 3, "two")).toBe("/kept");
    expect(kept).toEqual(["ONETWO"]);
  } finally { setSystemTime(); rmSync(folder, { recursive: true, force: true }); }
});
