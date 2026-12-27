import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { readAlertFilters } from "../../../../next/bridge/lib/alertFilters.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings-model.ts";
import { alertMeWhenChips } from "./AlertChips.tsx";

/** The chip for a finish of an agent that works for another one, in Settings → Alerts. */

const WORKERS = "Task for another agent finished";

describe("the chip for a task of another agent", () => {
  let page: Page;
  beforeEach(() => { page = openPage(); });
  afterEach(async () => { await page.close(); });

  function chips(settings: Partial<Settings> = {}, all = true) {
    const patches: Partial<Settings>[] = [];
    const list = alertMeWhenChips((text) => text, { ...DEFAULT_SETTINGS, ...settings }, readAlertFilters(), (patch) => { patches.push(patch); }, all);
    return { patches, chip: list.find(({ label }) => label === WORKERS) };
  }

  it("is off until somebody turns it on, and stands in Settings only", () => {
    expect(chips().chip?.on).toBe(false);
    expect(chips({}, false).chip).toBeUndefined();
    chips().chip!.onChange(true);
    expect(chips().chip?.on).toBe(true);
  });

  it("is off with finishes off, and brings the long ones when it is turned on then", () => {
    chips().chip!.onChange(true);
    const { chip, patches } = chips({ alertDone: "off" });
    expect(chip?.on).toBe(false);
    chip!.onChange(true);
    expect(patches).toEqual([{ alertDone: "long" }]);
    const kept = chips({ alertDone: "always" });
    kept.chip!.onChange(true);
    expect(kept.patches).toEqual([]);
  });
});
