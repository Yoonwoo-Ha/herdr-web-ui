import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";

test("only the Settings entries retain the link fields, leaving unrelated navigation on the base (#5094)", async () => {
  const modulePath = "./settingsHistory.ts?link-property";
  const { recordSettings, settingsLevels }: typeof import("./settingsHistory.ts") = await import(modulePath);
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  try {
    fc.assert(fc.property(fc.string({ maxLength: 20 }), fc.boolean(), fc.boolean(), (other, narrow, section) => {
      const kept = new URLSearchParams({ ws: "local:w1", pane: "w1:p1", other });
      kept.append("other", "duplicate");
      const linked = new URLSearchParams(kept);
      linked.set("settings", "about");
      if (section) linked.set("section", "updates");
      const origin = "https://fixture.example";
      const url = new URL(`/?${linked}#anchor`, origin);
      const base: { state: unknown; url: URL } = { state: null, url };
      const stack = [base];
      const top = () => stack.at(-1) ?? base;
      Object.defineProperties(globalThis, {
        location: { configurable: true, value: url },
        window: { configurable: true, value: { history: {
          get state() { return top().state; },
          replaceState(state: unknown, _unused: string, address?: string) {
            const entry = top();
            entry.state = state;
            if (address !== undefined) entry.url = new URL(address, entry.url);
          },
          pushState(state: unknown, _unused: string, address?: string) {
            stack.push({ state, url: address === undefined ? top().url : new URL(address, top().url) });
          },
        } } },
      });
      const levels = settingsLevels(narrow, "about", false);
      recordSettings(levels);
      expect(stack.map((entry) => entry.url.href)).toEqual([
        new URL(`/?${kept}#anchor`, origin).href, ...levels.map(() => url.href),
      ]);
    }));
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (originalLocation) Object.defineProperty(globalThis, "location", originalLocation);
    else Reflect.deleteProperty(globalThis, "location");
  }
});
