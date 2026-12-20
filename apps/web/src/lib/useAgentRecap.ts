import { useLayoutEffect, useRef, useState } from "react";
import { parseAgentRecap, supportsAgentRecap, type AgentRecap } from "./agentRecap.ts";
import type { GhosttyTerminal } from "./ghostty/terminal.ts";
import { frameRows, type ScreenRows } from "./terminalScreen.ts";
import { usePageVisible } from "./visibility.ts";

interface Selection {
  target: string;
  agent: string;
  session: string | null;
  stale: AgentRecap | null;
}

// Menus can invalidate the composer while leaving the recap rows in place.
function hasRecapRows(screen: ScreenRows, rows: number): boolean {
  for (let row = screen.baseY; row < Math.min(screen.baseY + rows, screen.length); row++) {
    const text = screen.getLine(row)?.translateToString(true);
    if (text && /^\s*(?:[↳◆※]\uFE0E? [Rr]ecap:|❯ \/recap$|┃  ◆ Recap$|Next: )/u.test(text)) return true;
  }
  return false;
}

export function useAgentRecap(terminal: GhosttyTerminal | null, target: string, agent: string | null, session: string | null, shown: boolean): AgentRecap | null {
  const visible = usePageVisible();
  const watching = visible && shown;
  const selection = useRef<Selection | null>(null);
  const [recap, setRecap] = useState<AgentRecap | null>(null);
  useLayoutEffect(() => {
    if (!terminal || !supportsAgentRecap(agent)) return;
    // Remember a change of selection even in Terminal, without following its output there.
    if (!watching && selection.current?.session === session) return;
    let frame: number | null = null;
    let written = false;
    const readSelection = (wrote: boolean): AgentRecap | null => {
      const screen = frameRows(terminal);
      if (screen.viewportY !== screen.baseY) return null;
      const next = parseAgentRecap(agent, screen, terminal.rows);
      const previous = selection.current;
      if (previous?.target !== target || previous.agent !== agent) {
        selection.current = { target, agent, session, stale: null };
        return next;
      }
      if (previous.session !== session) {
        if (next || !hasRecapRows(screen, terminal.rows)) selection.current = { target, agent, session, stale: next };
        return null;
      }
      if (!previous.stale) return next;
      if (!next) {
        if (wrote && !hasRecapRows(screen, terminal.rows)) previous.stale = null;
        return null;
      }
      if (next.summary === previous.stale.summary) return null;
      if (next.next && next.next === previous.stale.next) return { summary: next.summary };
      previous.stale = null;
      return next;
    };
    const read = () => {
      frame = null;
      const fresh = readSelection(written);
      written = false;
      const next = watching ? fresh : null;
      setRecap(current => next?.summary === current?.summary && next?.next === current?.next ? current : next);
    };
    read();
    if (!watching) return;
    const schedule = () => { frame ??= requestAnimationFrame(read); };
    const parsed = terminal.onWriteParsed(() => { written = true; schedule(); });
    const resized = terminal.onResize(schedule);
    const scrolled = terminal.onScroll(schedule);
    return () => {
      parsed.dispose();
      resized.dispose();
      scrolled.dispose();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [terminal, target, agent, session, watching]);
  return terminal && watching && supportsAgentRecap(agent) ? recap : null;
}
