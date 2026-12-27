import { afterEach, expect, it, jest, spyOn } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import * as disk from "node:fs/promises";
import { join } from "node:path";
import { withEnv, withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { Downloads, downloadsFolder, written } from "./page-downloads.ts";
import type { PageNote } from "./page-notes.ts";

afterEach(() => { jest.useRealTimers(); });

const GB = 1024 ** 3;
type Told = Omit<PageNote, "id">;

/** The folder of a PC, and a Chrome that saves there as it was measured to: under a name of its own, which ends in `.crdownload` until all of it is there. */
function pc(folder: string) {
  const hears = new Map<string, (params: Record<string, unknown>) => void>(), called: [method: string, params: unknown][] = [], notes: Told[] = [];
  let kept = 0, begun = 0;
  const chrome = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      called.push([method, params]);
      if (method === "Browser.cancelDownload") hears.get("Browser.downloadProgress")!({ guid: params["guid"], state: "canceled", receivedBytes: 0, totalBytes: 0 });
      return {};
    },
    on: (method: string, listener: (params: Record<string, unknown>) => void) => { hears.set(method, listener); return () => hears.delete(method); },
  };
  const downloads = new Downloads(chrome, folder, () => { kept += 1; return () => { kept -= 1; }; });
  const page = { context: undefined as string | undefined, begins: () => ++begun, notes: (note: Told) => { notes.push(note); } };
  const comes = (guid: string, receivedBytes = 0, totalBytes = 0): void => hears.get("Browser.downloadProgress")!({ guid, state: "inProgress", receivedBytes, totalBytes });
  return {
    downloads, page, notes, called, comes,
    begins: (guid: string, suggestedFilename: string, isKnown = true) => {
      writeFileSync(join(folder, `${guid}.crdownload`), "");
      downloads.begins({ guid, suggestedFilename, frameId: "page" }, isKnown ? page : undefined);
    },
    /** all of it is there */
    done: (guid: string, text = guid) => {
      writeFileSync(join(folder, guid), text);
      hears.get("Browser.downloadProgress")!({ guid, state: "completed", receivedBytes: text.length, totalBytes: text.length });
    },
    /** how many keep the browser */
    kept: () => kept,
    there: () => readdirSync(folder).filter((name) => !name.endsWith(".crdownload")).sort(),
  };
}
const until = async (so: () => boolean): Promise<void> => {
  const deadline = Date.now() + 2_500;
  while (!so() && Date.now() < deadline) await Bun.sleep(5);
};

it("puts a file into the folder under its own name, or beside one that has that, and says where it is", () => withTempDir("ovis-down-", async (folder) => {
  writeFileSync(join(folder, "report.zip"), "of before");
  const { begins, done, notes, there, kept } = pc(folder);
  for (const [guid, name] of [["a", "report.zip"], ["b", "report.zip"], ["c", "보고서"], ["d", "in/a:folder.txt"], ["e", "con.txt"]] as const) {
    begins(guid, name);
    expect([notes.at(-1)!.kind, kept()]).toEqual(["saving", 1]);
    done(guid);
    await until(() => kept() === 0);
  }
  const names = ["report (1).zip", "report (2).zip", "보고서", "in_a_folder.txt", "_con.txt"];
  expect(notes.filter(({ kind }) => kind === "saved")).toEqual(names.map((name) => ({ kind: "saved", name, folder })));
  expect([there(), kept()]).toEqual([[...names, "report.zip"].sort(), 0]);
  expect(["report.zip", "report (2).zip"].map((name) => readFileSync(join(folder, name), "utf8"))).toEqual(["of before", "b"]);
}));

it("has a file there whole under its name at once, so that nothing which somebody else puts there meanwhile is written over", () => withTempDir("ovis-down-", async (folder) => {
  const { begins, done, there, kept } = pc(folder), path = join(folder, "report.zip");
  begins("a", "report.zip");
  done("a");
  /** another program, which takes a file without anything in it for none */
  let theirs = false;
  while (kept() > 0) {
    if (existsSync(path) && statSync(path).size === 0) { writeFileSync(path, "theirs"); theirs = true; }
    await new Promise((turn) => setImmediate(turn));
  }
  expect([theirs, there(), readFileSync(path, "utf8")]).toEqual([false, ["report.zip"], "a"]);
}));

/** A disk that says no by that code. */
const fails = (code: string) => async (): Promise<never> => { throw Object.assign(new Error(code), { code }); };

it("puts it there also on a disk without hard links, and beside what has its name", () => withTempDir("ovis-down-", async (folder) => {
  using none = spyOn(disk, "link").mockImplementation(fails("EPERM"));
  writeFileSync(join(folder, "report.zip"), "of before");
  const { begins, done, notes, there, kept } = pc(folder);
  begins("a", "report.zip");
  done("a");
  await until(() => kept() === 0);
  expect(none).toHaveBeenCalled();
  expect([notes.at(-1), there(), readFileSync(join(folder, "report.zip"), "utf8"), readFileSync(join(folder, "report (1).zip"), "utf8")]).toEqual([{ kind: "saved", name: "report (1).zip", folder }, ["report (1).zip", "report.zip"], "of before", "a"]);
}));

