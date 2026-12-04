import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { finalStep, wheelSteps } from "./wheelSteps.ts";

test("any sampling of a monotone finger drag reports the same rounded travel in wheel steps (#963)", () => {
  fc.assert(fc.property(
    fc.array(fc.nat({ max: 200 }), { minLength: 1, maxLength: 32 }),
    fc.integer({ min: 1, max: 120 }),
    fc.constantFrom(1, -1),
    (segments, stepPixels, direction) => {
      let rest = 0;
      let reports = 0;
      for (const segment of segments) {
        const next = wheelSteps(rest + direction * segment, stepPixels);
        reports += next.steps;
        rest = next.rest;
      }
      const distance = segments.reduce((sum, segment) => sum + segment, 0);
      const expected = direction * Math.round(distance / stepPixels);
      expect(reports + finalStep(rest, stepPixels)).toBe(expected || 0);
    },
  ));
});
