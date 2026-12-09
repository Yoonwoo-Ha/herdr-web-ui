import { describe, expect, it } from "bun:test";
import { files } from "./source-scan.ts";

describe("files", () => {
  it("lists the files a pattern matches", () => {
    expect(files("scripts/source-scan.ts")).toEqual(["scripts/source-scan.ts"]);
    expect(files("scripts/source-scan*.ts")).toContain("scripts/source-scan.test.ts");
  });

  it("refuses a pattern that matches nothing, so a check never passes over no files", () => {
    expect(() => files("no-such-folder/**/*.ts")).toThrow("No file matches no-such-folder/**/*.ts");
    // a brace holding a "/" matches nothing in Bun.Glob, though both folders exist
    expect(() => files("{src/components,src/lib/relay}/**/*.ts")).toThrow("No file matches");
  });
});
