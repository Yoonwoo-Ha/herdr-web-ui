import { describe, expect, test } from "bun:test";
import { KEPT_DAYS, openedDays, telemetrySettingsSide, TRIED_DAYS, type TelemetrySettingsSide } from "./telemetry-settings.ts";

const side: TelemetrySettingsSide = { list: 1, opened: "3_to_6", states: { theme: "new", wrapCode: "gave_up" }, values: { theme: "light" }, before: ["wrapCode"] };

test("the days an app was opened are told as three ranges, cut where the states are", () => {
  expect([0, TRIED_DAYS - 1, TRIED_DAYS, KEPT_DAYS - 1, KEPT_DAYS].map(openedDays)).toEqual(["under_3", "under_3", "3_to_6", "3_to_6", "7_or_more"]);
});

describe("a kind of device as the receiver keeps it", () => {
  test("takes a setting it never heard of, and drops what is written as no setting, no state and no word", () => {
    expect(telemetrySettingsSide(side)).toEqual(side);
    expect(telemetrySettingsSide({ ...side, states: { ...side.states, later: "kept" }, values: { theme: "light", later: "x" }, before: ["wrapCode", "later"] })).toEqual({ ...side, states: { later: "kept", ...side.states }, values: { theme: "light", later: "x" }, before: ["later", "wrapCode"] });
    expect(telemetrySettingsSide({ ...side, states: { ...side.states, diffStyle: "adored", "/home/me/work": "kept", "my words": "new" }, values: { theme: "typed by somebody", diffStyle: "split", wrapCode: 3 }, before: ["wrapCode", "my words", 7] })).toEqual({ ...side, values: {} });
  });

  test("is refused when its shape is another", () => {
    const { before: _before, ...short } = side;
    for (const value of [null, [], short, { ...side, more: 1 }, { ...side, opened: 4 }, { ...side, states: [] }, { ...side, values: null }, { ...side, before: {} }]) expect(telemetrySettingsSide(value)).toBeNull();
  });
});
