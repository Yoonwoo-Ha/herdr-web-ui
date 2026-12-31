import { expect, it } from "bun:test";
import { joinedStyle, styleParts } from "./style-parts.ts";

const FONT = "@font-face{font-family:A;src:url(/a.woff2)}", SPIN = "@keyframes spin{to{transform:rotate(1turn)}}";

it("has the very sheet again from its two parts, with each rule where it stood, and tells a letter's file and a movement once", () => {
  const sheet = `:root{--a:";}"}.p-2{padding:2px}.px-4{padding-inline:4px}.touch\\:p-3{padding:3px}@media (width>=40rem){.wide\\:p-1{padding:1px}.wide\\:flex{display:flex}.wide\\:grid{display:grid}}@media print{.off{display:none}}.last{color:red}`;
  const { first, rest } = styleParts(`${FONT}${sheet}${SPIN}`, `"p-2 touch:p-3 wide:p-1 wide:grid last"`);
  expect(first).toBe(`${FONT}${SPIN}:root{--a:";}"}.p-2{padding:2px}.touch\\:p-3{padding:3px}@media (width>=40rem){.wide\\:p-1{padding:1px}.wide\\:grid{display:grid}}.last{color:red}`);
  expect(joinedStyle(first, rest)).toBe(sheet);
  expect(rest).not.toContain("font-face");
  // what is told once keeps the condition that it stands under
  expect(styleParts(`@media print{${SPIN}.a{x:y}}`, "a").first).toBe(`@media print{${SPIN}}@media print{.a{x:y}}`);
});

it("leaves out only what nothing of the first picture can have", () => {
  const first = (css: string, code: string): string => styleParts(css, code).first;
  // one of several selectors is enough, and so may be what stands in parentheses
  for (const css of [".a,.b{x:y}", ".a:is(.b,.c){x:y}", "[data-on] *{x:y}", ".a:not(.b){x:y}"]) expect(first(css, "a")).toBe(css);
  for (const css of [".a.b{x:y}", ".a .b{x:y}", ".a>.b{x:y}"]) expect(first(css, "a")).toBe("");
  expect(first(".b{&.a{x:y}}", "a")).toBe(".b{&.a{x:y}}");
  expect(first(`[data-a=".b"]{x:y}`, "a")).toBe(`[data-a=".b"]{x:y}`);
  expect(first(".c-key{x:y}.d-key{x:y}", "`c-${type}`")).toBe(".c-key{x:y}");
  // a part of a longer name is not it
  expect(first(".p-1{x:y}", "`p-1.5 ${a}p-12 touch:p-1`")).toBe("");
  expect(first(".p-1{x:y}", "`${a} p-1${b}`")).not.toBe("");
  // names with signs of their own, as a script has them
  expect(first(String.raw`.w-\[calc\(100\%-1\.5rem\)\]{x:y}.before\:content-\[\'·\'\]{x:y}.\32xl{x:y}`, String.raw`"w-[calc(100%-1.5rem)] before:content-[\'·\'] 2xl"`)).not.toBe("");
  expect(styleParts(String.raw`.before\:content-\[\'·\'\]{x:y}`, String.raw`'before:content-[\'·\']'`).first).not.toBe("");
});

it("leaves what only more contrast or the colours of the system ask for to the rest, whatever it is for, and no rule for everybody else", () => {
  for (const asks of ["(prefers-contrast:more)", "(prefers-contrast: more)", "(forced-colors:active)"]) {
    const sheet = `.a{x:y}@media ${asks}{:root{x:z}.a{x:z}}@media (width<40rem){.a{x:w}@media ${asks}{.a{x:z}}}.b{x:y}`, { first, rest } = styleParts(sheet, "a b");
    expect(first).toBe(".a{x:y}@media (width<40rem){.a{x:w}}.b{x:y}");
    expect(joinedStyle(first, rest)).toBe(sheet);
    // but for what is told once
    expect(styleParts(`@media ${asks}{${SPIN}.a{x:y}}`, "a").first).toContain(SPIN);
  }
  for (const css of ["@media not (forced-colors:active){.a{x:y}}", "@media (forced-colors:none){.a{x:y}}", "@media (prefers-contrast:less){.a{x:y}}", "@media (forced-colors:active) or (width>=40rem){.a{x:y}}", "@media (prefers-reduced-motion:reduce){.a{x:y}}"]) expect(styleParts(css, "a").first).toBe(css);
});

it("takes no sheet that ends in the middle of something", () => {
  expect(() => styleParts(".a{x:y", "a")).toThrow();
});
