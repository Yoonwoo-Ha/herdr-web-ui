import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  readWindowBounds,
  resolveWindowBounds,
  writeWindowBounds,
} from "./window-bounds.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-bounds-"));
  dirs.push(dir);
  return dir;
}

describe("window bounds persistence", () => {
  it("reads back saved bounds and ignores missing or corrupt files", () => {
    const path = join(folder(), "window-bounds.json");
    expect(readWindowBounds(path)).toBeNull();
    writeWindowBounds(path, { x: 120, y: 80, width: 1440, height: 900, maximized: true });
    expect(readWindowBounds(path)).toEqual({ x: 120, y: 80, width: 1440, height: 900, maximized: true });
    for (const broken of ["{", "[]", JSON.stringify({ width: 100, height: 900 }), JSON.stringify({ width: "wide", height: 900 })]) {
      writeFileSync(path, broken);
      expect(readWindowBounds(path)).toBeNull();
    }
  });

  it("drops a partial coordinate pair rather than restoring half a position", () => {
    const path = join(folder(), "window-bounds.json");
    writeFileSync(path, JSON.stringify({ x: 100, width: 1200, height: 800, maximized: false }));
    expect(readWindowBounds(path)).toEqual({ width: 1200, height: 800, maximized: false });
  });
});

describe("resolveWindowBounds", () => {
  const primary = { x: 0, y: 25, width: 1512, height: 957 };
  const external = { x: 1512, y: 0, width: 2560, height: 1415 };

  it("uses defaults clamped to the primary display when nothing is saved", () => {
    expect(resolveWindowBounds(null, [primary])).toEqual({
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      maximized: false,
    });
    expect(resolveWindowBounds(null, [{ x: 0, y: 0, width: 1024, height: 700 }])).toEqual({
      width: 1024,
      height: 700,
      maximized: false,
    });
  });

  it("restores a window visible on any connected display", () => {
    expect(resolveWindowBounds({ x: 1700, y: 120, width: 1600, height: 1000, maximized: false }, [primary, external])).toEqual({
      x: 1700,
      y: 120,
      width: 1600,
      height: 1000,
      maximized: false,
    });
  });

  it("centers on the primary display and clamps size when an external display is gone", () => {
    expect(resolveWindowBounds({ x: 2000, y: 100, width: 2200, height: 1200, maximized: true }, [primary])).toEqual({
      width: 1512,
      height: 957,
      maximized: true,
    });
  });

  it("centers on the primary display when clamping a wide off-left window leaves it off-screen", () => {
    expect(resolveWindowBounds({ x: -1800, y: 100, width: 2200, height: 800, maximized: false }, [primary])).toEqual({
      width: 1512,
      height: 800,
      maximized: false,
    });
  });

  it("clamps a slightly negative top edge back into the display work area", () => {
    expect(resolveWindowBounds({ x: 100, y: 20, width: 1200, height: 800, maximized: false }, [primary])).toEqual({
      x: 100,
      y: 25,
      width: 1200,
      height: 800,
      maximized: false,
    });
  });
});
