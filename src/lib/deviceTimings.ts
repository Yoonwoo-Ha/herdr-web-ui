declare const __APP_REVISION__: string | null;
declare const __APP_VERSION__: string;

const KEY = "ovis:device-timings";
const BUILDS = 2;
const SAMPLES = 40;
const KINDS = ["first screen", "pane open", "send"] as const;
/** Longer than this, a pane open or a send waited on the person (another pane, a locked phone, a dialog), not on the app */
const WAITED_MS = 30_000;

type Kind = typeof KINDS[number];
type StorageAccess = Pick<Storage, "getItem" | "setItem">;
type Build = { readonly id: string; readonly samples: Readonly<Partial<Record<Kind, readonly number[]>>> };
type Sample = { readonly build: string; readonly kind: Kind; readonly ms: number };

const validBuild = (id: unknown): id is string => typeof id === "string" && /^[\w.+-]{1,80}$/.test(id);
const validMs = (ms: unknown): ms is number => typeof ms === "number" && Number.isFinite(ms) && ms >= 0;

function readBuilds(storage: StorageAccess): Build[] {
  try {
    const raw: unknown = JSON.parse(storage.getItem(KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const builds: Build[] = [];
    const entries: readonly unknown[] = raw;
    for (const entry of entries) {
      if (typeof entry !== "object" || entry === null || !("id" in entry) || !validBuild(entry.id)
        || !("samples" in entry) || typeof entry.samples !== "object" || entry.samples === null
        || builds.some((build) => build.id === entry.id)) continue;
      const source: Partial<Record<Kind, unknown>> = entry.samples;
      const samples: Partial<Record<Kind, readonly number[]>> = {};
      for (const kind of KINDS) {
        const values = source[kind];
        if (Array.isArray(values)) {
          const kept = values.filter(validMs).slice(-SAMPLES);
          if (kept.length > 0) samples[kind] = kept;
        }
      }
      if (Object.keys(samples).length > 0) builds.push({ id: entry.id, samples });
      if (builds.length === BUILDS) break;
    }
    return builds;
  } catch {
    // A blocked store or broken record must not stop the app, including its crash screen.
    return [];
  }
}

export function recordDeviceTiming(storage: StorageAccess, sample: Sample): boolean {
  if (!validBuild(sample.build) || !validMs(sample.ms)) return false;
  const builds = readBuilds(storage);
  const previous = builds.find(({ id }) => id === sample.build)?.samples ?? {};
  const samples = { ...previous, [sample.kind]: [...previous[sample.kind] ?? [], Math.round(sample.ms)].slice(-SAMPLES) };
  try {
    storage.setItem(KEY, JSON.stringify([{ id: sample.build, samples }, ...builds.filter(({ id }) => id !== sample.build)].slice(0, BUILDS)));
    return true;
  } catch {
    return false;
  }
}

export function deviceTimingReport(storage: StorageAccess): { readonly count: number; readonly firstScreenMedian: number | null; readonly text: string } {
  let count = 0;
  let firstScreenMedian: number | null = null;
  const lines = readBuilds(storage).flatMap(({ id, samples }, index) => KINDS.flatMap((kind) => {
    const values = samples[kind];
    if (!values?.length) return [];
    const sorted = [...values].sort((a, b) => a - b);
    const n = sorted.length;
    const low = sorted[Math.floor((n - 1) / 2)] ?? 0;
    const high = sorted[Math.floor(n / 2)] ?? low;
    const median = Math.round(low / 2 + high / 2);
    if (index === 0 && kind === "first screen") firstScreenMedian = median;
    const p90 = Math.round(sorted[Math.ceil(n * 0.9) - 1] ?? high);
    count += n;
    return `Build ${id}: ${kind} median ${median} ms (p90 ${p90}, n=${n})`;
  }));
  // The callbacks above are synchronous; the median is set only for the newest build.
  return { count, firstScreenMedian, text: lines.join("\n") };
}

// Resolve localStorage only on demand: obtaining it can throw even before getItem does.
const browserStorage: StorageAccess = {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
};
const currentBuild = typeof __APP_REVISION__ === "string" ? __APP_REVISION__
  : typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
const listeners = new Set<() => void>();

export function readDeviceTimingReport() {
  return deviceTimingReport(browserStorage);
}

export function subscribeDeviceTimings(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function afterTimingPaint(run: () => void): void {
  // A frame callback alone runs before paint. The following task leaves the frame to render first.
  requestAnimationFrame(() => setTimeout(run, 0));
}

export function timingPaint(kind: Kind, start = performance.now()) {
  let recorded = false;
  return (presented: () => boolean): void => {
    if (recorded || typeof requestAnimationFrame !== "function") return;
    afterTimingPaint(() => {
      if (recorded || document.visibilityState !== "visible") return;
      const ms = performance.now() - start;
      if (kind !== "first screen" && ms > WAITED_MS) { recorded = true; return; }
      if (!presented()) return;
      recorded = true;
      if (recordDeviceTiming(browserStorage, { build: currentBuild, kind, ms })) {
        for (const listener of listeners) listener();
      }
    });
  };
}

export const firstScreenPaint = timingPaint("first screen", 0);

let paneOpening: { readonly target: string; readonly paint: ReturnType<typeof timingPaint> } | null = null;

export function startPaneTiming(target: string | null): void {
  paneOpening = target === null ? null : { target, paint: timingPaint("pane open") };
}

export function finishPaneTiming(target: string, presented: () => boolean): void {
  const opening = paneOpening;
  if (opening?.target !== target) return;
  opening.paint(() => {
    if (paneOpening !== opening || !presented()) return false;
    paneOpening = null;
    return true;
  });
}
