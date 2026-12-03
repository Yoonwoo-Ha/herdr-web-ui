/**
 * What each pane's agent did in the browser Ovis drives for it (GET /api/browser/steps, server/agent-tools/browser-calls.ts),
 * as the right panel tells it: whichever browser that is (the desktop app's built-in one, the PC's own), so it is asked
 * of the PC the panel shows, read again every few seconds while the page is in sight.
 */
import { useEffect, useState } from "react";
import { machinePath } from "../../shared/machines.ts";
import type { BrowserPaneSteps, BrowserStep, BrowserStepCall } from "../../shared/protocol.ts";
import { apiFetch } from "./api-request-id.ts";
import { SERVER_BROWSER_POLL_MS } from "./serverBrowser.ts";

const CALLS: ReadonlySet<string> = new Set<BrowserStepCall>(["open", "back", "snapshot", "click", "hover", "type", "press", "select", "wait", "screenshot", "evaluate", "tab_new", "tab_select", "tab_close"]);
const text = (value: unknown): string | null => typeof value === "string" ? value : null;

function step(value: unknown): BrowserStep[] {
  const row = typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
  const at = row["at"], call = row["call"];
  if (typeof at !== "number" || !Number.isFinite(at) || typeof call !== "string" || !CALLS.has(call)) return [];
  return [{ at, call: call as BrowserStepCall, target: text(row["target"]), title: text(row["title"]) ?? "", address: text(row["address"]) ?? "", tab: text(row["tab"]) }];
}

/** the PC's answer as this page reads it; null when it is no list of panes */
export function browserSteps(value: unknown): BrowserPaneSteps[] | null {
  const panes = typeof value === "object" && value !== null ? (value as { panes?: unknown }).panes : undefined;
  if (!Array.isArray(panes)) return null;
  return panes.flatMap((row) => {
    const pane = typeof row === "object" && row !== null ? row as Record<string, unknown> : {};
    const id = text(pane["pane"]);
    return id === null ? [] : [{ pane: id, agent: text(pane["agent"]), steps: Array.isArray(pane["steps"]) ? pane["steps"].flatMap(step) : [] }];
  });
}

/** each pane's steps, newest first, by pane id, of `machineId` (null: none asked); empty until its PC answers, or where it tells none */
export function useBrowserSteps(machineId: string | null): ReadonlyMap<string, BrowserPaneSteps> {
  const [steps, setSteps] = useState<ReadonlyMap<string, BrowserPaneSteps>>(new Map());
  useEffect(() => {
    setSteps(new Map());
    if (machineId === null) return;
    let alive = true;
    // reads may overlap on a slow link: only an answer newer than the one shown replaces it
    let asked = 0, shown = 0;
    const read = () => {
      if (document.visibilityState === "hidden") return;
      const ask = ++asked;
      // a PC that tells no steps (an older one) or refuses them answers no list: its cards show without a line
      void apiFetch(machinePath(machineId, "browser/steps"), { cache: "no-store" })
        .then(async (answer) => {
          if (answer.ok) return browserSteps(await answer.json()) ?? [];
          // an unread body holds the connection's buffer (a file descriptor in Electron) until it is let go
          void answer.body?.cancel().catch(() => {});
          return [];
        })
        .then((panes) => {
          if (!alive || ask < shown) return;
          shown = ask;
          setSteps(new Map(panes.map((pane) => [pane.pane, pane])));
        }, () => {});
    };
    read();
    const timer = setInterval(read, SERVER_BROWSER_POLL_MS);
    document.addEventListener("visibilitychange", read);
    return () => { alive = false; clearInterval(timer); document.removeEventListener("visibilitychange", read); };
  }, [machineId]);
  return steps;
}
