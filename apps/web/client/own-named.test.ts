import { expect, test } from "bun:test";
import { named } from "./own-named.ts";

test("what is said of their Chrome is said of another browser of theirs, also of the button in Chrome's store, which has its name there", () => {
  expect(named("Aside", () => "The Chrome there shows its store. Press “Add to Chrome”.")).toBe("The Aside there shows its store. Press “Add to Aside”.");
  expect(named("Aside", () => "‘Chrome에 추가’를 누르세요. 내 Chrome")).toBe("‘Aside에 추가’를 누르세요. 내 Aside");
  expect(named("Aside", () => "내 Chrome이에요. 그 Chrome이 열리면, Chrome은")).toBe("내 Aside예요. 그 Aside가 열리면, Aside는");
  expect(named(undefined, () => "My Chrome")).toBe("My Chrome");
});

test("a name of theirs with that word in it stays what it is", () => {
  const says = (keep: (name: string) => string): string => `Chrome on ${keep("Chromebook")}, profile “${keep("Chrome work")}”`;
  expect(named("Aside", says)).toBe("Aside on Chromebook, profile “Chrome work”");
  expect(named(undefined, says)).toBe("Chrome on Chromebook, profile “Chrome work”");
});
