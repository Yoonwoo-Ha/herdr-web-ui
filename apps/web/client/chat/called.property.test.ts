import { afterAll, afterEach, beforeEach, expect, it, jest } from "bun:test";
import { Window } from "happy-dom";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { mayCall } from "./rows.ts";

// a page without a browser, for as long as this file runs
const page = new Window({ url: "http://pc/" }), stands: Record<string, unknown> = {
  window: page, document: page.document, localStorage: page.localStorage, matchMedia: page.matchMedia.bind(page), addEventListener: page.addEventListener.bind(page), innerWidth: page.innerWidth, history: page.history, location: page.location,
  NodeFilter: page.NodeFilter, Element: page.Element, MutationObserver: page.MutationObserver, Highlight: Set, CSS: { highlights: new Map<string, Set<Range>>() },
};
const had = Object.keys(stands).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const), fetched = globalThis.fetch;
for (const [name, value] of Object.entries(stands)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
afterAll(() => { for (const [name, was] of had) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); });
beforeEach(() => { jest.useFakeTimers({ now: Date.UTC(2026, 11, 31) }); });
afterEach(() => { jest.useRealTimers(); globalThis.fetch = fetched; });
const { calledIn, mark } = await import("./called.ts");

/** What an agent does by name, and whether it does so anywhere in a message. */
const NAMES = new Map([["/review", true], ["/review-pr", true], ["/git:commit", true], ["$tidy", true], ["/model", false], ["/v1.2", false], ["$3d-model", true], ["/2048", true]]);
/** Words, and what has the letters of a name and is none. */
const OTHERS = ["and", "the", "/tmp/review", "/review/x", "a/review", "src/review.ts", "/review.ts", "https://x.y/review", "~/review", "$HOME", "5$tidy", "/reviews", "/review-prs", "$tidy-up", "/tidy", "$review", "$5", "$3", "$3.50", "/", "$"];

it("finds the commands and skills that a message calls, each as far as its name goes, those that count only at the beginning only there, and nothing in a path, a price or a longer name (#2560)", () => {
  const word = fc.record({ said: fc.oneof(fc.constantFrom(...NAMES.keys()), fc.constantFrom(...OTHERS)), before: fc.constantFrom("", "", "(", "“"), after: fc.constantFrom("", "", ".", ",", "?", ")", "…", "를") });
  fc.assert(fc.property(fc.constantFrom("", " ", "\n\n"), fc.array(word, { maxLength: 8 }), fc.constantFrom(" ", "\n"), (blank, words, between) => {
    let text = blank;
    const called: [number, string][] = [];
    for (const { said, before, after } of words) {
      const isFirst = text.trim() === "" && before === "";
      text += before;
      if (NAMES.get(said) || (NAMES.has(said) && isFirst)) called.push([text.length, said]);
      text += `${said}${after}${between}`;
    }
    expect(calledIn(text, NAMES).map(({ from, to }) => [from, text.slice(from, to)])).toEqual(called);
    // else nobody would ask for the names
    if (called.length > 0) expect(mayCall(text)).toBe(true);
  }), { examples: [["", [{ said: "/review-pr", before: "", after: "" }, { said: "the", before: "", after: "" }], " "], ["", [{ said: "$3d-model", before: "", after: "" }], " "]] });
});

let panes = 0;
it("marks in every message that is drawn what it calls by the names that were told last, also where these came late, or only as another message asked for them (#2560)", async () => {
  const names = fc.uniqueArray(fc.constantFrom(...NAMES.keys()), { maxLength: 4 }), happens = fc.oneof(
    { weight: 4, arbitrary: fc.record({ comes: fc.array(fc.constantFrom(...NAMES.keys(), "the", "$5"), { minLength: 1, maxLength: 3 }) }) }, { weight: 1, arbitrary: fc.record({ goes: fc.nat({ max: 5 }) }) },
    { weight: 3, arbitrary: fc.record({ tells: names }) }, { weight: 2, arbitrary: fc.constant({ fails: true as const }) }, { weight: 2, arbitrary: fc.record({ passes: fc.constantFrom(1_000, 61_000) }) },
  );
  await fc.assert(fc.asyncProperty(fc.array(happens, { maxLength: 12 }), async (events) => {
    const at = `/v1/panes/p${panes += 1}/commands`, highlights = (globalThis as unknown as { CSS: { highlights: Map<string, Set<Range>> } }).CSS.highlights;
    let asks: { tells: (answer: Response) => void; fails: (error: Error) => void }[] = [], known: string[] = [], drawn: { text: string; ends: () => void }[] = [];
    globalThis.fetch = (() => new Promise<Response>((tells, fails) => { asks.push({ tells, fails }); })) as unknown as typeof fetch;
    try {
      for (const what of events) {
        if ("comes" in what) {
          const box = page.document.createElement("div") as unknown as HTMLElement, text = what.comes.join(" ");
          box.textContent = text;
          drawn = [...drawn, { text, ends: mark(box, at) }];
        } else if ("goes" in what) { drawn[what.goes]?.ends(); drawn = drawn.filter((_, i) => i !== what.goes); }
        else if ("passes" in what) jest.setSystemTime(Date.now() + what.passes);
        else {
          // the one that was asked last, as nobody waits for one of before so long
          const ask = asks.pop();
          asks = [];
          if (ask && "tells" in what) { known = what.tells; ask.tells(Response.json({ commands: known.map((name) => ({ name: name.slice(1), about: "", inside: NAMES.get(name) || undefined, sign: name[0] === "$" ? "$" : undefined })) })); } else ask?.fails(new Error("The line was cut"));
          for (let turns = 0; turns < 20; turns++) await Promise.resolve();
        }
        const told = new Map(known.map((name) => [name, NAMES.get(name)!]));
        expect([...highlights.get("called")!].map(String).sort()).toEqual(drawn.flatMap(({ text }) => calledIn(text, told).map(({ from, to }) => text.slice(from, to))).sort());
      }
    } finally { for (const { ends } of drawn) ends(); }
  }), { examples: [[[{ comes: ["/review"] }, { fails: true }, { comes: ["$tidy"] }, { tells: ["/review", "$tidy"] }]]] });
});
