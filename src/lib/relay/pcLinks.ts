import { useEffect, useReducer, useRef } from "react";
import { machinePath, pcServerId, windowPcId, type Machine } from "../../../shared/machines.ts";
import type { PcLinks } from "../../../shared/pc-links.ts";
import { SERVER_ID_PATTERN } from "../../../shared/relay-id.ts";
import { useLinkPcs, useMachineRow, usePagePcDemand, usePagePcs } from "../../components/PagePcs.tsx";
import { currentLocale, t } from "../i18n.ts";
import { getTransport } from "../transport.ts";
import { usePageVisible } from "../visibility.ts";
import { otherPcId } from "./otherPcs.ts";
import { PC_RECHECK_MS } from "./pcHub.ts";
import { keepPcLinks, keptPcLinks, pcLinksAnswer, prunePcLinks } from "./pcLinksCache.ts";
import type { PcRowWord } from "./pcRow.ts";

interface Target { readonly server_id: string; readonly word: PcRowWord; readonly machineId: string | null }

function display(answer: PcLinks, live: boolean, now: number) {
  const at = new Date(answer.checked_at);
  const today = at.toDateString() === new Date(now).toDateString();
  const when = at.toLocaleString(currentLocale(), { ...(today ? {} : { month: "short", day: "numeric" }), hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return { checked_at: answer.checked_at, dimmed: !live, lastChecked: live ? null : t("Last checked {when}", { when }),
    links: answer.links.map(link => ({ ...link, state: live ? link.state : null, connected: live && link.state === "connected" })),
    browsers: answer.browsers.map(b => ({ ...b, connected: live && b.connected,
      folded: b.last_seen_at !== null && now - Date.parse(b.last_seen_at) > 30 * 86_400_000 })),
    devices: answer.devices.map(d => ({ account_device_key: d.account_device_key, connected: live && d.connected,
      ...(live && d.connected && d.route ? { route: d.route } : {}) })),
  };
}

/** One timer and one cancellation scope per visible On row, unaffected by changes to neighbouring rows. */
export function usePcLinks(shown: boolean, targets: readonly Target[], selfDeviceKey: string | null) {
  const visible = usePageVisible() && shown;
  usePagePcDemand(visible);
  const work = useRef(new Map<string, { machineId: string; stop(): void; answer: PcLinks | null }>());
  const [, changed] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (visible) prunePcLinks(Date.now());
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
        let answer: PcLinks | null = null;
        try {
          const response = await getTransport().fetch(machinePath(machineId, "pc-links"), { signal });
          if (response.ok) {
            const body: unknown = await response.json();
            answer = pcLinksAnswer(body);
          }
          // An old PC has no route; the window proxy can also return 404 when its row disappeared.
          if (!signal.aborted && (answer || response.status === 404)) keepPcLinks(id, answer);
        } catch { /* a failed read has only display history, never live presence */ }
        finally { signal.removeEventListener("abort", expired); }
        if (signal.aborted) return;
        job.answer = answer;
        changed();
      };
      const timer = setInterval(() => { void refresh(); }, PC_RECHECK_MS);
      const job = { machineId, stop: () => { lifetime.abort(); clearInterval(timer); }, answer: null as PcLinks | null };
      work.current.set(id, job);
      void refresh();
    }
  });

  const now = Date.now(), connectedDevices = new Set<string>(selfDeviceKey ? [selfDeviceKey] : []);
  const byPc = new Map<string, ReturnType<typeof display>>();
  for (const { server_id: id, machineId, word } of targets) {
    if (!visible || word === "removed" || !SERVER_ID_PATTERN.test(id)) continue;
    const job = work.current.get(id);
    const live = word === "on" && job?.machineId === machineId ? job?.answer : null;
    const answer = live ?? keptPcLinks(id, now);
    if (!answer) continue;
    byPc.set(id, display(answer, !!live, now));
    if (live) for (const d of live.devices) if (d.connected) connectedDevices.add(d.account_device_key);
  }
  return { byPc, connectedDevices };
}

/** The map supplies its roster and this device's pcLinksDeviceKey. Only the viewing device's own sessions are read. */
export function useMapPcLinks(shown: boolean, machines: readonly Machine[], selfDeviceKey: string | null) {
  const page = usePagePcs(), rowOf = useMachineRow(), links = useLinkPcs(machines);
  const ids = new Set([...page.account, ...(page.desktop?.pcs ?? []), ...(page.accountCheck?.pcs.directory ?? [])].map(pc => pc.server_id));
  const targets: Target[] = [];
  for (const id of ids) {
    const own = id === (page.ownPc ?? page.ownId);
    const machineId = own ? "local" : page.relayPage ? otherPcId(id) : windowPcId(id);
    const machine = machines.find(m => m.id === machineId);
    const listed = machine ?? machines.find(m => pcServerId(m) === id);
    const row = listed ? rowOf(listed) : page.accountPcs.find(item => item.pc.server_id === id)?.row ?? links.rowOf(id);
    targets.push({ server_id: id, word: row.word, machineId: machine ? machineId : null });
  }
  return usePcLinks(shown, targets, selfDeviceKey);
}
