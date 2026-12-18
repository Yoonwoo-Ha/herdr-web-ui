import { describe, expect, it } from "bun:test";
import { DIAGRAM_MAX_LINES, gridLine, isBarChart, isDiagram, wideChar, type GridPiece } from "./diagramGrid.ts";

const cols = (pieces: GridPiece[]): number => pieces.reduce((sum, piece) => sum + (piece.kind === "text" ? Array.from(piece.text).length : piece.cols), 0);
const text = (pieces: GridPiece[]): string => pieces.map((piece) => piece.text).join("");

describe("diagram grid", () => {
  it("takes a plain block with box drawing or blocks, short enough to be a picture", () => {
    expect(isDiagram("┌──┐\n│ok│\n└──┘")).toBe(true);
    expect(isDiagram("build ████ 42s")).toBe(true);
    expect(isDiagram("plain words\nand more")).toBe(false);
    expect(isDiagram(`${"─\n".repeat(DIAGRAM_MAX_LINES)}─`)).toBe(false);
  });

  it("counts Hangul, CJK and emoji two cells, arrows and symbols one", () => {
    for (const char of ["한", "漢", "あ", "Ａ", "✅", "❌", "🚀"]) expect(wideChar(char.codePointAt(0)!)).toBe(true);
    for (const char of ["a", "é", "→", "▶", "✓", "•", "─"]) expect(wideChar(char.codePointAt(0)!)).toBe(false);
  });

  it("keeps a box's lines as one text and holds its Hangul to two cells a letter", () => {
    const top = "┌──────────────┐";
    const label = "│  브라우저    │";
    expect(gridLine(top, false)).toEqual([{ kind: "text", text: top }]);
    const pieces = gridLine(label, false);
    expect(pieces).toEqual([{ kind: "text", text: "│  " }, { kind: "cells", text: "브라우저", cols: 8 }, { kind: "text", text: "    │" }]);
    expect(cols(pieces)).toBe(cols(gridLine(top, false)));
    expect(text(pieces)).toBe(label);
  });

  it("holds each run of symbols to its cells and lets marks join the letter before them", () => {
    expect(gridLine("a ✔ b", false)).toEqual([{ kind: "text", text: "a " }, { kind: "cells", text: "✔", cols: 1 }, { kind: "text", text: " b" }]);
    expect(gridLine("❤️ ok", false)).toEqual([{ kind: "cells", text: "❤️", cols: 1 }, { kind: "text", text: " ok" }]);
    expect(gridLine("한🚀x", false)).toEqual([{ kind: "cells", text: "한🚀", cols: 4 }, { kind: "text", text: "x" }]);
    expect(gridLine("│か\u3099│", false)).toEqual([{ kind: "text", text: "│" }, { kind: "cells", text: "か\u3099", cols: 2 }, { kind: "text", text: "│" }]);
    expect(gridLine("✅ 새 파일  끝", false)).toEqual([{ kind: "cells", text: "✅ 새 파일", cols: 10 }, { kind: "text", text: "  " }, { kind: "cells", text: "끝", cols: 2 }]);
  });

  it("reads a labelled █ chart, with eighths and a ░ track, as bars", () => {
    const chart = ["빌드       ████████ 42s", "단위테스트 ███▌ 21s", "lint       █░░░ 6s", "none       ░░░░ 0s"];
    expect(isBarChart(chart)).toBe(true);
    expect(gridLine(chart[1]!, true)).toEqual([{ kind: "cells", text: "단위테스트", cols: 10 }, { kind: "text", text: " " }, { kind: "bar", text: "███▌", cols: 4, fill: 3.5 }, { kind: "text", text: " 21s" }]);
    expect(gridLine(chart[2]!, true)).toContainEqual({ kind: "bar", text: "█░░░", cols: 4, fill: 1 });
    expect(gridLine(chart[3]!, true)).toContainEqual({ kind: "bar", text: "░░░░", cols: 4, fill: 0 });
    for (const line of chart) expect(text(gridLine(line, true))).toBe(line);
  });

  it("keeps the blocks of a logo, a QR code or a column chart as the font draws them", () => {
    expect(isBarChart(["██████╗ ██╗   ██╗", "██╔══██╗╚██╗ ██╔╝"])).toBe(false);
    expect(isBarChart(["█▀▀▀▀▀█ ▄▄ █▀▀▀▀▀█", "█ ███ █ ▀█ █ ███ █"])).toBe(false);
    expect(isBarChart(["  █  ", "█ █ █", "█████"])).toBe(false);
    expect(isBarChart(["   ▅▇", " ▃███", "▁████"])).toBe(false);
    expect(isBarChart(["a ███ b ███"])).toBe(false);
    expect(isBarChart(["CPU ▒▒▒▒ 40%"])).toBe(false);
    expect(gridLine("██╗", false)).toEqual([{ kind: "text", text: "██╗" }]);
  });
});
