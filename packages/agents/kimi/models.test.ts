import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { models, modelsIn, runs } from "./models.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/${name}.ansi`, import.meta.url), "utf8");
const all = modelsIn({
  providers: { stub: { api_key: "secret" } },
  models: {
    "stub/deep": { model: "deep-1", display_name: "Deep Sea", capabilities: ["thinking"], support_efforts: ["low", "medium", "high"], default_effort: "medium" },
    "stub/always": { model: "always-1", capabilities: ["always_thinking"], support_efforts: ["low", "high"], default_effort: "max" },
    "stub/plain": { model: "plain-1", overrides: { display_name: "Plain" } },
    "stub/thinks": { model: "thinks-1", capabilities: ["thinking"] },
    "two words": { model: "none" },
  },
});

it("names the models of its settings with how much each may think, and nothing else of them", () => {
  expect(all).toEqual([
    { id: "stub/deep", name: "Deep Sea", usual: "medium", efforts: ["off", "low", "medium", "high"] },
    { id: "stub/always", name: "always-1", usual: null, efforts: ["low", "high"] },
    { id: "stub/plain", name: "Plain", usual: null, efforts: [] },
    { id: "stub/thinks", name: "thinks-1", usual: null, efforts: ["on", "off"] },
  ]);
  expect(modelsIn({})).toEqual([]);
});

it("takes a model only where the pointer is at it", () => {
  const { words, press, done } = models.change({ request: "r", program: "p", model: "stub/deep" }, {}, all), list = Bun.stripANSI(recorded("2.11.1-model"));
  expect(words).toBe("/model stub/deep");
  expect(press!(recorded("2.11.1-model"))).toMatchObject({ key: "enter" });
  expect(press!(list.replace("❯ Deep Sea", "❯ Deep Sea 2"))).toMatchObject({ key: "esc" });
  expect(press!(recorded("2.11.1-first"))).toBeNull();
  expect(done!.test("Switched to Deep Sea with thinking high.")).toBe(true);
});

it("reads what it runs with from the line under its box", () => {
  expect(runs(recorded("2.11.1-queued-low"), null)).toEqual({ context: { used: Math.round(10.6 * 1024), window: 195 * 1024 } });
  const model = { id: "deep", name: "deep" };
  expect(runs(recorded("2.11.1-model"), { model })).toMatchObject({ model, effort: "high", context: { window: 125 * 1024 } });
  expect(runs(recorded("2.11.1-model"), { model, effort: "low" })).toMatchObject({ effort: "low" });
  expect(runs(recorded("2.11.1-trust"), { model })).toEqual({ model });
});
