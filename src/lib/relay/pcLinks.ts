import { useEffect, useMemo, useReducer, useRef } from "react";
import { machinePath, pcServerId, windowPcId, type Machine } from "../../../shared/machines.ts";
import { SERVER_ID_PATTERN } from "../../../shared/relay-id.ts";
import { useLinkPcs, useMachineRow, usePagePcs } from "../../components/PagePcs.tsx";
import { getTransport } from "../transport.ts";
import { usePageVisible } from "../visibility.ts";
import { otherPcId } from "./otherPcs.ts";
import { PC_RECHECK_MS } from "./pcHub.ts";
import { keepPcLinks, keptPcLinks, pcLinksAnswer, pcLinksRead, prunePcLinks, type KeptPcLinks, type PcLinksRead } from "./pcLinksCache.ts";
import { reportRead, reportReached } from "./pcLinksReach.ts";
import type { PcRowWord } from "./pcRow.ts";


interface Target { readonly server_id: string; readonly word: PcRowWord; readonly machineId: string | null }

/**
 * One timer and one cancellation scope per visible On row, unaffected by changes to neighbouring rows. `shown`: a surface
 * showing other PCs' state is on screen, which is what makes the page check them; this reader asks for no check itself,
 * so it stops once those surfaces close.
 */
export function usePcLinks(shown: boolean, targets: readonly Target[], selfDeviceKey: string | null): PcLinksRead {
  const visible = usePageVisible() && shown;
  const work = useRef(new Map<string, { machineId: string; stop(): void; answer: KeptPcLinks | null }>());
  const [answers, changed] = useReducer((n: number) => n + 1, 0);
  // each PC's kept answer, read and parsed once until a live read replaces it, not on every draw
  const kept = useRef(new Map<string, KeptPcLinks | null>());
  useEffect(() => {
    if (!visible) return;
    prunePcLinks(Date.now());
    kept.current.clear();
  }, [visible]);
  useEffect(() => {
    const jobs = work.current;
    return () => { for (const job of jobs.values()) job.stop(); jobs.clear(); };
  }, []);
  useEffect(() => {
    const wanted = new Map<string, string>();
    for (const { server_id: id, machineId, word } of targets) {
      if (visible && word === "on" && SERVER_ID_PATTERN.test(id) &&
        (machineId === "local" || machineId === otherPcId(id) || machineId === windowPcId(id))) wanted.set(id, machineId);
    }
    for (const [id, job] of work.current) {
      if (wanted.get(id) !== job.machineId) { job.stop(); work.current.delete(id); }
    }
    for (const [id, machineId] of wanted) {
      if (work.current.has(id)) continue;
      const lifetime = new AbortController();
      const refresh = async () => {
        if (document.visibilityState === "hidden") return;
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(5_000)]);
        const expired = () => {
          // A transport may still be draining a late response body. The last observation is no longer live now.
          if (!lifetime.signal.aborted) { job.answer = null; changed(); }
        };
        signal.addEventListener("abort", expired, { once: true });
        let answer: KeptPcLinks | null = null;
        try {
          const response = await getTransport().fetch(machinePath(machineId, "pc-links"), { signal });
          if (response.ok) {
            const body: unknown = await response.json();
            answer = pcLinksAnswer(body);
          }
          // An old PC has no route; the window proxy can also return 404 when its row disappeared.
          if (!signal.aborted && (answer || response.status === 404)) { keepPcLinks(id, answer); kept.current.set(id, answer); }
        } catch { /* a failed read has only display history, never live presence */ }
        finally { signal.removeEventListener("abort", expired); }
        if (signal.aborted) return;
        job.answer = answer;
        changed();
      };
      const timer = setInterval(() => { void refresh(); }, PC_RECHECK_MS);
      const job = { machineId, stop: () => { lifetime.abort(); clearInterval(timer); }, answer: null as KeptPcLinks | null };
      work.current.set(id, job);
      void refresh();
    }
  });

  // one result while no answer, no row's word and nothing else it is read from changes: the map draws nothing again
  const asked = targets.map(({ server_id, machineId, word }) => `${server_id}:${machineId ?? ""}:${word}`).join(" ");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the targets as they were when their key last changed
  const stable = useMemo(() => targets, [asked]);
  const { read, reachedKey } = useMemo(() => {
    const now = Date.now(), answered: { id: string; answer: KeptPcLinks; live: boolean }[] = [];
    for (const { server_id: id, machineId, word } of stable) {
      if (!visible || word === "removed" || !SERVER_ID_PATTERN.test(id)) continue;
      const job = work.current.get(id);
      const live = word === "on" && job?.machineId === machineId ? job.answer : null;
      if (!live && !kept.current.has(id)) kept.current.set(id, keptPcLinks(id, now));
      const answer = live ?? kept.current.get(id) ?? null;
      if (answer) answered.push({ id, answer, live: !!live });
    }
    const { read, reached } = pcLinksRead(answered, selfDeviceKey, now);
    return { read, reachedKey: [...reached].sort().join(" ") };
  }, [answers, stable, visible, selfDeviceKey]);
  useEffect(() => {
    reportReached(work, reachedKey === "" ? null : reachedKey.split(" "));
  }, [reachedKey]);
  useEffect(() => () => reportReached(work, null), []);
  return read;
}

/**
 * The one reader of a page (PagePcs mounts it, reading while any surface shows other PCs' state): every On PC's answer
 * over the sessions this page already has, one request per PC a minute, which the list, the sidebar and the map all read (reached, usePageLinksRead).
 */
export function PageLinksReader({ shown, machines }: { readonly shown: boolean; readonly machines: readonly Machine[] }) {
  const read = useMapPcLinks(shown, machines, null);
  useEffect(() => { reportRead(read); }, [read]);
  useEffect(() => () => reportRead(null), []);
  return null;
}

/**
 * The map supplies its roster and this device's pcLinksDeviceKey. Only the viewing device's own sessions are read. The
 * map's own PC is not read: its roster is its answer (orbitInventory projects it with pcLinks, as its server would).
 */
export function useMapPcLinks(shown: boolean, machines: readonly Machine[], selfDeviceKey: string | null) {
  const page = usePagePcs(), rowOf = useMachineRow(), links = useLinkPcs(machines);
  const own = page.ownPc ?? page.ownId;
  const ids = new Set([...page.account, ...(page.desktop?.pcs ?? []), ...(page.accountCheck?.pcs.directory ?? [])].map(pc => pc.server_id));
  ids.delete(own ?? "");
  const targets: Target[] = [];
  for (const id of ids) {
    const machineId = page.relayPage ? otherPcId(id) : windowPcId(id);
    const machine = machines.find(m => m.id === machineId);
    const listed = machine ?? machines.find(m => pcServerId(m) === id);
    const row = listed ? rowOf(listed) : page.accountPcs.find(item => item.pc.server_id === id)?.row ?? links.rowOf(id);
    targets.push({ server_id: id, word: row.word, machineId: machine ? machineId : null });
  }
  return usePcLinks(shown, targets, selfDeviceKey);
}
