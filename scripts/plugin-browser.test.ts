import { describe, expect, it } from "bun:test";
import { browserWords } from "./plugin-browser.ts";

describe("ovis browser's words", () => {
  it("names each call with the parameters its schema takes", () => {
    expect(browserWords(["open", "example.com", "--new-tab"])).toEqual({ name: "ovis_browser_open", params: { url: "example.com", new_tab: true }, json: false });
    expect(browserWords(["type", "e4", "hello world", "--submit", "--json"])).toEqual({ name: "ovis_browser_type", params: { ref: "e4", text: "hello world", submit: true }, json: true });
    expect(browserWords(["type", "e4"])).toMatchObject({ params: { ref: "e4" } });
    expect(browserWords(["select", "e5", "a", "b"])).toMatchObject({ name: "ovis_browser_select", params: { ref: "e5", values: ["a", "b"] } });
    expect(browserWords(["wait", "--text", "Done", "--seconds", "5"])).toMatchObject({ params: { text: "Done", seconds: 5 } });
    expect(browserWords(["tabs"])).toMatchObject({ params: { action: "list" } });
    expect(browserWords(["tabs", "new", "x.test"])).toMatchObject({ params: { action: "new", url: "x.test" } });
    expect(browserWords(["tabs", "close", "T1"])).toMatchObject({ params: { action: "close", tab: "T1" } });
    expect(browserWords(["evaluate", "document.title", "+", "1"])).toMatchObject({ params: { expression: "document.title + 1" } });
    expect(browserWords(["type", "e1", "--", "--json"])).toEqual({ name: "ovis_browser_type", params: { ref: "e1", text: "--json" }, json: false });
  });

  it("refuses words that make no call, so nothing half-meant is sent", () => {
    for (const words of [["open"], ["click", "e1", "--triple"], ["wait", "--seconds", "1.5"], ["wait", "--seconds", "5"], ["tabs", "select"], ["teleport"], []]) {
      expect(typeof browserWords(words)).toBe("string");
    }
  });
});
