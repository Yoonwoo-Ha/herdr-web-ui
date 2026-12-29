import { afterEach, expect, it, setSystemTime } from "bun:test";
import { askAhead, askedAhead, chatAt } from "./ahead.ts";

const fetched = globalThis.fetch;
afterEach(() => { globalThis.fetch = fetched; setSystemTime(); });

it("gives what the device kept only while it is young, and what the PC told also later, each once", async () => {
  globalThis.fetch = Object.assign(async () => Response.json({ from: "record" }), { preconnect: fetched.preconnect });
  const at = chatAt("", "pay"), began = Date.now();
  setSystemTime(began);
  askAhead("", "pay");
  expect(askedAhead(at)?.kept).toBeInstanceOf(Promise);
  expect(askedAhead(at)).toBeUndefined();
  askAhead("", "pay");
  // another tab may have kept more since, or the phone slept through the reading
  setSystemTime(began + 60_000);
  const late = askedAhead(at);
  expect(late?.kept).toBeUndefined();
  expect(await late?.told).toEqual({ from: "record" });
});
