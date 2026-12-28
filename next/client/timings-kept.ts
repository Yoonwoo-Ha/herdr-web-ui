import { recall, remember } from "./remember.ts";

/** How long this device took, for who copies it out of the settings into a report. The earlier client keeps its own under the same name and in the same form. */
const KEY = "ovis:device-timings", BUILDS = 2, MOST = 40, KINDS = ["first screen", "pane open", "send"] as const;
export type Kind = (typeof KINDS)[number];
interface Build { id: string; samples: Partial<Record<Kind, number[]>> }

const isMs = (ms: unknown): ms is number => typeof ms === "number" && Number.isFinite(ms) && ms >= 0;
function read(): Build[] {
  try {
    const all: unknown = JSON.parse(recall(KEY) ?? "[]");
    if (!Array.isArray(all)) return [];
    return all.flatMap((one: { id?: unknown; samples?: Record<string, unknown> } | null): Build[] => {
      const samples = Object.fromEntries(KINDS.flatMap((kind) => { const had = one?.samples?.[kind], ms = Array.isArray(had) ? had.filter(isMs).slice(-MOST) : []; return ms.length > 0 ? [[kind, ms]] : []; }));
      return typeof one?.id === "string" && Object.keys(samples).length > 0 ? [{ id: one.id, samples }] : [];
    }).slice(0, BUILDS);
  } catch { return []; }
}
/** The page that runs: the name of its first script is another one in each build. */
const buildNow = (): string => /([\w-]+)\.m?js/.exec(document.querySelector<HTMLScriptElement>("script[type=module][src]")?.src ?? "")?.[1] ?? "dev";

export function record(kind: Kind, ms: number, build = buildNow()): void {
  if (!isMs(ms)) return;
  const all = read(), samples = all.find(({ id }) => id === build)?.samples ?? {};
  remember(KEY, JSON.stringify([{ id: build, samples: { ...samples, [kind]: [...samples[kind] ?? [], Math.round(ms)].slice(-MOST) } }, ...all.filter(({ id }) => id !== build)].slice(0, BUILDS)));
}

/** As the earlier client writes it. `first`: the usual time of the first screen with this build. */
export function report(): { count: number; first: number | null; text: string } {
  let count = 0, first: number | null = null;
  const lines = read().flatMap(({ id, samples }, at) => KINDS.flatMap((kind) => {
    const all = samples[kind]?.slice().sort((a, b) => a - b);
    if (!all) return [];
    const n = all.length, median = Math.round((all[Math.floor((n - 1) / 2)]! + all[Math.floor(n / 2)]!) / 2);
    count += n;
    if (at === 0 && kind === "first screen") first = median;
    return `Build ${id}: ${kind} median ${median} ms (p90 ${all[Math.ceil(n * 0.9) - 1]!}, n=${n})`;
  }));
  return { count, first, text: lines.join("\n") };
}
