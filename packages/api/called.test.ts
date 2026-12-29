import { expect, it, setSystemTime } from "bun:test";
import type { Pane } from "../wire/v1.ts";
import { Called } from "./called.ts";

const pane = (id: string): Pane => ({ kind: "pane", id, agent: { id: "claude", name: "Claude Code" }, status: "idle", title: "shop", folder: "/shop" });

it("calls agents of one folder that have no name by what their conversations are called, and asks once for each turn", async () => {
  const titles: Record<string, string | null> = { a: "Fix the login", b: null, c: `Look at ${"every file ".repeat(20)}` }, asked: string[] = [];
  const called = new Called({ called: async (id) => { asked.push(id); return { record: `${id} ${titles[id]}`, title: titles[id]! }; } });
  const now = async (mark = "1", bare = ["a", "b", "c"], terminal = "t"): Promise<string[]> => {
    const given = called.of(["a", "b", "c", "d"].map(pane), new Map(bare.map((id) => [id, terminal])), new Map(bare.map((id) => [id, mark])));
    await Bun.sleep(0);
    return given.map(({ title }) => title);
  };
  expect(await now()).toEqual(["shop", "shop", "shop", "shop"]);
  const [first, second, third] = await now();
  expect([first, second]).toEqual(["Fix the login", "shop"]);
  expect(third).toMatch(/^Look at (?:every file )+every…$/);
  expect(third!.length).toBeLessThan(82);
  expect(asked).toEqual(["a", "b", "c"]);
  // the next conversation there. Until it is read the pane is called as before
  titles["a"] = "Fix the cart";
  expect((await now("2"))[0]).toBe("Fix the login");
  expect((await now("2"))[0]).toBe("Fix the cart");
  // it has a name by now, and none again in another terminal
  expect((await now("2", ["b"]))[0]).toBe("shop");
  titles["a"] = null;
  await now("3", ["a"], "u");
  expect((await now("3", ["a"], "u"))[0]).toBe("shop");
});

it("asks again for a while after a turn began, for the next conversation is not in its record at once, and never for an agent without one", async () => {
  const start = Date.now();
  let title: string | null = "Fix the login", asked = 0;
  const called = new Called({ called: async () => { asked += 1; return title === null ? null : { record: title, title }; } });
  const at = async (seconds: number, mark: string, agent = "claude"): Promise<string> => {
    setSystemTime(start + seconds * 1_000);
    const [given] = called.of([{ ...pane("a"), agent: { id: agent, name: agent } }], new Map([["a", "t"]]), new Map([["a", mark]]));
    await Bun.sleep(0);
    return given!.title;
  };
  try {
    await at(0, "1");
    // the first look still finds the conversation before, the second one nothing
    expect([await at(10, "2"), asked]).toEqual(["Fix the login", 2]);
    title = null;
    expect([await at(11, "2"), await at(13, "2"), asked]).toEqual(["Fix the login", "Fix the login", 3]);
    title = "Fix the cart";
    await at(20, "2");
    expect([await at(21, "2"), await at(60, "2"), asked]).toEqual(["Fix the cart", "Fix the cart", 4]);
    // the same conversation goes on: that costs a few looks and no more
    for (let second = 100; second < 160; second++) await at(second, "3");
    expect(asked).toBe(8);
    await at(200, "4", "nobody knows it");
    expect(asked).toBe(8);
  } finally { setSystemTime(); }
});

it("does not keep what the conversation before was called, whichever was seen first and whichever answer comes late", async () => {
  const start = Date.now(), answers: ((now: { record: string; title: string | null }) => void)[] = [], called = new Called({ called: () => new Promise((resolve) => { answers.push(resolve); }) });
  const at = async (seconds: number, mark = "1"): Promise<string> => {
    setSystemTime(start + seconds * 1_000);
    const [given] = called.of([pane("a")], new Map([["a", "t"]]), new Map([["a", mark]]));
    await Bun.sleep(0);
    return given!.title;
  };
  try {
    await at(0);
    // one question at a time: a late answer never comes after a newer one
    await at(60);
    expect(answers.length).toBe(1);
    answers.shift()!({ record: "one", title: "Fix the login" });
    // the list was opened just after a /clear: what was seen first is looked at again
    expect([await at(61), await at(120), answers.length]).toEqual(["shop", "Fix the login", 1]);
    answers.shift()!({ record: "two", title: null });
    await Bun.sleep(0);
    expect(await at(121)).toBe("shop");
    await at(180);
    answers.shift()!({ record: "two", title: "Fix the cart" });
    await Bun.sleep(0);
    expect(await at(181)).toBe("Fix the cart");
  } finally { setSystemTime(); }
});
