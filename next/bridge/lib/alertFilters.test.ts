import { expect, it } from "bun:test";
import { parseAlertFilters } from "./alertFilters.ts";

it("takes the flags that were kept, and nothing that is none", () => {
  expect(parseAlertFilters(JSON.stringify({ permission: true, error: false, pcsOff: ["pc-1"] }))).toEqual({ permission: true, error: false, pcsOff: ["pc-1"] });
  expect(parseAlertFilters(JSON.stringify({ workers: true, pcsOff: [] }))).toEqual({ workers: true, pcsOff: [] });
  expect(parseAlertFilters(JSON.stringify({ workers: "yes" }))).toEqual({ pcsOff: [] });
  expect(parseAlertFilters("not json")).toEqual({ pcsOff: [] });
});
