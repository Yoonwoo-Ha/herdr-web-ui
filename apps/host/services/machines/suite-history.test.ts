import { afterEach, expect, test } from "bun:test";
import { tempFolders } from "../../../../packages/protocol/fs-test-helpers.ts";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileSuiteHistory } from "./suite-history.ts";

const newDir = tempFolders("ovis-suite-history-");
afterEach(newDir.removeAll);

test("writes nothing over a history file it cannot read, and keeps every other PC's entry", async () => {
  const dir = newDir();
  const path = join(dir, "relay-pc-suites.json");
  const other = JSON.stringify({ "pc-other": { key: "other-key", suite: { best: 2 } } });
  writeFileSync(path, other, { mode: 0o600 });
  chmodSync(path, 0o200);
  // the file is there and cannot be read (not as root, which reads it all the same)
  expect(() => readFileSync(path, "utf8")).toThrow();
  const history = fileSuiteHistory(path);
  await expect(history.update("pc-this", "this-key", () => ({ best: 1 }))).rejects.toThrow();
  chmodSync(path, 0o600);
  expect(readFileSync(path, "utf8")).toBe(other);
});

test("starts a history that is not there yet", async () => {
  const dir = newDir();
  const path = join(dir, "relay-pc-suites.json");
  await fileSuiteHistory(path).update("pc-this", "this-key", () => ({ best: 1 }));
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ "pc-this": { key: "this-key", suite: { best: 1 } } });
});
