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
