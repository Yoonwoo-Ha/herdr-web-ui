import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pages } from "../../../packages/api/browser.ts";
import { nextOvis } from "./next.ts";
import { setRuntime } from "./runtime.ts";

const NAMES = ["HERDR_SOCKET_PATH", "OVIS_COLLIE", "OVIS_HC_MACHINE", "OVIS_HC_MACHINE_ID"], before = NAMES.map((name) => [name, process.env[name]] as const);
let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "next-pages-")));
  for (const name of NAMES) delete process.env[name];
  // nobody listens there
  process.env["HERDR_SOCKET_PATH"] = join(folder, "herdr.sock");
  setRuntime("herdr");
});
afterEach(() => {
  setRuntime(null);
  for (const [name, was] of before) if (was === undefined) delete process.env[name]; else process.env[name] = was;
  rmSync(folder, { recursive: true, force: true });
});

it("shows and drives the page beside a pane that went to another workspace, which the host knows by another id than the screens", async () => {
  writeFileSync(join(folder, "next-moved.json"), JSON.stringify([{ id: "w1:p1", own: "w2:p5", terminal: "t1" }]));
  const asked: string[] = [], done: [string, string][] = [], words: string[] = [];
  let seen: () => ReadonlyMap<string, unknown> = () => new Map();
  const pages: Pages = {
    shows: (panes) => { seen = panes; },
    tabs: (pane) => pane === "w2:p5" ? [{ id: "bp_1", url: "https://example.com/", title: "Shop", on: true }, { id: "bp_2", url: "https://example.org/", title: "News" }] : [],
    of: (pane) => { asked.push(pane); return pane === "w2:p5" ? { id: "bp_1", held: false, picture: null, page: { url: "https://example.com/", title: "Shop", loading: false, back: false, forward: false, taken: false, driven: false } } : null; },
    does: async (pane, deed) => { done.push([pane, deed.type]); return undefined; },
    gives: async (pane, file) => { done.push([pane, file]); return true; },
    size: async () => {}, listen: () => {}, left: () => [],
  };
  const next = nextOvis(folder, {
    usage: () => false, hidden: () => null, order: () => [], access: () => "all", muted: () => false, mute: () => {}, finish: () => undefined, typed: () => {}, seen: () => {},
    run: () => undefined, server: () => undefined, others: () => [], ask: () => Promise.reject(new Error("There is no other PC")), pages,
  });
  try {
    const wired = next.socket(new URL("http://ovis/v1/panes/w1%3Ap1/browser?viewer=a&width=700&height=500&sharpness=1"), true)!;
    wired.bind({ send: (word) => { if (typeof word === "string") words.push(word); }, close: () => {} });
    expect(words.map((word) => JSON.parse(word) as unknown)).toMatchObject([{ type: "page", page: { title: "Shop" }, tabs: [{ title: "Shop" }, { title: "News" }] }]);
    for (const word of [{ type: "reload" }, { type: "files", file: "its field", files: [] }]) wired.message(JSON.stringify(word));
    for (let turn = 0; turn < 50 && done.length < 2; turn++) await Promise.resolve();
    expect([[...new Set(asked)], done]).toEqual([["w2:p5"], [["w2:p5", "reload"], ["w2:p5", "its field"]]]);
    expect([...seen().keys()]).toEqual(["w2:p5"]);
    wired.close(1000);
  } finally { await next.stop(); }
});
