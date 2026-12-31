import { afterAll, expect, it, jest } from "bun:test";
import { Window } from "happy-dom";
import { createElement } from "react";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";

// a page without a browser, for as long as this file runs
const page = new Window({ url: "http://pc/" }), stands: Record<string, unknown> = { window: page, document: page.document, localStorage: page.localStorage, matchMedia: page.matchMedia.bind(page), addEventListener: page.addEventListener.bind(page), innerWidth: page.innerWidth, history: page.history, location: page.location };
const had = Object.keys(stands).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
for (const [name, value] of Object.entries(stands)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
afterAll(async () => {
  // what the client does a moment after it has begun, and React, still need the page
  for (let turns = 0; turns < 10; turns++) await new Promise((done) => setImmediate(done));
  for (const [name, was] of had) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
});
const { createRoot } = await import("react-dom/client"), { flushSync } = await import("react-dom"), { Foot, timeOf } = await import("./foot.tsx"), { NoteRow } = await import("./notes.tsx"), { clock } = await import("../times.ts");

const MINUTE = 60_000, DAY = 1_440 * MINUTE;
it("says of each time in a chat what it would say were it written now, however long somebody has it before them (#973)", () => {
  fc.assert(fc.property(fc.date({ min: new Date("2026-10-20T00:00:00Z"), max: new Date("2027-01-10T00:00:00Z"), noInvalidDate: true }), fc.array(fc.integer({ min: 0, max: 3 * DAY }), { minLength: 1, maxLength: 4 }), fc.array(fc.oneof(fc.integer({ min: MINUTE, max: 90 * MINUTE }), fc.integer({ min: MINUTE, max: 3 * DAY })), { minLength: 1, maxLength: 5 }), (from, ages, passes) => {
    let now = from.getTime();
    jest.useFakeTimers({ now });
    const box = page.document.createElement("div"), root = createRoot(box as unknown as Element), said = ages.map((age) => now - age);
    try {
      flushSync(() => root.render(said.map((at) => [
        createElement(Foot, { key: `foot${at}`, text: "Done.", at }), createElement(NoteRow, { key: `note${at}`, note: { type: "note", id: `n${at}`, at, of: "summary", text: "" } }),
      ])));
      for (const pass of passes) {
        // the machine may have slept for all of that but the last minute
        now += pass;
        jest.setSystemTime(now - MINUTE);
        flushSync(() => { jest.advanceTimersByTime(MINUTE); });
        expect([...box.querySelectorAll("time")].map(({ textContent }) => textContent)).toEqual(said.map(timeOf));
        for (const at of said) expect(box.textContent).toContain(clock(at));
      }
    } finally { flushSync(() => root.unmount()); jest.useRealTimers(); }
  }), { numRuns: 40, examples: [[new Date(2026, 11, 30, 23, 59), [MINUTE], [2 * MINUTE]]] });
});
