import { expect, it } from "bun:test";
import { goesOutside, leadsTo, linkIn, placeIn } from "./links.ts";

it("leads to the pane that a link names, by those names alone and in one order", () => {
  expect(leadsTo("ovis://open?pane=w1:p2&ws=w1&machine=studio&view=terminal&settings=devices&file=/etc/passwd")).toBe("/?machine=studio&ws=w1&pane=w1%3Ap2&view=terminal");
  expect(leadsTo("OVIS://OPEN/?pane=t1")).toBe("/?pane=t1");
});

it("goes nowhere by a link that is none, or that names no pane", () => {
  for (const link of ["ovis://open", "ovis://open?ws=w1", "ovis://settings?pane=t1", "ovis://open/x?pane=t1", "ovis://me@open?pane=t1", "ovis://open:80?pane=t1", "https://open?pane=t1", `ovis://open?pane=${"a".repeat(257)}`, "ovis://open?pane=t1%0ax", "not a link"]) expect([link, leadsTo(link)]).toEqual([link, null]);
});

it("finds the link that a start of the app was handed, which the system puts last", () => {
  expect(linkIn(["/opt/Ovis/ovis", "--hidden", "ovis://open?pane=t1", "ovis://open?pane=t2"])).toBe("/?pane=t2");
  expect(linkIn(["/opt/Ovis/ovis", "/home/me/ovis"])).toBeNull();
});

it("stays in Ovis wherever a page says to go", () => {
  const url = "http://127.0.0.1:7317";
  expect([placeIn(url, null), placeIn(url, "/pane/t1?ws=w1"), placeIn(url, "//example.com/pane/t1"), placeIn(url, "/\\example.com")]).toEqual([url, `${url}/pane/t1?ws=w1`, url, url]);
});

it("hands pages and mail to the system, and no scheme that runs something", () => {
  expect(["https://ovis.sh", "http://127.0.0.1:5173/", "mailto:me@example.com"].map(goesOutside)).toEqual([true, true, true]);
  expect(["file:///etc/passwd", "ms-msdt:/id", "javascript:alert(1)", "ovis://open?pane=t1", "about:blank", ""].map(goesOutside)).toEqual([false, false, false, false, false, false]);
});
