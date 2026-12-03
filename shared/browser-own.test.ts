import { expect, it } from "bun:test";
import { agentBrowserChoice, ownBrowsersAnswer } from "./browser-own.ts";

it("reads the browser agents use as the Ovis one unless it names a known browser of the person's", () => {
  expect(agentBrowserChoice("ego")).toBe("ego");
  for (const value of [undefined, null, "", "firefox", "__proto__", 1, { id: "chrome" }]) expect(agentBrowserChoice(value)).toBe("ovis");
});

it("reads a server's list of the person's browsers, dropping what it does not know", () => {
  expect(ownBrowsersAnswer({ chosen: "brave", browsers: [
    { id: "brave", name: "anything", state: "ready" }, { id: "safari", name: "Safari", state: "ready" }, { id: "edge", state: "open" }, "chrome",
  ] })).toEqual({ chosen: "brave", browsers: [{ id: "brave", name: "Brave", state: "ready" }] });
  expect(ownBrowsersAnswer({ chosen: "brave" })).toBeNull();
  expect(ownBrowsersAnswer(null)).toBeNull();
});
