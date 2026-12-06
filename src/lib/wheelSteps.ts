import { HERDR_MOUSE_SCROLL_LINES } from "../../shared/herdr-input.ts";
import { labelledAgent } from "../../shared/supported-agents.ts";

// the value is shared with the server, which hands herdr that many lines per report (server/windows-control.ts)
export { HERDR_MOUSE_SCROLL_LINES };

/**
 * SGR wheel reports for wheel `lines` (up when positive) over a mirrored pane whose screen herdr keeps no history for, or
 * null when they must not be sent. A mirror carries no mouse modes, so only pi, whose full-screen view reads them, gets them
 * (#1446): a shell would print them as text. `agent` is herdr's label, so a launcher that runs pi counts as pi.
 * On herdr's Windows control session (`windows`) Claude Code gets them too: that session hands herdr a wheel report as a
 * wheel (server/windows-control.ts), which herdr routes by the program's own mouse mode, so none is typed as text.
 */
export function mirrorWheelReports(mirrored: boolean, agent: string | null | undefined, lines: number, cols: number, rows: number, windows = false): string | null {
  const program = labelledAgent(agent);
  if (!mirrored || lines === 0 || (program !== "pi" && !(windows && program === "claude"))) return null;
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
