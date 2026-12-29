import { useSyncExternalStore } from "react";
import type { Step, Task } from "../../../../packages/wire/v1.ts";
import { useNow } from "../parts.tsx";
import { more } from "./more-words.ts";
import { spent } from "./words.ts";

const onTurn = (turned: () => void): (() => void) => { document.addEventListener("visibilitychange", turned); return () => document.removeEventListener("visibilitychange", turned); };
/** Whether this page is one that can be seen, and in no tab behind another. */
export const useShown = (): boolean => useSyncExternalStore(onTurn, () => !document.hidden);

/** Whether it goes on by now. One of which a newer PC says something else may, as long as it has not ended. */
export const goesOn = ({ state, ended }: Pick<Task, "ended"> & { state: Task["state"] | Step["state"] }): boolean => state === "runs" || state === "now" || (state === "unknown" && ended === null);

/** How it stands with a task or a step of a plan, and how long it took, or goes on by now. */
export function Stands({ of }: { of: Pick<Task, "began" | "ended"> & { state: Task["state"] | Step["state"] } }) {
  const { state, began, ended } = of;
  return <>{more.states[state]}{began !== null && state !== "lost" && (goesOn(of) ? <Since at={began} /> : ended !== null && <> · {spent(ended - began)}</>)}</>;
}
const Since = ({ at }: { at: number }) => { const now = useNow(1_000); return <> · {spent(now - at)}</>; };
