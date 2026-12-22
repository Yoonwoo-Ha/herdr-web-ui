import { describe, expect, it } from "bun:test";
import { HC_UPDATE_FIRST, HC_UPDATE_REQUIRED } from "../packages/protocol/hc-version.ts";
import { bunAsset, published, verdictOf } from "./source-upgrade-probe.ts";

const sentence = "Ovis 0.5.19 needs Bun 1.5 or newer; this PC has 1.4.2. Run `bun upgrade` on the PC, then press Update and restart.";

describe("what an install that did not go through comes to", () => {
  it("is TOLD where the app shows the sentence alone, or behind the command an older updater ran", () => {
    expect(verdictOf(sentence)).toBe("TOLD");
    expect(verdictOf(`/home/u/.bun/bin/bun --bun run failed: $ bun scripts/typecheck.ts\n${sentence}`)).toBe("TOLD");
    expect(verdictOf(`/home/u/.bun/bin/bun --bun run failed: $ bun scripts/typecheck.ts\n${HC_UPDATE_FIRST}`)).toBe("TOLD");
  });

  it("is FAILED for a wall of text, also with the sentence somewhere in it", () => {
    expect(verdictOf("/home/u/.bun/bin/bun --bun run failed: $ bun scripts/typecheck.ts\nUsage: bun run check fast | integration")).toBe("FAILED");
    expect(verdictOf(`error: script "build" exited\n${sentence}`)).toBe("FAILED");
    // the server before was stopped for a start that had to fail
    expect(verdictOf(`${HC_UPDATE_REQUIRED} Previous version restored.`)).toBe("FAILED");
    expect(verdictOf(`${sentence}\nerror: script "typecheck" exited with code 1`)).toBe("FAILED");
  });
});

describe("the Bun the probe downloads", () => {
  it("is the release's file for this system, held to the sum it published", () => {
    expect(bunAsset("linux", "x64")).toBe("bun-linux-x64");
    expect(bunAsset("darwin", "arm64")).toBe("bun-darwin-aarch64");
    expect(() => bunAsset("win32", "x64")).toThrow("Linux and macOS");
    const sums = `${"a".repeat(64)}  bun-linux-x64-baseline.zip\n${"b".repeat(64)}  bun-linux-x64.zip\n`;
    expect(published(sums, "bun-linux-x64.zip")).toBe("b".repeat(64));
    expect(() => published(sums, "bun-linux-aarch64.zip")).toThrow("names no bun-linux-aarch64.zip");
  });
});
