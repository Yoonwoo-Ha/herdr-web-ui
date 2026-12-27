import { expect, it } from "bun:test";

// what the settings read of a browser while they load
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { carried } = await import("./typed.tsx");

it("takes the colours a text had along while somebody types in it", () => {
  const tokens = [{ text: "let", type: "kwd" }, { text: " a = ", type: undefined }, { text: "'one'", type: "str" }, { text: ";\n", type: undefined }], was = "let a = 'one';\n";
  const now = (text: string) => carried(tokens, was, text).map(({ text, type }) => `${text}|${type ?? ""}`);
  expect(now("let a = 'on, e';\n")).toEqual(["let|kwd", " a = |", "'on|str", ", |str", "e'|str", ";\n|"]);
  expect(now("let ab = 'one';\n")).toEqual(["let|kwd", " a|", "b|", " = |", "'one'|str", ";\n|"]);
  expect(now("")).toEqual([]);
  expect(now("new")).toEqual(["new|"]);
  expect(now(was).join("")).toBe(tokens.map(({ text, type }) => `${text}|${type ?? ""}`).join(""));
});
