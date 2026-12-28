import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { go } from "../go.ts";
import { isPassed, leadTo, letGo, typeAhead } from "../keys-ahead.ts";
import { change as ask } from "../layout.ts";
import { uuid } from "../outbox.ts";
import type { PcView } from "../pc.ts";
import { linkTo, paneOf } from "../pcs.ts";
import { runOf } from "../run.ts";
import { screenAt } from "../way.ts";
import { t } from "../words.ts";
import { folderFor } from "./new-space-parts.ts";
import type { NewSpace } from "./plus.tsx";
import { Failed } from "./tabs.tsx";

interface Pending {
  /** Once the PC has answered. */
  pane?: string;
  /** What the PC ran as it was asked for: a later run gives the ids of its panes out again. */
  run: string | undefined;
  from: string;
  /** What is typed for it goes by this. */
  as: string;
  op: number;
  /** Somebody went elsewhere since they asked for it, also if they came back. */
  left: boolean;
}

interface Notice {
  pc: string;
  why: string;
  uncertain: boolean;
}

/** Whether the PC runs something else by now, whose panes are others though they may have the same id. */
const isOver = (pc: PcView, { run }: Pending): boolean => { const now = runOf(pc); return run !== undefined && now !== undefined && now !== run; };

/** Starts a new workspace with a plain shell immediately, as the Herdr app's sidebar `+` button does. Draws nothing, and tells the App what the buttons are to know (plus.tsx). */
export function NewSpaces({ pcs, chosen, tell }: { pcs: readonly PcView[]; chosen: string | undefined; tell: (now: NewSpace) => void }): null {
  const madeRef = useRef(new Map<string, Pending>());
  const [made, setMade] = useState<ReadonlyMap<string, Pending>>(() => new Map());
  /** Exact server-returned panes whose event had not arrived by the 10s timeout; still reconciled if they arrive late. */
  const lateRef = useRef(new Map<string, Pending>());
  const uncertainRef = useRef(new Set<string>());
  const [notice, setNotice] = useState<Notice | null>(null);
  /** Global type-ahead ownership token only; never suppresses another PC's pending navigation. */
  const latestOpRef = useRef(0);
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  // Open a newly created terminal once its PC reports it (including exact-pane late arrivals), and clean up removed PCs.
  useEffect(() => {
    for (const address of [...uncertainRef.current]) {
      if (!pcs.some((one) => one.address === address)) uncertainRef.current.delete(address);
    }
    if (madeRef.current.size === 0 && lateRef.current.size === 0) return;
    const now = screenAt(location.href);
    let madeChanged = false;
    let opened = false;
    const check = (map: Map<string, Pending>, isLate: boolean): void => {
      // of two that come at once the one that was asked for last leads, whose the typed keys are
      for (const [address, entry] of [...map].sort(([, one], [, other]) => other.op - one.op)) {
        const target = pcs.find((one) => one.address === address);
        if (!target || isOver(target, entry)) {
          map.delete(address);
          if (!isLate) madeChanged = true;
          else { uncertainRef.current.delete(address); setNotice((current) => current && current.pc === address ? null : current); }
          if (!isLate && entry.op === latestOpRef.current) letGo(entry.as);
          continue;
        }
        if (!entry.left && entry.from !== now) {
          entry.left = true;
          if (!isLate && entry.op === latestOpRef.current) letGo(entry.as);
        }
        if (entry.pane === undefined || !paneOf(target, entry.pane)) continue;
        map.delete(address);
        if (!isLate) madeChanged = true;
        else {
          uncertainRef.current.delete(address);
          setNotice((current) => current && current.pc === address ? null : current);
        }
        if (!opened && !entry.left && entry.from === now && !isPassed(entry.as)) {
          opened = true;
          const link = linkTo(target, entry.pane, "terminal");
          const quiet = !isLate && entry.op === latestOpRef.current
            ? leadTo(`${target.address}/v1/panes/${encodeURIComponent(entry.pane)}`, entry.as, screenAt(link)) === false
            : false;
          go(link, false, quiet);
        }
      }
    };
    check(madeRef.current, false);
    check(lateRef.current, true);
    if (madeChanged) setMade(new Map(madeRef.current));
  });

  // One that ended immediately is never reported; arm an independent 10s timer per live PC.
  useEffect(() => {
    const timers = timersRef.current;
    for (const [address, timer] of [...timers]) {
      const target = pcs.find((one) => one.address === address);
      if (!madeRef.current.has(address) || target?.connection !== "live") {
        clearTimeout(timer);
        timers.delete(address);
      }
    }
    for (const [address, entry] of madeRef.current) {
      if (timers.has(address) || entry.pane === undefined) continue;
      const target = pcs.find((one) => one.address === address);
      if (target?.connection !== "live") continue;
      const { op } = entry;
      timers.set(address, setTimeout(() => {
        timers.delete(address);
        const current = madeRef.current.get(address);
        if (!current || current.op !== op) return;
        madeRef.current.delete(address);
        setMade(new Map(madeRef.current));
        if (current.op === latestOpRef.current) letGo(current.as);
        if (!current.left) {
          lateRef.current.set(address, current);
          uncertainRef.current.add(address);
          setNotice({ pc: address, why: t.startedAndGone, uncertain: true });
        }
      }, 10_000));
    }
  });

  useEffect(() => () => {
    for (const timer of timersRef.current.values()) clearTimeout(timer);
    timersRef.current.clear();
  }, []);

  const start = async (pc: PcView, given?: string): Promise<void> => {
    const address = pc.address;
    if (madeRef.current.has(address)) return;
    // Retain ambiguity on an uncertain or timed-out create until the exact pane arrives or the user dismisses the warning.
    if (uncertainRef.current.has(address)) {
      const late = lateRef.current.get(address);
      if (late?.pane !== undefined && !isOver(pc, late) && paneOf(pc, late.pane)) {
        lateRef.current.delete(address);
        uncertainRef.current.delete(address);
        setNotice((current) => current && current.pc === address ? null : current);
        go(linkTo(pc, late.pane, "terminal"), false);
        return;
      }
      setNotice({ pc: address, why: late ? t.startedAndGone : t.maybeDone, uncertain: true });
      return;
    }
    setNotice((current) => current && current.pc === address ? null : current);
    const op = ++latestOpRef.current;
    const from = screenAt(location.href), as = given ?? uuid(), entry: Pending = { run: runOf(pc), from, as, op, left: false }, told = (): void => setMade(new Map(madeRef.current));
    madeRef.current.set(address, entry);
    told();
    if (given === undefined) typeAhead(as);
    const outcome = await ask(address, { do: "new_workspace", folder: folderFor(pc, chosen) });
    // the PC has left the list, or runs something else
    if (madeRef.current.get(address) !== entry) return;
    if ("pane" in outcome && outcome.pane !== null) {
      entry.pane = outcome.pane;
      return told();
    }
    madeRef.current.delete(address);
    told();
    if (op === latestOpRef.current) letGo(as);
    if ("unsure" in outcome) {
      uncertainRef.current.add(address);
      setNotice({ pc: address, why: t.maybeDone, uncertain: true });
    } else if ("failed" in outcome) setNotice({ pc: address, why: `${t.notDone} ${outcome.failed}`, uncertain: false });
  };

  const latest = useRef(start);
  useLayoutEffect(() => { latest.current = start; });
  const now = useMemo((): NewSpace => ({
    start: (pc, given) => void latest.current(pc, given),
    busy: (pc) => made.has(pc.address),
    said: notice !== null && <Failed why={notice.why} onClose={() => {
      if (notice.uncertain) {
        uncertainRef.current.delete(notice.pc);
        lateRef.current.delete(notice.pc);
      }
      setNotice(null);
    }} />,
  }), [made, notice]);
  useLayoutEffect(() => { tell(now); }, [now, tell]);
  return null;
}
