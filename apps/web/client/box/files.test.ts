import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { Pane } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { oneWay } = await import("./first.ts"), { addressOf, alike, fixed, folderOf, isIn, linkToFile, nameOf, placed, wholePath, withoutPart } = await import("./files.ts"), { read } = await import("./read.ts");

const asked = spyOn(globalThis, "fetch");
afterEach(() => { asked.mockReset(); });

it("tells a file from the line in it", () => {
  expect(["a/b.ts:12", "a/b.ts:12:5", "a/b.ts#L12-L20", "C:\\a\\b.ts", "a/12"].map(placed)).toEqual([
    { path: "a/b.ts", line: 12 }, { path: "a/b.ts", line: 12 }, { path: "a/b.ts", line: 12 }, { path: "C:\\a\\b.ts", line: null }, { path: "a/12", line: null },
  ]);
});

it("takes the heading a link names off its file, and leaves a line of it", () => {
  expect(["docs/guide.md#a-heading", "a.ts#L12", "a.ts#L12-L20", "C#/a.md", "notes#1.md"].map(withoutPart)).toEqual(["docs/guide.md", "a.ts#L12", "a.ts#L12-L20", "C#/a.md", "notes#1.md"]);
  expect(["~/a", "~", "~a.md", "C:\\a", "C:a"].map((path) => wholePath({ folder: "/x" } as Pane, path))).toEqual(["~/a", "~", "/x/~a.md", "C:\\a", "/x/C:a"]);
});

it("tells the folder of a file, also of one that stands at the root", () => {
  expect(["/README.md", "/a/b.ts", "a.ts", "C:\\a.ts", "C:\\x\\a.ts", "/a/b/", "a/b/"].map(folderOf)).toEqual(["/", "/a", "", "C:", "C:\\x", "/a", "a"]);
});

it("shows the chat whatever a file in it is called", () => {
  const pc = { address: "" } as PcView;
  expect(addressOf(pc, "p", "a/bad\uD800.ts")).toBe(`/pane/p/file/${encodeURIComponent("a/bad\uFFFD.ts")};${encodeURIComponent("a/bad\uFFFD.ts")}`);
  // how it wrote a name goes along, where it may have left out folders, and stays there once the pane's own is known
  expect([addressOf(pc, "p", "b.ts:3", "/x/docs"), addressOf(pc, "p", "/x/b.ts:3", "/x/docs")]).toEqual(["/pane/p/file/%2Fx%2Fdocs%2Fb.ts%3A3;b.ts", "/pane/p/file/%2Fx%2Fb.ts%3A3"]);
  expect([fixed({ folder: "/x" } as Pane, "file/b.ts%3A3;b.ts"), fixed({ folder: "/x" } as Pane, "file/b.ts"), fixed({ folder: "/x" } as Pane, "web/a%3Bb")]).toEqual(["file/%2Fx%2Fb.ts%3A3;b.ts", "file/%2Fx%2Fb.ts", "web/a%3Bb"]);
  // up from the folder of the text, not from the pane's
  expect(addressOf(pc, "p", "..", "/x/docs")).toBe("/pane/p/file/%2Fx%2Fdocs%2F..;..");
  expect(placed(decodeURIComponent(linkToFile(pc, "p", "report:12").split("/").at(-1)!)).path).toBe("report:12");
  expect(nameOf(`${"/".repeat(100_000)}a.ts`)).toBe("a.ts");
});

it("lets nobody edit a text whose lines end in more than one way, as saving it would change them all, and keeps the mark at its start", async () => {
  const opened = async (text: string) => {
    asked.mockResolvedValueOnce(new Response(text, { headers: { "content-type": "text/plain; charset=utf-8", etag: '"1"', allow: "GET, PUT" } }));
    return read("", "p", "a.txt");
  };
  expect(await opened("\ufeffone\r\ntwo\r\n")).toEqual({ kind: "text", text: "\ufeffone\ntwo\n", tag: '"1"', size: 13, ends: "\r\n", editable: true });
  expect(await opened("one\r\ntwo\n")).toMatchObject({ editable: false });
  expect(await opened("one\rtwo")).toMatchObject({ editable: false });
});

