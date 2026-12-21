import { Fragment, useMemo, type ReactNode } from "react";

import { edgeGaps, gridLine, isBarChart, type EdgeGap, type GridPiece } from "../lib/diagramGrid.ts";
import { splitFilePaths } from "../lib/filePaths.ts";
import { normalizeCode } from "../lib/highlight.ts";
import { FilePathLink, linksFilePaths } from "./FilePathLink.tsx";

// one cell is 1ch of the code font, its row the font's own height (JetBrains Mono: 1.32em), so box lines and blocks meet
export const DIAGRAM_CODE_CLS = "[&_.hl-code]:leading-[1.32]";

function Piece({ piece }: { piece: GridPiece }) {
  switch (piece.kind) {
    case "text": return <>{piece.text}</>;
    case "cells": return <span className="diagram-cells inline-block whitespace-pre overflow-visible align-top" style={{ width: `${piece.cols}ch` }}>{piece.text}</span>;
    case "bar":
      // the bar's characters stay in the text, unseen, so a copy or a find reads what the agent wrote
      return (
        <span className="diagram-bar relative inline-block align-top text-transparent" style={{ width: `${piece.cols}ch` }}>
          {piece.fill < piece.cols && <span aria-hidden="true" className="absolute inset-x-0 top-[22%] bottom-[22%] rounded-xs bg-[color-mix(in_srgb,var(--text-dim)_22%,transparent)]" />}
          {piece.fill > 0 && <span aria-hidden="true" className="diagram-bar-fill absolute left-0 top-[22%] bottom-[22%] rounded-xs bg-accent" style={{ width: `${piece.fill}ch` }} />}
          {piece.text}
        </span>
      );
  }
}

function pieces(text: string, bars: boolean): ReactNode {
  return gridLine(text, bars).map((piece, index) => <Piece key={index} piece={piece} />);
}

const NO_GAPS: readonly EdgeGap[] = [];

/** `draw` for the line's text, with the spaces of each gap between in the cells it is given. */
function withGaps(line: string, gaps: readonly EdgeGap[], draw: (text: string) => ReactNode): ReactNode {
  if (gaps.length === 0) return draw(line);
  const ends = [0, ...gaps.map((gap) => gap.at + gap.spaces)];
  return ends.map((from, index) => {
    const gap = gaps[index];
    return (
      <Fragment key={from}>
        {draw(line.slice(from, gap?.at))}
        {gap !== undefined && <Piece piece={{ kind: "cells", text: " ".repeat(gap.spaces), cols: gap.cols }} />}
      </Fragment>
    );
  });
}

/**
 * A plain code block of box drawing or blocks (lib/diagramGrid.ts) on the terminal's grid: wide letters two cells, a
 * symbol the code font lacks one, rows touching. A box's edge the agent padded wrong stands in its column (edgeGaps),
 * the text as written. A bar chart's █ bars are drawn as bars. File paths open as in any
 * plain block, each drawn on the grid too.
 */
export function DiagramCode({ code, open }: { code: string; open: ((path: string) => void) | null }) {
  // every line as written, a last empty one too, as a highlighted block keeps it
  const lines = useMemo(() => normalizeCode(code).split("\n"), [code]);
  const bars = useMemo(() => isBarChart(lines), [lines]);
  const gaps = useMemo(() => edgeGaps(lines), [lines]);
  const links = open !== null && linksFilePaths(code);
  return (
    <pre className="hl-code markdown-diagram">
      <code>
        {lines.map((line, index) => (
          <Fragment key={index}>
            {withGaps(line, gaps.get(index) ?? NO_GAPS, (text) => links
              ? splitFilePaths(text).map((part, n) => typeof part === "string"
                ? <Fragment key={n}>{pieces(part, bars)}</Fragment>
                : <FilePathLink key={n} path={part.path} code={false} open={open}>{pieces(part.path, bars)}</FilePathLink>)
              : pieces(text, bars))}
            {index < lines.length - 1 && "\n"}
          </Fragment>
        ))}
      </code>
    </pre>
  );
}
