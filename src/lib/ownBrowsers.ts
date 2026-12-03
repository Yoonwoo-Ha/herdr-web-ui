/**
 * The person's own browsers on a PC as its server finds them (GET /api/browser/own, server/browser-host/own.ts), for
 * Settings → Browser → Browser agents use: which are installed there, and how each stands for agents.
 */
import { useEffect, useState } from "react";
import { machinePath } from "../../shared/machines.ts";
import { OVIS_AGENT_BROWSER, ownBrowsersAnswer, type AgentBrowserChoice, type OwnBrowserStatus } from "../../shared/browser-own.ts";
import { apiFetch } from "./api-request-id.ts";
import { usePageVisible } from "./visibility.ts";

/** how often the list is read again while one of them is chosen: its state changes in that browser, not in this page */
export const OWN_BROWSERS_POLL_MS = 4000;

/** each PC's last answer, kept while the app runs: a page opened again is drawn as it was left, not grown when that PC answers */
const answered = new Map<string, OwnBrowserStatus[]>();

/** Tests only: the next page opens as on a PC that has not answered yet. */
export function forgetOwnBrowsersForTests(): void {
  answered.clear();
}

/**
 * `machineId`'s own browsers (null: not asked): read when the page shows, when it comes back into sight and after
 * `chosen` changes, and every few seconds while `chosen` is one of them. Null until that PC first answers; a read
 * that did not reach it, or an older server that has no such list, keeps what is shown.
 */
export function useOwnBrowsers(machineId: string | null, chosen: AgentBrowserChoice): OwnBrowserStatus[] | null {
  const [found, setFound] = useState<{ machineId: string; browsers: OwnBrowserStatus[] } | null>(null);
  const visible = usePageVisible();
  const watched = chosen !== OVIS_AGENT_BROWSER;
  useEffect(() => {
    if (machineId === null || !visible) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // the next read only once this one is answered (or failed), so a slow PC's answers are never overtaken and dropped
    const read = () => {
      void apiFetch(machinePath(machineId, "browser/own"), { cache: "no-store", signal: AbortSignal.timeout(OWN_BROWSERS_POLL_MS * 3) })
        .then(async (answer) => answer.ok ? ownBrowsersAnswer(await answer.json()) : null)
        .then((answer) => {
          if (!alive || answer === null) return;
          answered.set(machineId, answer.browsers);
          setFound({ machineId, browsers: answer.browsers });
        }, () => {
          // the PC did not answer: its browsers stay listed, but none is said to be connected on its word from before
          const known = answered.get(machineId);
          if (!alive || known === undefined) return;
          const stale = known.map((browser) => browser.state === "connected" ? { ...browser, state: "ready" as const } : browser);
          answered.set(machineId, stale);
          setFound({ machineId, browsers: stale });
        })
        .finally(() => { if (alive && watched) timer = setTimeout(read, OWN_BROWSERS_POLL_MS); });
    };
    read();
    return () => { alive = false; clearTimeout(timer); };
  }, [machineId, visible, watched, chosen]);
  if (machineId === null) return null;
  return found !== null && found.machineId === machineId ? found.browsers : answered.get(machineId) ?? null;
}
