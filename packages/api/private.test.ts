import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writePrivate } from "./private.ts";

it("leaves nothing of what it could not write", () => {
  const folder = mkdtempSync(join(tmpdir(), "private-"));
  try {
    mkdirSync(join(folder, "taken", "by"), { recursive: true });
    expect(() => writePrivate(join(folder, "taken"), "words")).toThrow();
    expect(readdirSync(folder)).toEqual(["taken"]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
