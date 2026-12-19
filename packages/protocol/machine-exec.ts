/** A bounded foreground job. Route it to one PC, with no implicit shell or caller environment. */
export interface MachineExecRequest {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly timeoutSeconds?: number | undefined;
}

export interface MachineExecResult {
  readonly code: number | null;
  readonly signal: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly truncated: boolean;
  readonly durationMs: number;
}

export const EXEC_PATH = "/api/commands/exec";
export const EXEC_MAX_SECONDS = 60;
export function validMachineExec(input: unknown): input is MachineExecRequest {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const row = input as Record<string, unknown>;
  const { argv, cwd, timeoutSeconds } = row;
  return Object.keys(row).every(key => ["argv", "cwd", "timeoutSeconds"].includes(key))
    && typeof cwd === "string" && !!cwd.trim() && !cwd.includes("\0") && cwd.length <= 4096
    && Array.isArray(argv) && argv.length > 0 && argv.length <= 256
    && argv.every(value => typeof value === "string" && !value.includes("\0"))
    && !!argv[0].trim() && argv.join("\0").length <= 32_768
    && (timeoutSeconds === undefined || (typeof timeoutSeconds === "number" && Number.isSafeInteger(timeoutSeconds)
      && timeoutSeconds >= 1 && timeoutSeconds <= EXEC_MAX_SECONDS));
}
