import { expect, it } from "bun:test";
import { tagsOf } from "./tags.ts";

const read = (...pieces: (string | null)[]): (string | null)[] => tagsOf(pieces).map((made) => made?.join("") ?? null);

it("leaves names in angles that are no tags of HTML as they were written", () => {
  expect(read("<name>", null, "Promise<void> and a < b, <B Class=x>this</B>")).toEqual(["&lt;name>", null, "Promise&lt;void> and a &lt; b, <b>this</b>"]);
  expect(read("<x-hole at=\"0\">", "<İ><Div align=\"center\">İ</Div>")).toEqual(["&lt;x-hole at=\"0\">", "&lt;İ><Div align=\"center\">İ</Div>"]);
});

it("takes no tag for one that was never closed, or whose words were not", () => {
  expect(read('<a href="x">', null, "<details><summary>More</summary>")).toEqual(['&lt;a href="x">', null, "&lt;details><summary>More</summary>"]);
  expect(read("<div><b>bold</div>", "</section><p>one<p>two")).toEqual(["<div>&lt;b>bold</div>", "&lt;/section><p>one<p>two"]);
  expect(read('<p align="center>\nWelcome\n</p>\n<p align="left">')).toEqual(['&lt;p align="center>\nWelcome\n</p>\n<p align="left">']);
});

it("leaves out what is no text of a page, and only that", () => {
  expect(read("a<!-- b -->c<style>d</style>e<SCRIPT src=x>f</SCRIPT >g<title>h")).toEqual(["aceg&lt;title>h"]);
  // within a line Markdown gives each tag by itself
  expect(read("<iframe src=\"x\">", "</iframe>", "<svg>", null, "</svg>", "<title>", null)).toEqual(["", "", "", null, "", "&lt;title>", null]);
  // Markdown gives the rest of a file with one of these that is not closed: that stands as it was written
  expect(read("<script> tags into the page.\n\n## The rest", "<!-- to do", "<pre>as it is</pre>")).toEqual([null, null, "<pre>as it is</pre>"]);
});

it("is done with a text that is made to hold it up", () => {
  const many = 60_000, start = performance.now();
  for (const text of ["<!--", "<svg", "<svg>", "<b>", "</b>", "<b a", "<a href=\"", "<i></b>"]) read(`x${text.repeat(many)}`);
  read(`<div>${"<i>".repeat(many)}${"</b>".repeat(many)}`);
  expect(performance.now() - start).toBeLessThan(5_000);
});
