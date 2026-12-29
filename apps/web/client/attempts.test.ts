import { afterAll, beforeEach, expect, it } from "bun:test";

const store = new Map<string, string>(), before = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) } });
afterAll(() => { if (before) Object.defineProperty(globalThis, "sessionStorage", before); else Reflect.deleteProperty(globalThis, "sessionStorage"); });
beforeEach(() => store.clear());

let pages = 0;
/** The page as it is loaded anew, with what the tab kept. */
const load = (): Promise<typeof import("./attempts.ts")> => import(`./attempts.ts?${pages += 1}`);
const FORM = "pc||", kept = (): { attempts: unknown[] } => JSON.parse(store.get("ovis:next-new-work")!);

it("takes away with a start only what somebody was warned of, whichever of two in one folder is answered first", async () => {
  for (const first of ["the one before", "the one after"]) {
    const { end, isOut, ofForm, opens, take, write, writtenIn } = await load();
    write(FORM, { first: "One" });
    const one = take(FORM, "claude");
    write(FORM, { first: "Two" });
    const two = take(FORM, "claude");
    if (first === "the one before") end(one, "unsure");
    end(two, "told");
    if (first === "the one after") end(one, "unsure");
    expect(ofForm(FORM).filter(isOut)).toHaveLength(1);
    opens(FORM);
    expect(writtenIn(FORM)?.first).toBe("One");
    // whoever begins it again was told, and has seen its words
    end(take(FORM, "claude"), "told");
    opens(FORM);
    expect([ofForm(FORM), writtenIn(FORM)]).toEqual([[], undefined]);
  }
});

it("gives back the words of a start that it takes away, where they came back unseen and are others", async () => {
  const { end, isOut, ofForm, opens, take, write, writtenIn } = await load();
  write(FORM, { first: "One" });
  const one = take(FORM, null);
  write(FORM, { first: "Two" });
  end(one, "unsure");
  end(take(FORM, null), "told");
  expect(ofForm(FORM).filter(isOut)).toEqual([]);
  opens(FORM);
  expect(writtenIn(FORM)?.first).toBe("One");
});

it("keeps the message of an address that nobody answered for, though its form was opened before that and left after", async () => {
  const { end, take, turnTo, write, writtenIn } = await load();
  turnTo(FORM, "me/shop#1");
  write(FORM, { first: "One" });
  const one = take(FORM, null);
  turnTo(FORM, "me/shop#1");
  end(one, "unsure");
  turnTo(FORM, "me/shop#2");
  turnTo(FORM, "me/shop#1");
  expect(writtenIn(FORM)).toMatchObject({ git: "me/shop#1", first: "One" });
});

it("takes nothing of an address into a folder with a page that is loaded anew, and keeps what was about a folder", async () => {
  const page = await load();
  page.turnTo(FORM, "me/shop#1");
  page.write(FORM, { first: "Of the address" });
  const at = page.take(FORM, null);
  page.write(FORM, { folder: "/notes", first: "Of the folder" });
  const inFolder = page.take(FORM, null);
  page.write(FORM, { first: "Draft" });
  page.end(at, "refused");
  // whoever began this was told of the one in the folder
  page.end(page.take(FORM, null), "refused");
  page.end(inFolder, "unsure");
  expect(store.get("ovis:next-new-work")).not.toMatch(/me\/shop|Of the address/);
  const { giveBack, isOut, ofForm, opens, writtenIn } = await load();
  opens(FORM);
  expect(writtenIn(FORM)?.first).toBe("Draft");
  expect(ofForm(FORM).filter(isOut).map(({ of }) => of)).toEqual(["/notes"]);
  expect(giveBack(FORM, "/notes")?.first).toBe("Of the folder");
});

it("still says after a page that is loaded anew that something begun at an address got no answer, and of which it was nothing", async () => {
  const page = await load();
  page.turnTo(FORM, "me/shop#1");
  page.take(FORM, null);
  const { isOut, ofForm, waits } = await load();
  expect(ofForm(FORM).filter(isOut).map(({ of, wrote }) => [of, wrote])).toEqual([["git:", null]]);
  expect(waits(FORM)).toBe(true);
});

it("leaves nothing of what was thrown away, though it was refused while its form was open again", async () => {
  const { end, take, throwAway, write } = await load();
  for (let times = 0; times < 3; times += 1) {
    write(FORM, { first: "One" });
    const one = take(FORM, null);
    end(one, "refused");
    throwAway(FORM);
  }
  expect(kept().attempts).toEqual([]);
});

it("has what somebody had written again once a link's work is put away or begun, also after the form was closed and the page loaded anew", async () => {
  const mine = { folder: "/a", first: "Mine" };
  for (const link of [{ folder: "/a", first: "The link's" }, { folder: "/b", agent: "codex" }, { agent: "" }, mine]) for (const ends of ["put away", "begun"]) {
    store.clear();
    let page = await load();
    page.write(FORM, mine);
    page.fillIn(FORM, link);
    page.opens(FORM);
    expect(page.writtenIn(FORM)).toEqual(link);
    // closed, opened again, and written in
    page = await load();
    page.opens(FORM);
    page.write(FORM, { name: "x" });
    if (ends === "put away") expect(page.throwAway(FORM)).toBe(true); else page.end(page.take(FORM, null), "told");
    for (let times = 0; times < 2; times++) { page = await load(); page.opens(FORM); expect(page.writtenIn(FORM)).toEqual(mine); }
    expect([page.ofForm(FORM), page.throwAway(FORM), page.writtenIn(FORM), page.waits(FORM)]).toEqual([[], false, undefined, false]);
  }
});

it("knows the work of a link still once it was begun and came to nothing, so that a worktree planned before it stays", async () => {
  for (const came of ["refused", "unsure"] as const) for (const mine of [null, { first: "Mine" }]) {
    store.clear();
    let page = await load();
    page.write(FORM, mine);
    page.fillIn(FORM, { name: "Theirs" });
    page.end(page.take(FORM, null), came);
    page = await load();
    page.opens(FORM);
    expect([page.throwAway(FORM), page.writtenIn(FORM)]).toEqual([true, mine ?? undefined]);
    // and what comes after it is their own
    page.write(FORM, { name: "Next" });
    expect([page.throwAway(FORM), page.writtenIn(FORM)]).toEqual([false, undefined]);
  }
});

it("begins with what a link says and not as a start before it was, whose words come back after it", async () => {
  const { end, fillIn, opens, take, throwAway, write, writtenIn } = await load();
  write(FORM, { folder: "/a", first: "Mine" });
  end(take(FORM, "claude"), "refused");
  fillIn(FORM, { folder: "/a", agent: "" });
  opens(FORM);
  expect(writtenIn(FORM)).toEqual({ folder: "/a", agent: "" });
  // a second link takes the place of one that nobody has touched, and lies over one that somebody has
  fillIn(FORM, { name: "Two" });
  write(FORM, { first: "Theirs" });
  fillIn(FORM, { name: "Three" });
  throwAway(FORM);
  expect(writtenIn(FORM)).toEqual({ name: "Two", first: "Theirs" });
  throwAway(FORM);
  expect(writtenIn(FORM)).toEqual({ folder: "/a", first: "Mine", agent: "claude" });
});
