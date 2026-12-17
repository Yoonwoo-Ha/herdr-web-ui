import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ResumeWord } from "../herdr-core/resume-words.ts";

/** local patch 15: a report Ovis wrote into a terminal for the process in front (resume-report.ts), as hc keeps it by pid and time */
export interface LedgerEntry {
  address: string;
  pid: number;
  /** the process's start in ticks after boot (processStartIdentity), null where none was read */
  start: number | null;
  time: number;
  clear: boolean;
  /** what was reported (reportDigest): two reports of one process made in the same second are told apart by it */
  digest: string;
}

/** local patch 15: what a report says, normalized: its command and folder, or that it is a clear */
export function reportDigest(report: { argv: readonly string[]; cwd: string | null } | null): string {
  return report === null ? "clear" : createHash("sha256").update(JSON.stringify([report.argv, report.cwd])).digest("hex");
}

/** how many reports are kept: far more than the kept terminals of one PC */
const LEDGER_LIMIT = 200;

/**
 * local patch 15: the reports Ovis wrote, kept in its state folder so that a restarted server still tells its own words
 * from a program's (Codex reports its own from 0.177): hc keeps one word per process, by pid, and both write the same
 * shape. \`wrote\` is null, unknown, where the file could not be read: then whose a word is cannot be told.
 */
export class ResumeLedger {
  private entries: LedgerEntry[] | null;

  constructor(private readonly file: string | null) {
    this.entries = file === null ? [] : ResumeLedger.load(file);
  }

  private static load(file: string): LedgerEntry[] | null {
    let text: string;
    try { text = readFileSync(file, "utf8"); } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null; }
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!Array.isArray(parsed) || !parsed.every((entry) => entry !== null && typeof entry === "object"
        && typeof entry.address === "string" && Number.isSafeInteger(entry.pid) && Number.isSafeInteger(entry.time)
        && typeof entry.clear === "boolean" && typeof entry.digest === "string" && (entry.start === null || Number.isSafeInteger(entry.start)))) return null;
      return parsed as LedgerEntry[];
    } catch { return null; }
  }

  /** whether Ovis wrote the word \`word\` hc keeps in \`address\` for a process that started at \`start\`; null: cannot be told */
  wrote(address: string, word: ResumeWord, start: number | null): boolean | null {
    if (this.entries === null) return null;
    return this.entries.some((entry) => entry.address === address && entry.pid === word.pid && entry.time === word.time
      && entry.clear === (word.record === null) && entry.digest === reportDigest(word.record) && (entry.start === null || start === null || entry.start === start));
  }

  /**
   * local patch 26: whether the last report Ovis wrote into `address` for this process (`start`: its start in ticks) armed a
   * command, one it has not taken back since; null where the ledger could not be read
   */
  armed(address: string, pid: number, start: number | null): boolean | null {
    if (this.entries === null) return null;
    const last = this.entries.filter((entry) => entry.address === address && entry.pid === pid).at(-1);
    return last !== undefined && !last.clear && (last.start === null || start === null || last.start === start);
  }

  /** a report written: the one before it for that terminal and process is replaced, as hc replaces it */
  record(entry: LedgerEntry): void {
    // a ledger not read stays unknown: what it held is not known to be gone
    if (this.entries === null) return;
    this.entries = [...this.entries.filter((other) => !(other.address === entry.address && other.pid === entry.pid)), entry].slice(-LEDGER_LIMIT);
    if (this.file === null) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const temp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(this.entries), { mode: 0o600 });
      renameSync(temp, this.file);
    } catch (error) {
      console.warn(`[herdr-core] resume reports: the ledger was not saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
