import { Popover } from "@base-ui/react/popover";
import { useEffect, useState } from "react";
import type { Load } from "../../../packages/wire/v1.ts";
import { handy, useBack } from "./back.ts";
import type { PcView } from "./pc.ts";
import { isOn } from "./pcs.ts";
import { fetch } from "./way.ts";
import { until } from "./times.ts";
import { language } from "./words.ts";

const WORDS = {
  en: { memory: "Memory", disk: "Disk", load: "Load", loadOf: (name: string) => `What ${name} has to do`, loadAverage: "On average over 1, 5 and 15 minutes", cores: (n: number) => n === 1 ? "1 core" : `${n} cores`, upFor: (time: string) => `up for ${time}` },
  ja: { memory: "メモリ", disk: "ディスク", load: "負荷", loadOf: (name: string) => `${name} の負荷`, loadAverage: "1 分、5 分、15 分の平均", cores: (n: number) => `${n} コア`, upFor: (time: string) => `稼働時間 ${time}` },
  zh: { memory: "内存", disk: "磁盘", load: "负载", loadOf: (name: string) => `${name} 的负载`, loadAverage: "1、5、15 分钟平均值", cores: (n: number) => `${n} 核`, upFor: (time: string) => `已运行 ${time}` },
  ko: { memory: "메모리", disk: "디스크", load: "부하", loadOf: (name: string) => `${name}의 상태`, loadAverage: "1분, 5분, 15분 평균", cores: (n: number) => `코어 ${n}개`, upFor: (time: string) => `켜진 지 ${time}` },
}[language];

const EVERY_MS = 5_000;
const UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];
export function bytes(size: number): string {
  let unit = 0;
  for (; size >= 1024 && unit < UNITS.length - 1; unit++) size /= 1024;
  return `${unit === 0 || size >= 10 ? Math.round(size) : size.toFixed(1)} ${UNITS[unit]}`;
}
const percent = (part: number): string => `${Math.round(part * 100)}%`;
const isHigh = (part: number): boolean => part >= .845;

/** What a PC has to do, asked only while it is connected and somebody looks. */
function useLoad(pc: PcView): Load | null {
  const [known, setKnown] = useState<{ address: string; load: Load } | null>(null), live = pc.connection === "live";
  useEffect(() => {
    if (!live) return;
    let stop = new AbortController(), missed = false;
    const ask = (): void => {
      if (document.hidden) return;
      stop.abort();
      stop = new AbortController();
      const { signal } = stop;
      // numbers that are not true any more are worse than none, but one question may be lost with a short cut
      fetch(`${pc.address}/v1/load`, { signal }).then(async (answer) => { setKnown(answer.ok ? { address: pc.address, load: await answer.json() as Load } : null); missed = false; })
        .catch(() => { if (signal.aborted) return; if (missed) setKnown(null); missed = true; });
    };
    ask();
    const timer = setInterval(ask, EVERY_MS);
    document.addEventListener("visibilitychange", ask);
    return () => { clearInterval(timer); stop.abort(); document.removeEventListener("visibilitychange", ask); };
  }, [pc.address, live]);
  return isOn(pc) && known?.address === pc.address ? known.load : null;
}

/** The load of the PC in the status line, and all there is to say of it at a press. */
export function PcLoad({ pc }: { pc: PcView }) {
  const load = useLoad(pc), [open, setOpen] = useState(false);
  // they do not come back by themselves with a PC that was away
  if (open && !load) setOpen(false);
  useBack(() => setOpen(false), open && handy());
  if (!load) return null;
  const disks = load.disks.map(({ path, used, size }) => ({ path, part: used / size, note: `${bytes(used)} / ${bytes(size)}` })), fullest = [...disks].sort((a, b) => b.part - a.part)[0];
  const memory = load.memory && load.memory.used / load.memory.size;
  const parts = [...load.cpu === null ? [] : [{ name: "CPU", part: load.cpu }], ...memory === null ? [] : [{ name: WORDS.memory, part: memory }], ...fullest ? [{ name: WORDS.disk, part: fullest.part }] : []];
  // it has all presses beside it, also those in a web page there, of which nobody here is told
  return <Popover.Root modal open={open} onOpenChange={setOpen}>
    <Popover.Trigger className="flex h-6 min-w-0 items-center gap-2 truncate rounded-sm px-1 text-dim tabular-nums hover:bg-hover" title={WORDS.loadOf(pc.name)}>
      {parts.map(({ name, part }) => <span key={name} className={isHigh(part) ? "text-blocked" : ""}>{name} {percent(part)}</span>)}
    </Popover.Trigger>
    <Popover.Portal><Popover.Positioner side="top" align="start" sideOffset={6}>
      <Popover.Popup className="flex w-80 max-w-[calc(100vw-1rem)] flex-col gap-3 rounded-lg border border-hair-strong bg-pop p-3 text-xs shadow-menu outline-none">
        <Popover.Title className="truncate text-sm font-semibold text-strong">{pc.name}</Popover.Title>
        {load.cpu !== null && <Bar name="CPU" part={load.cpu} note={WORDS.cores(load.cores)} />}
        {load.memory && memory !== null && <Bar name={WORDS.memory} part={memory} note={`${bytes(load.memory.used)} / ${bytes(load.memory.size)}`} />}
        {disks.map(({ path, part, note }) => <Bar key={path} name={disks.length > 1 ? `${WORDS.disk} ${path}` : WORDS.disk} part={part} note={note} />)}
        <p className="flex flex-wrap gap-x-3 border-t border-hair pt-2 text-dim tabular-nums">{load.waiting && <span title={WORDS.loadAverage}>{WORDS.load} {load.waiting.map((one) => one.toFixed(2)).join(" · ")}</span>}<span>{WORDS.upFor(until(Date.now() - load.since, 0))}</span></p>
      </Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}

const Bar = ({ name, part, note }: { name: string; part: number; note: string }) => (
  <div>
    <p className="flex items-baseline gap-2"><span className="min-w-0 flex-1 truncate font-medium text-text">{name}</span><span className="flex-none text-dim tabular-nums">{note}</span><b className={`w-9 flex-none text-right font-semibold tabular-nums ${isHigh(part) ? "text-blocked" : "text-strong"}`}>{percent(part)}</b></p>
    <div className="mt-1 h-1 overflow-hidden rounded-full bg-key"><i className={`block h-full rounded-full ${isHigh(part) ? "bg-blocked" : "bg-accent"}`} style={{ width: percent(Math.min(1, part)) }} /></div>
  </div>
);