// Windows may let nobody put another file in the place of one that is open
it.skipIf(process.platform === "win32")("keeps its own name on such a disk where somebody else has a file in its place by the time that it is there, or where it finds no room, and leaves only what is whole", () => withTempDir("ovis-down-", async (folder) => {
  const { begins, done, notes, there, kept } = pc(folder), { open } = disk, text = (name: string): string => readFileSync(join(folder, name), "utf8");
  let made = (_path: string, _file: disk.FileHandle): void => undefined;
  using _ = spyOn(disk, "link").mockImplementation(fails("EPERM"));
  using __ = spyOn(disk, "open").mockImplementation(async (path, ...how) => { const file = await open(path, ...how); made(String(path), file); return file; });
  const saves = async (guid: string, name: string): Promise<void> => { begins(guid, name); done(guid); await until(() => kept() === 0); };
  made = (path) => { writeFileSync(join(folder, "theirs"), "theirs"); renameSync(join(folder, "theirs"), path); };
  await saves("a", "report.zip");
  expect([notes.at(-1), there(), text("report.zip"), text("a")]).toEqual([{ kind: "saved", name: "a", folder }, ["a", "report.zip"], "theirs", "a"]);
  made = (_, file) => { file.writeFile = fails("ENOSPC"); };
  await saves("b", "cv.pdf");
  expect([notes.at(-1), there(), text("b")]).toEqual([{ kind: "saved", name: "b", folder }, ["a", "b", "report.zip"], "b"]);
}));

it("stops one that is too large, by what its server says of it or once so much has come, and leaves nothing of it", () => withTempDir("ovis-down-", async (folder) => {
  const { begins, comes, notes, called, there, kept } = pc(folder);
  begins("a", "a.iso");
  comes("a", 0, 2 * GB);
  expect(called).toEqual([]);
  comes("a", 1, 2 * GB + 1);
  begins("b", "b.iso");
  // it does not say how large it is
  comes("b", 2 * GB + 1, 0);
  await until(() => kept() === 0);
  expect(called).toEqual(["a", "b"].map((guid) => ["Browser.cancelDownload", { guid }]));
  expect(notes.filter(({ kind }) => kind !== "saving")).toEqual(["a.iso", "b.iso"].map((name) => ({ kind: "large", name, most: 2 * GB })));
  expect([readdirSync(folder), there(), kept()]).toEqual([[], [], 0]);
}));

it("begins only so many between two things that somebody does there, in a profile of its own too, and none that nobody would hear of", () => withTempDir("ovis-down-", async (folder) => {
  const { begins, done, notes, called, there, page, kept } = pc(folder);
  page.context = "fresh";
  for (let n = 1; n <= 11; n++) begins(`n${n}`, `${n}.txt`);
  expect(called).toEqual([["Browser.cancelDownload", { guid: "n11", browserContextId: "fresh" }]]);
  // it is so small that it is there all the same
  done("n10");
  begins("nobody's", "x.txt", false);
  await until(() => kept() === 9);
  expect(notes.slice(10)).toEqual([{ kind: "many", name: "11.txt", most: 10 }, { kind: "saved", name: "10.txt", folder }]);
  expect([called.at(-1), there(), kept()]).toEqual([["Browser.cancelDownload", { guid: "nobody's" }], ["10.txt"], 9]);
}));

it("says that one was not saved of which nothing has come for long, that its page's own server has broken off, or whose browser is gone", () => withTempDir("ovis-down-", async (folder) => {
  jest.useFakeTimers();
  const { downloads, begins, comes, notes, called, kept } = pc(folder);
  for (const guid of ["slow", "stuck", "left"]) begins(guid, `${guid}.zip`);
  jest.advanceTimersByTime(119_000);
  comes("slow", 5);
  comes("left", 5);
  jest.advanceTimersByTime(119_000);
  expect(called).toEqual([["Browser.cancelDownload", { guid: "stuck" }]]);
  comes("slow", 9);
  downloads.drops();
  jest.useRealTimers();
  await until(() => kept() === 0);
  expect(notes.slice(3).map(({ kind, name }) => `${kind} ${name}`).sort()).toEqual(["unsaved left.zip", "unsaved slow.zip", "unsaved stuck.zip"]);
  expect([readdirSync(folder), kept()]).toEqual([[], 0]);
}));

it.skipIf(process.platform === "win32")("takes the folder that the desktop of the PC has for downloads, and writes it as somebody there does", () => withTempDir("ovis-down-", (home) => {
  const says = (line: string): string => { writeFileSync(join(home, ".config", "user-dirs.dirs"), `# made by xdg-user-dirs-update\nXDG_DESKTOP_DIR="$HOME/바탕화면"\n${line}\n`); return written(downloadsFolder(home), home); };
  withEnv({ XDG_CONFIG_HOME: undefined }, () => {
    expect(downloadsFolder(home)).toBe(join(home, "Downloads"));
    mkdirSync(join(home, ".config"));
    expect(says('XDG_DOWNLOAD_DIR="$HOME/다운로드"')).toBe("~/다운로드");
    expect(says('XDG_DOWNLOAD_DIR="/data/in"')).toBe("/data/in");
    for (const none of ["", '#XDG_DOWNLOAD_DIR="$HOME/x"', 'XDG_DOWNLOAD_DIR="x"', "XDG_DOWNLOAD_DIR="]) expect(says(none)).toBe("~/Downloads");
  });
  expect(written(`${home}s/Downloads`, home)).toBe(`${home}s/Downloads`);
}));
