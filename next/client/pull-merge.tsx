import { GitMerge } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BTN } from "./buttons.ts";
import { within } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { pw } from "./pull-words.ts";
import { pcApi, readError } from "./settings-parts.tsx";
import { Sure } from "./sure.tsx";
import { fetch } from "./way.ts";
import { t } from "./words.ts";

/** What says whether a pull request can be merged, and which one that is. An older PC says none of it. */
export interface Stands { title: string; state: "open" | "closed" | "merged"; draft: boolean; head_ref: string; base_ref: string; head_oid?: string; merge_state?: string; merge_queue?: boolean; mergeable?: boolean; merge_method?: "merge" | "squash" | "rebase"; checks?: readonly { state: string }[]; threads?: readonly unknown[]; threads_truncated?: boolean }

function whyNot({ state, draft, merge_queue: queue, merge_state: how, mergeable }: Stands): string | null {
  if (mergeable) return null;
  const { not } = pw;
  return state !== "open" ? not[state] : draft ? not.draft : how === "blocked" || how === "behind" || how === "dirty" || how === "unknown" ? not[how] : queue ? not.queue : not.other;
}

/** Whether the two are one and the same thing to merge. */
const isSame = (one: Stands, other: Stands): boolean => one.head_oid === other.head_oid && one.base_ref === other.base_ref && one.merge_method === other.merge_method;
/** What of it is not in order by then, which GitHub lets pass: whoever is asked is told. */
function amiss({ checks = [], threads = [], threads_truncated: more }: Stands): string[] {
  const many = (state: string): number => checks.filter((check) => check.state === state).length, failing = many("fail"), running = many("pending");
  return [...failing > 0 ? [pw.failing(failing)] : [], ...running > 0 ? [pw.running(running)] : [], ...threads.length > 0 ? [pw.open(`${threads.length}${more ? "+" : ""}`)] : more ? [pw.unread] : []];
}

/**
 * Merges a pull request, which nobody takes back: a press looks at it anew, and only where GitHub still would merge it a window of its own
 * asks. What is merged is the commit that was read then, into the base of then: the PC refuses anything else. `anew` reads it again past what the PC keeps.
 */
export function Merge({ pc, number, repo, asks, view, anew, look }: { pc: PcView; number: number; repo: string; asks: Record<string, string>; view: Stands; anew: () => Promise<Stands | null>; /** Has the window show it as it is by now. */ look: () => void }) {
  const [busy, setBusy] = useState<"looks" | "merges" | null>(null), [sure, setSure] = useState<{ now: Stands; at: string; from: Record<string, string> } | null>(null), [said, setSaid] = useState<string | null>(null), going = useRef(false), here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const why = whyNot(view), method = view.merge_method ?? "merge", /** What the window shows by now: it may be read again at any time. */ shown = useRef(view);
  useEffect(() => {
    shown.current = view;
    // nobody says yes to what the window behind the question does not show any more
    if (sure && !going.current && !(view.mergeable && isSame(sure.now, view))) { setSure(null); setSaid(whyNot(view) ?? pw.changed); }
  }, [view]);
  const asked = async (): Promise<void> => {
    if (going.current) return;
    going.current = true;
    setBusy("looks");
    setSaid(null);
    const now = await anew().catch(() => null);
    going.current = false;
    if (!here.current) return;
    setBusy(null);
    // nobody is asked about another one than they have read
    if (!now?.head_oid || !now.mergeable || !shown.current.mergeable || !isSame(now, shown.current)) { setSaid(now ? whyNot(now) ?? pw.changed : pw.not.other); return look(); }
    // what is asked about is what goes, whatever becomes of its pane and folder meanwhile
    setSure({ now, at: pcApi(pc, "workspace/pr/merge"), from: asks });
  };
  const merges = async ({ now: { head_oid, base_ref, merge_method: method = "merge" }, at, from }: NonNullable<typeof sure>): Promise<void> => {
    if (going.current) return;
    going.current = true;
    setBusy("merges");
    setSaid(null);
    let failed: string | null = null;
    try {
      const answer = await fetch(at, { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify({ ...from, number, repo, head_oid, base_ref, method }), signal: within(90_000) });
      if (!answer.ok) { const { code, message } = await readError(answer, pw.refused); failed = code === "pull_request_changed" ? pw.changed : code === "merge_queue" ? pw.not.queue : message; }
      else {
        const result = await answer.json() as { state?: string };
        if (result.state === "enqueued") failed = pw.queued;
        else if (result.state !== undefined && result.state !== "merged") failed = pw.refused;
      }
    } catch { failed = t.maybeDone; }
    going.current = false;
    if (!here.current) return;
    setBusy(null);
    setSure(null);
    setSaid(failed ?? pw.merged);
    look();
  };
  return <div className="flex flex-col items-end gap-1.5 pt-4 sheet:items-stretch">
    {(said ?? why) !== null && <p role="status" className="text-sm text-dim wrap-anywhere">{said ?? why}</p>}
    {view.state === "open" && <button type="button" className={`${BTN} disabled:opacity-50`} disabled={why !== null || busy !== null} onClick={() => void asked()}><GitMerge size={16} aria-hidden />{busy === "looks" ? pw.looks : pw.merge[method]}</button>}
    {sure && <Sure title={pw.sure(number)} text={pw.asks(sure.now.title, sure.now.head_ref, sure.now.base_ref)} said={amiss(sure.now).join(" ") || null} yes={busy === "merges" ? pw.merging : pw.merge[sure.now.merge_method ?? "merge"]} busy={busy === "merges"} act={() => void merges(sure)} onClose={() => { if (!going.current) setSure(null); }} />}
  </div>;
}