it("says how large a file is that it does not show as a text, also where that comes without its length, as a long one does", async () => {
  const sized = async (headers: Record<string, string>): Promise<unknown> => {
    asked.mockResolvedValueOnce(new Response(null, { headers: { "content-type": "video/mp4", etag: '"1"', ...headers } }));
    return await read("", "p", "a.mp4");
  };
  const named = (size: number): Record<string, string> => ({ "content-disposition": `inline; filename*=UTF-8''a%3B%20size%3D1.mp4; size=${size}` });
  expect([await sized(named(9_437_184)), await sized({ ...named(0), "content-length": "0" }), await sized({ "content-length": "7" })]).toEqual([9_437_184, 0, 7].map((size) => ({ kind: "video", tag: '"1"', size })));
  // the length of what is packed is another one, and an older PC says none of a long file
  expect([await sized({ "content-length": "7", "content-encoding": "gzip" }), await sized({})]).toEqual(Array(2).fill({ kind: "video", tag: '"1"' }));
});

describe("a long text", () => {
  const MOST = 8 * 1024 * 1024, answers = (body: BodyInit, headers: Record<string, string>, status = 200) => asked.mockResolvedValueOnce(new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", etag: '"1"', allow: "GET", ...headers } }));
  const refused = () => asked.mockResolvedValueOnce(Response.json({ error: { code: "too_large", message: "" } }, { status: 413 }));

  it("is asked for by its beginning, which ends with a whole line and says how much it is of", async () => {
    refused();
    answers("one\ntwo\nthr", { "content-range": `bytes 0-10/${3 * MOST}` }, 206);
    expect(await read("", "p", "a.log")).toEqual({ kind: "text", text: "one\ntwo\n", tag: '"1"', size: 3 * MOST, ends: "\n", editable: false, of: [8, 3 * MOST] });
    expect(asked.mock.calls.map(([, init]) => (init!.headers as Record<string, string>)["range"])).toEqual([undefined, `bytes=0-${MOST - 1}`]);
  });

  it("that an older PC gives only in part is there whole when all of it came", async () => {
    refused();
    answers("one\ntwo", { "content-range": "bytes 0-6/7" }, 206);
    expect(await read("", "p", "a.log")).toMatchObject({ text: "one\ntwo" });
    refused();
    answers("one\ntwo", { "content-range": "bytes 0-6/7" }, 206);
    expect("of" in await read("", "p", "a.log")).toBe(false);
  });

  it("of more lines than a box has room for ends there, and so does one of a line without an end", async () => {
    const lines = 400_000;
    answers("\n".repeat(lines), { allow: "GET, PUT" });
    const all = await read("", "p", "a.log");
    expect([all.kind === "text" && all.text.length, all.kind === "text" && all.editable, "of" in all]).toEqual([lines, true, false]);
    answers("\n".repeat(2 * lines), { allow: "GET, PUT" });
    const some = await read("", "p", "a.log");
    expect(some.kind === "text" && [some.text.length, some.editable, some.of]).toEqual([lines, false, [lines, 2 * lines]]);
    answers(`{\n${"1".repeat(5_000_000)}`, {});
    const one = await read("", "p", "a.json");
    expect(one.kind === "text" && [one.text.length, one.of]).toEqual([2 + 2 ** 21, [2 + 2 ** 21, 5_000_002]]);
  });

  it("stays while the PC cannot read it, and goes when it says why; no answer of the PC is none here either", async () => {
    answers("one", {});
    const before = await read("", "p", "a.log");
    asked.mockResolvedValueOnce(Response.json({ error: { code: "failed", message: "" } }, { status: 500 }));
    expect(await read("", "p", "a.log", { before })).toBe(before);
    for (const status of [502, 503, 504]) {
      asked.mockResolvedValueOnce(Response.json({ error: { code: "machine_timeout", message: "" } }, { status }));
      expect(await read("", "p", "a.log").catch(() => "none")).toBe("none");
    }
    asked.mockResolvedValueOnce(Response.json({ error: { code: "secret", message: "" } }, { status: 403 }));
    expect(await read("", "p", "a.log", { before })).toMatchObject({ kind: "none", why: "secret" });
  });
});

it("reads the letters the PC names, without the mark before them, and none again while the PC says that it is the same", async () => {
  asked.mockResolvedValueOnce(new Response(new Uint8Array([0xb0, 0xa1, 0x0d, 0x0a]), { headers: { "content-type": "text/plain; charset=euc-kr", etag: '"k"', allow: "GET" } }));
  const old = await read("", "p", "a.txt");
  expect(old).toMatchObject({ kind: "text", text: "가\n", editable: false });
  asked.mockResolvedValueOnce(new Response(new Uint8Array([0xff, 0xfe, 0x00, 0xac]), { headers: { "content-type": "text/plain; charset=utf-16le", etag: '"u"', allow: "GET" } }));
  expect(await read("", "p", "a.txt")).toMatchObject({ text: "가" });
  asked.mockResolvedValueOnce(new Response(null, { status: 304, headers: { etag: '"k"' } }));
  expect(await read("", "p", "a.txt", { before: old })).toBe(old);
  expect(asked.mock.calls.at(-1)![1]!.headers).toEqual({ "if-none-match": '"k"' });
  // a picture that the browser could not fetch is another one then, which it fetches again (file.tsx)
  const picture = { kind: "image", tag: '"p"' } as const;
  asked.mockResolvedValueOnce(new Response(null, { status: 304 }));
  const now = await read("", "p", "a.png", { before: picture });
  expect([now, now === picture]).toEqual([picture, false]);
  asked.mockResolvedValueOnce(new Response("a", { headers: { "content-type": "text/plain; charset=utf-8", etag: '"k"', allow: "GET, PUT" } }));
  expect(await read("", "p", "a.txt", { before: old, anew: true })).toMatchObject({ text: "a", editable: true });
  expect(asked.mock.calls.at(-1)![1]!.headers).toEqual({});
  // the moment in which a file is replaced takes nothing away
  const moved = () => asked.mockResolvedValueOnce(Response.json({ error: { code: "moved", message: "The file was moved just now" } }, { status: 409 }));
  moved();
  expect(await read("", "p", "a.txt", { before: old })).toBe(old);
  moved();
  expect(await read("", "p", "a.txt")).toMatchObject({ kind: "none", why: "moved" });
});

it("a path of Windows is the same with either slash, and on Linux a backslash is a letter of a name", () => {
  expect(["C:\\shop\\a.ts", "C:/shop//a.ts", "\\\\nas\\shop\\a.ts", "//nas/shop/a.ts"].map(alike)).toEqual(["C:/shop/a.ts", "C:/shop/a.ts", "/nas/shop/a.ts", "/nas/shop/a.ts"]);
  expect([alike("/shop/a\\b.ts"), alike("/shop//a/b.ts")]).toEqual(["/shop/a\\b.ts", "/shop/a/b.ts"]);
});

it("knows the folder that a file is in, however Windows or a person writes the way there", () => {
  const within = ([folder, path]: readonly [string, string]): boolean => isIn(folder, path);
  expect(([["/srv/shop", "/srv/shop/a.md"], ["/srv/shop/", "/srv/shop"], ["/", "/a.md"], ["C:\\Repo", "c:/repo/docs\\a.md"], ["/home/me/shop", "~/shop/a.md"], ["C:\\Users\\Me\\Shop", "~/shop/a.md"], ["/root", "~/a.md"], ["C:\\Users\\me\\repo", "~\\repo\\a.md"], ["\\\\wsl$\\Ubuntu\\srv", "//WSL$/ubuntu/srv/a.md"], ["/srv/shop", "/srv/shop/docs/../src/./a.ts"], ["/srv", "/srv/shop/../../srv/a.md"], ["C:\\Repo", "C:\\repo\\docs\\..\\a.md"], ["/", "/../a.md"]] as const).map(within)).toEqual(Array(13).fill(true));
  expect(([["/srv/shop", "/srv/shopping/a.md"], ["", "/a.md"], ["/srv/Shop", "/srv/shop/a.md"], ["/home/me/shop", "~/other/a.md"], ["C:\\repo", "D:\\repo\\a.md"], ["/srv/shop/docs", "/srv/shop/docs/../src/a.ts"], ["C:\\repo\\docs", "C:\\repo\\docs\\..\\a.md"], ["/home/me/shop", "~/../shop/a.md"]] as const).map(within)).toEqual(Array(8).fill(false));
});

it("knows one file by every way to write its path", () => {
  for (const [one, ...others] of [["/home/me/shop/a.ts", "~/shop/a.ts", "/home/me/shop/src/../a.ts", "/home/me/shop//a.ts"], ["C:\\Users\\me\\a.ts", "c:/users/Me/A.ts", "~\\a.ts"]] as const) expect(others.map((other) => oneWay(other))).toEqual(others.map(() => oneWay(one)));
  expect([oneWay("~/Shop/A.ts", "C:\\Users\\me"), oneWay("//nas/Shop/a.ts", "C:\\Users\\me")]).toEqual([oneWay("C:\\Users\\me\\shop\\a.ts"), oneWay("\\\\nas\\shop\\a.ts")]);
  expect(oneWay("/srv/A.ts")).not.toBe(oneWay("/srv/a.ts"));
});
