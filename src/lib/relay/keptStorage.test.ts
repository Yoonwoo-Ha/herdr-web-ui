import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { browserKeptMark, hasKeptMark } from "./keptStorage.ts";

describe("the browser's mark that it held Ovis", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  let jar = "";
  let asks = 0;
  let answer: () => void = () => {};
  let fetched = 0;
  beforeEach(() => {
    for (const key of ["document", "navigator", "fetch"]) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    jar = ""; asks = 0; fetched = 0;
    // one cookie is all this jar holds: a write with Max-Age=0 removes it, as a browser's does
    Object.defineProperty(globalThis, "document", { configurable: true, value: {
      get cookie() { return jar; },
      set cookie(line: string) { jar = /Max-Age=0/.test(line) ? "" : line.split(";")[0]!; },
    } });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { storage: { persisted: async () => false, persist: async () => { asks++; return false; } } } });
    // the host's answer sets the mark when it arrives, and only then
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: () => {
      fetched++;
      return new Promise((resolve) => { answer = () => { jar = "ovis-kept=1"; resolve(new Response("1\n")); }; });
    } });
  });
  afterEach(() => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    saved.clear();
  });
  const turns = async (): Promise<void> => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };

  it("asks the browser to keep its storage once a page, without waiting for the host, which may not answer", async () => {
    const mark = browserKeptMark();
    void mark.keep();
    await turns();
    expect([asks, fetched]).toEqual([1, 1]);
    answer();
    await turns();
    await mark.keep();
    expect([asks, fetched, hasKeptMark(jar)]).toEqual([1, 1, true]);
  });

  it("drops the mark the host's answer set when a Forget or a sign-out came while it was on its way", async () => {
    const mark = browserKeptMark();
    const kept = mark.keep();
    await turns();
    mark.drop();
    answer();
    await kept;
    expect(mark.before()).toBe(false);
  });
});
