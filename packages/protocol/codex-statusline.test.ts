import { expect, it } from "bun:test";
import { codexStatusMarker, matchesCodexStatusMarker } from "./codex-statusline.ts";

const id = "01a27d18-5609-71b0-b04e-270e1e9c967f";
const marker = "ov#9729446f46b863117797";

it("shares a case-insensitive thread marker for three seconds and accepts the preceding bucket", () => {
  const start = 42 * 3000;
  expect(codexStatusMarker(id.toUpperCase(), start)).toBe(marker);
  expect(codexStatusMarker(id, start + 2999)).toBe(marker);
  expect(codexStatusMarker(id, start + 3000)).not.toBe(marker);
  expect(matchesCodexStatusMarker(marker, id, start - 1)).toBe(false);
  expect(matchesCodexStatusMarker(marker, id, start)).toBe(true);
  expect(matchesCodexStatusMarker(marker, id, start + 5999)).toBe(true);
  expect(matchesCodexStatusMarker(marker, id, start + 6000)).toBe(false);
  expect(matchesCodexStatusMarker(marker, id.slice(0, -1) + "e", start)).toBe(false);
  expect(matchesCodexStatusMarker(marker.slice(0, -1), id, start)).toBe(false);
});

it("never treats a partial or malformed ID as a conversation", () => {
  for (const invalid of ["", id + "x", id.slice(0, -1), id + "\n", id.replace("-", "/"), marker]) {
    expect(codexStatusMarker(invalid)).toBeNull();
    expect(matchesCodexStatusMarker(marker, invalid, 126000)).toBe(false);
  }
});
