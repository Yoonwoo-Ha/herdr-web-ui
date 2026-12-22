import { darwinParent } from "./darwin-process.ts";
import { statOf } from "./linux-process.ts";

/** The process that started `pid`, read now; null where the system does not say (Windows, a process gone). */
export function processParent(pid: number): number | null {
  if (process.platform === "darwin") return darwinParent(pid);
  return process.platform === "linux" ? Number(statOf(pid)?.[1]) || null : null;
}
