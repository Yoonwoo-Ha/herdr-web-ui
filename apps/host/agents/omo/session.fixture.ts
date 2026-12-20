import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { processStartedAt } from "../../platform/process-start.ts";

export const holdRecord = (dir: string, id: string, pid: number, record: object): void => {
  const holders = join(dir, "session-holders", encodeURIComponent(id));
  mkdirSync(holders, { recursive: true });
  writeFileSync(join(holders, `${pid}.json`), JSON.stringify(record));
};
export const writeSession = (dir: string, id: string, cwd: string): string => {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `2026-10-02T16-47-10-905Z_${id}.jsonl`);
  writeFileSync(path, JSON.stringify({ type: "session", id, cwd, timestamp: "2026-10-02T16:47:10.905Z" }) + "\n");
  return path;
};

export function holdSession(dir: string, id: string, pid: number, cwd: string): void {
  holdRecord(dir, id, pid, { pid, processStartedAtMs: processStartedAt(pid), cwd });
}
