import { labelledAgent } from "../../shared/supported-agents.ts";

/**
 * Lines herdr scrolls a pane per wheel report: its `ui.mouse_scroll_lines` default. The browser
 * cannot read the PC's herdr config, so a changed value only changes how far one report goes.
 */
export const HERDR_MOUSE_SCROLL_LINES = 3;

/**
 * SGR wheel reports for wheel `lines` (up when positive) over a mirrored pane whose screen herdr keeps no history for, or
 * null when they must not be sent. A mirror carries no mouse modes, so only pi, whose full-screen view reads them, gets them
 * (#1446): a shell would print them as text. `agent` is herdr's label, so a launcher that runs pi counts as pi.
 */
export function mirrorWheelReports(mirrored: boolean, agent: string | null | undefined, lines: number, cols: number, rows: number): string | null {
  if (!mirrored || labelledAgent(agent) !== "pi" || lines === 0) return null;
  const steps = Math.max(1, Math.round(Math.abs(lines) / HERDR_MOUSE_SCROLL_LINES));
  return `\x1b[<${lines > 0 ? 64 : 65};${Math.max(1, Math.ceil(cols / 2))};${Math.max(1, Math.ceil(rows / 2))}M`.repeat(steps);
}

export function wheelSteps(pixels: number, stepPixels: number): { steps: number; rest: number } {
  if (!(stepPixels > 0) || !Number.isFinite(pixels)) return { steps: 0, rest: 0 };
  const steps = Math.trunc(pixels / stepPixels);
  return { steps, rest: pixels - steps * stepPixels };
}

export function finalStep(rest: number, stepPixels: number): -1 | 0 | 1 {
  if (!(stepPixels > 0) || !Number.isFinite(rest)) return 0;
  return Math.abs(rest) >= stepPixels / 2 ? (Math.sign(rest) as -1 | 1) : 0;
}
