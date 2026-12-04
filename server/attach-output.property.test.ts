import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { AttachReverseVideo } from "./attach-output.ts";

test("resolved default reverse video is restored across arbitrary attach reads without touching program colors (#5140)", () => {
  const styles = fc.array(fc.constantFrom(0, 1, 3, 22, 24, 39, 49), { maxLength: 4 });
  const cuts = fc.array(fc.integer({ min: 1, max: 12 }), { minLength: 1, maxLength: 8 });
  fc.assert(fc.property(styles, cuts, fc.integer({ min: 1, max: 255 }), (sgr, sizes, red) => {
    const sgrPrefix = sgr.length ? `${sgr.join(";")};` : "";
    const custom = `\x1b[38;2;${red};0;0;48;2;255;255;255m`;
    const reverse = "38;2;0;0;0;48;2;255;255;255";
    const original = `a${custom}b\x1b[${sgrPrefix}${reverse}mc\x1b[`;
    const expected = `a${custom}b\x1b[${sgrPrefix}7mc\x1b[`;
    const output = new AttachReverseVideo();
    const visible: string[] = [];
    let at = 0;
    while (at < original.length) {
      for (const size of sizes) {
        visible.push(output.push(original.slice(at, at + size)));
        at += size;
      }
    }
    expect(visible.join("") + output.flush()).toBe(expected);
  }));
});
