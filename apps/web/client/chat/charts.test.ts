import { expect, it } from "bun:test";
import { chartOf } from "./charts.ts";

const line = (said: unknown) => `\uE200visualize\uE202${typeof said === "string" ? said : JSON.stringify(said)}\uE201`;

it("reads the page that Codex names, with its title and the name of its file", () => {
  expect(chartOf(`${line({ path: "/shop/out/sales.html", title: " Sales\n of  May " })}\n`)).toEqual({ path: "/shop/out/sales.html", title: "Sales of May", name: "sales.html" });
  expect(chartOf(line({ path: "C:\\shop\\sales.htm", mode: "wide" }))).toEqual({ path: "C:\\shop\\sales.htm", title: null, name: "sales.htm" });
  expect(chartOf(line({ path: "/shop/sales.html", title: "sales.html" }))?.title).toBeNull();
  expect(chartOf(line({ path: "/shop/sales.html", title: "\u200B\u202E" }))?.title).toBeNull();
  expect(chartOf(line({ path: "/shop/sales.html", title: "t".repeat(200) }))?.title).toHaveLength(120);
});

it("shows no sign that turns a name round, and the end of a long one", () => {
  expect(chartOf(line({ path: "/shop/a\u202Elmth.html" }))?.name).toBe("almth.html");
  const { name } = chartOf(line({ path: `/shop/${"a".repeat(200)}.html` }))!;
  expect([name.length, name.endsWith("a.html")]).toEqual([80, true]);
});

it("leaves alone what is not whole, no page, or not on this PC", () => {
  const paths = ["shop/a.html", "//host/a.html", "/\\host/a.html", "\\\\host\\a.html", "https://host/a.html", "/shop/a.txt", "/shop/a\nb.html", 3];
  expect(paths.map((path) => chartOf(line({ path })))).toEqual(paths.map(() => null));
  expect([line("{"), line("null"), line("[]"), line({ path: "/a.html", title: 1 }), line({ path: "/a.html", title: "a".repeat(201) }), line({ path: "/a.html" }).slice(0, -1)].map(chartOf)).toEqual([null, null, null, null, null, null]);
});
