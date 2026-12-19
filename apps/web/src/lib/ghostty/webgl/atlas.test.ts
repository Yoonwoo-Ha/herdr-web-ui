import { describe, expect, it } from "bun:test";
import { ATLAS_SIZE, chooseAtlasSize, MAX_ATLAS_SIZE } from "./atlas.ts";

describe("chooseAtlasSize", () => {
  it("selects 4096px when the GPU supports textures at or above MAX_ATLAS_SIZE", () => {
    expect(chooseAtlasSize(16384)).toBe(MAX_ATLAS_SIZE);
    expect(chooseAtlasSize(4096)).toBe(MAX_ATLAS_SIZE);
  });

  it("falls back to 2048px when MAX_TEXTURE_SIZE is between 2048 and 4095", () => {
    expect(chooseAtlasSize(2048)).toBe(ATLAS_SIZE);
    expect(chooseAtlasSize(4095)).toBe(ATLAS_SIZE);
  });

  it("returns 0 when the GPU cannot allocate the minimum atlas size", () => {
    expect(chooseAtlasSize(1024)).toBe(0);
    expect(chooseAtlasSize(0)).toBe(0);
    expect(chooseAtlasSize(Number.NaN)).toBe(0);
  });
});
