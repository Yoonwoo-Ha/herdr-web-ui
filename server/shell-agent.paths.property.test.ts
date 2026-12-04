import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { powershellNativeArgs } from "./shell-agent.ts";

const name = fc.string({ unit: fc.constantFrom("a", "Z", "7", "_", "한", "é"), minLength: 1, maxLength: 12 });

test("a spaced Windows profile argument containing an ampersand stays a single native argument (#3092)", () => {
  fc.assert(fc.property(name, name, fc.constantFrom("powershell", "pwsh"), (first, last, edition) => {
    const path = `D:\\Users\\${first} & ${last}\\.claude\\settings.json`;
    expect(powershellNativeArgs(edition, ["--settings", path])).toEqual(["--settings", path]);
  }));
});
