import { expect, it } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { recordVerified } from "./record-verified.ts";

const pin = ".claude/skills/verify-attach-join/pins.json";
const sample = () => ({ slice: "verified" });

it("records only after every real and broken case exits successfully on the same source", () => withTempDir("verify-", dir => {
  const folder = join(dir, dirname(pin));
  mkdirSync(folder, { recursive: true });
  const checker = join(folder, "check.ts");
  const pins = join(dir, pin);
  const read = () => readFileSync(pins, "utf8");
  writeFileSync(pins, "old");
  for (const list of ["", "real", "broken-test", "real\nreal\nbroken-test", "real\n--list\nbroken-test"]) {
    writeFileSync(checker, `console.log(${JSON.stringify(list)})`);
    expect(() => recordVerified(pin, sample, dir)).toThrow("invalid verification cases");
    expect(read()).toBe("old");
  }
  const run = `import { appendFileSync } from "node:fs";
    if (process.argv[2] === "--list") console.log("real\\nbroken-test");
    else appendFileSync("seen", process.argv[2] + "\\n");`;
  writeFileSync(checker, run + 'if(process.argv[2]==="broken-test") process.exit(1);');
  expect(() => recordVerified(pin, sample, dir)).toThrow("broken-test");
  expect(read()).toBe("old");
  writeFileSync(checker, run);
  let version = 0;
  expect(() => recordVerified(pin, () => ({ slice: String(++version) }), dir)).toThrow("source changed");
  expect(read()).toBe("old");
  recordVerified(pin, sample, dir);
  expect(JSON.parse(read())).toEqual(sample());
  expect(readFileSync(join(dir, "seen"), "utf8")).toBe("real\nbroken-test\n".repeat(3));
}));

it("uses the pending TLA model including its negative controls before recording lease pins", () => withTempDir("lease-", dir => {
  const path = ".claude/skills/verify-pending-lease/pins.json";
  mkdirSync(join(dir, dirname(path)), { recursive: true });
  mkdirSync(join(dir, "scripts"));
  const script = join(dir, "scripts/verify-tla.ts");
  writeFileSync(join(dir, path), "unchanged");
  writeFileSync(script, "process.exit(1)");
  expect(() => recordVerified(path, sample, dir)).toThrow("verify-tla.ts pending");
  expect(readFileSync(join(dir, path), "utf8")).toBe("unchanged");
  writeFileSync(script, 'if (process.argv.slice(2).join() !== "pending") process.exit(1)');
  recordVerified(path, sample, dir);
  expect(JSON.parse(readFileSync(join(dir, path), "utf8"))).toEqual(sample());
}));
