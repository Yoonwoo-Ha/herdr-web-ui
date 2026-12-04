import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { isOmoProcess } from "./omo.ts";

test("passing an omo executable as data cannot make another program an omo process (#249)", () => {
  fc.assert(fc.property(
    fc.constantFrom(["cat"], ["ls", "-d"], ["node", "/opt/watcher.js"], ["bun", "/opt/watcher.ts"]),
    fc.integer({ min: 1, max: 999 }),
    (argv, uid) => {
      const executable = `/home/u${uid}/bin/omo`;
      expect(isOmoProcess([executable])).toBe(true);
      expect(isOmoProcess([...argv, executable])).toBe(false);
    },
  ));
});
