import type { RuntimeFallback } from "../../../packages/protocol/machines.ts";
import { CoreStartFailed, NoHerdrCoreError, type ServedRuntime, setRuntime } from "./runtime.ts";
import type { RuntimeChoice } from "./runtime-choice.ts";

export interface StartedRuntime {
  /** the runtime this server serves: herdr after a fallback */
  choice: RuntimeChoice;
  served: ServedRuntime | null;
  fallback?: RuntimeFallback;
}

/**
 * Starts the runtime chooseRuntime picked. Only a herdr-core that could not be found, started or reached
 * (CoreStartFailed) falls back to herdr, so the server stays up and Settings can say why; any other error stops
 * the server, as does every error when OVIS_RUNTIME named herdr-core.
 */
export async function startChosenRuntime(choice: RuntimeChoice, start: () => Promise<ServedRuntime | null>): Promise<StartedRuntime> {
  setRuntime(choice.runtime);
  try {
    return { choice, served: await start() };
  } catch (err) {
    if (choice.runtime !== "herdr-core" || choice.source === "env" || !(err instanceof CoreStartFailed)) throw err;
    const saved = choice.source === "saved";
    console.error(`The herdr-core ${saved ? "chosen in Settings" : `found on this PC (${choice.reason})`} cannot start (${err.message}); serving herdr.`);
    setRuntime("herdr");
    return { choice: { ...choice, runtime: "herdr" }, served: null, fallback: saved && err instanceof NoHerdrCoreError ? "no_herdr_core" : "herdr_core_failed" };
  }
}

/** how long after a failed start herdr-core is asked again, and after each time it still does not answer; the last goes on */
const RETRY_MS = [10_000, 20_000, 40_000, 60_000] as const;

/**
 * On a PC with no herdr, a server that fell back to it has no runtime at all: herdr-core is asked again until it answers
 * (a PC still busy starting up answers late), and `restart` then starts the server on the same choice. Returns its stop.
 */
export function retryCore(comesUp: () => Promise<boolean>, restart: () => void, delays: readonly number[] = RETRY_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const next = (turn: number) => {
    timer = setTimeout(() => {
      void comesUp().catch(() => false).then((up) => {
        if (stopped) return;
        if (up) restart();
        else next(turn + 1);
      });
    }, delays[Math.min(turn, delays.length - 1)]);
    timer.unref?.();
  };
  next(0);
  return () => { stopped = true; clearTimeout(timer); };
}
