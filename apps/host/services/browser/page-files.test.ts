import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { PageFiles } from "./page-files.ts";

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

/** The fields of a page whose Chrome answers at once, but for what `takes` does with files that a field is given. `none` hears of one that is told that it gets none, and `changed` of each change. */
function fields(takes: () => Promise<void> = async () => undefined, none?: (method: string) => void, changed: () => void = () => undefined, Files = PageFiles) {
  const hears = new Map<string, (params: Record<string, unknown>) => void>(), wants = { from: "jobs.example", takes: "", many: true, folder: false };
  const chrome = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      if (String(params["functionDeclaration"]).includes('"cancel"')) none?.(method);
      return method === "DOM.resolveNode" ? { object: { objectId: "node" } } : method === "Runtime.callFunctionOn" ? { result: { value: wants } } : { executionContextId: 1 };
    },
    on: (method: string, listener: (params: Record<string, unknown>) => void) => { hears.set(method, listener); return () => hears.delete(method); },
  };
  const files = new Files(chrome, "page", takes, changed);
  files.hears("session");
  return {
    files,
    ask: async (backendNodeId: number): Promise<string> => { hears.get("Page.fileChooserOpened")!({ frameId: "page", backendNodeId }); await files.known(); return files.asked()!.id; },
  };
}
const MINUTE = 60_000;

it("says that a page has no more use for a file only some time after that went, and not while somebody is back there", async () => {
  const { files, ask } = fields(), gone: string[] = [];
  await files.gives(await ask(1), ["/a"], "one", () => gone.push("a"));
  jest.advanceTimersByTime(60 * MINUTE);
  files.comes("two");
  await files.gives(await ask(2), ["/b"], "two", () => gone.push("b"));
  jest.advanceTimersByTime(9 * MINUTE);
  // back, and on again later: it is kept for as long once more
  files.comes("one");
  jest.advanceTimersByTime(9 * MINUTE);
  files.comes("three");
  expect(gone).toEqual([]);
  jest.advanceTimersByTime(MINUTE);
  expect(gone).toEqual(["b"]);
  files.comes("four");
  jest.advanceTimersByTime(9 * MINUTE);
  expect(gone).toEqual(["b", "a"]);
  jest.advanceTimersByTime(60 * MINUTE);
  expect(gone).toEqual(["b", "a"]);
});

it("names what is asked for as no other start of Ovis does: a file that was sent for a field of before is given to none of now", async () => {
  const asked = async (start: string): Promise<string[]> => {
    const its: typeof import("./page-files.ts") = await import(`./page-files.ts?${start}`), { ask } = fields(undefined, undefined, undefined, its.PageFiles);
    return [await ask(1), await ask(2)];
  };
  expect(new Set([...await asked("before"), ...await asked("now")]).size).toBe(4);
});

it("has no more use for any file once it is closed, and no timer left", async () => {
  const { files, ask } = fields(), gone: string[] = [];
  for (const name of ["a", "b"]) await files.gives(await ask(1), [name], "one", () => gone.push(name));
  files.comes("two");
  expect(jest.getTimerCount()).toBe(2);
  files.ends();
  expect([gone, jest.getTimerCount()]).toEqual([["a", "b"], 0]);
});

it("keeps asking for a file that the field did not take, and nobody is told then that it is not needed", async () => {
  let takes = false;
  const { files, ask } = fields(async () => { if (!takes) throw new Error("Could not find node with given id"); }), gone: string[] = [], id = await ask(1);
  expect(await files.gives(id, ["/a"], "one", () => gone.push("a"))).toBe(false);
  expect(files.asked()?.id).toBe(id);
  files.ends();
  expect(gone).toEqual([]);
  takes = true;
  expect(await files.gives(id, ["/a"], "one", () => gone.push("a"))).toBe(true);
});

it("gives a field one answer: it asks no more once files are on their way to it, unless Chrome refuses these", async () => {
  const taken: PromiseWithResolvers<void>[] = [], cancels: string[] = [], told: (string | undefined)[] = [];
  const { files, ask } = fields(() => { const one = Promise.withResolvers<void>(); taken.push(one); return one.promise; }, (method) => cancels.push(method), () => told.push(files.asked()?.id)), gone: string[] = [], id = await ask(1);
  const gives = (name: string) => files.gives(id, [name], "one", () => gone.push(name)), first = gives("/a");
  expect([await gives("/b"), await files.gives(id, [], "one", () => undefined), taken.length]).toEqual([false, false, 1]);
  taken[0]!.reject(new Error("Could not find node with given id"));
  expect(await first).toBe(false);
  // it takes another one then, and is not told that it gets none once that is on its way
  const next = gives("/c");
  files.passes("Input.dispatchMouseEvent", { type: "mousePressed" });
  taken[1]!.resolve();
  expect([await next, taken.length, cancels, told]).toEqual([true, 2, [], [id, undefined, id, undefined]]);
  files.ends();
  expect(gone).toEqual(["/c"]);
});

it("asks for the newest one only, and for none that was given up before it was known", async () => {
  const { files, ask } = fields(), first = await ask(1), second = await ask(2);
  expect(second).not.toBe(first);
  expect(await files.gives(first, ["/a"], "one", () => undefined)).toBe(false);
  const third = ask(3).catch(() => "none");
  files.passes("Input.dispatchMouseEvent", { type: "mousePressed" });
  expect([await third, files.asked()]).toEqual(["none", undefined]);
});
