import { isCodexExecutable } from "../../herdr-core/codex-executable.ts";
import { UUID } from "./codex-transcript-parser.ts";

/** Unverified OSC 7577 output. A side conversation can retain its parent's recovery command. */
export type CodexResumeHint = { readonly pid: number; readonly threadId: string; readonly time: number };
type CodexClear = { readonly pid: number; readonly threadId: null; readonly time: number };

type Observation = CodexResumeHint | CodexClear | null | undefined;
type Owner = { terminalId: string; report: string | Observation };
const active = new Map<string, Owner>();
const PREFIX = "7577;";
const MAX_BODY = 2048 - 4; // Codex's MAX_REPORT_BYTES minus ESC ] and ST.
const CONTROL = /\p{Cc}/u;
const NEXT_CONTROL = /\p{Cc}/gu;

function decode(value: string): string | null {
  const bytes = Buffer.from(value, "base64");
  return bytes.toString("base64") === value ? bytes.toString("utf8") : null;
}

function absolute(value: string | null | undefined): value is string {
  return !!value?.startsWith("/") && !CONTROL.test(value);
}

function parse(body: string): CodexResumeHint | CodexClear | null {
  const clear = /^7577;pid=([1-9]\d*):time=([1-9]\d*):clear=1:mac=[a-f0-9]{64}$/.exec(body);
  if (clear) {
    const pid = Number(clear[1]), time = Number(clear[2]);
    return Number.isSafeInteger(pid) && Number.isSafeInteger(time) && time <= Date.now() / 1000 ? { pid, time, threadId: null } : null;
  }
  const fields = /^7577;pid=([1-9]\d*):time=([1-9]\d*):argv=([^:]+)(?::cwd=([^:]+))?:mac=[a-f0-9]{64}$/.exec(body);
  if (!fields) return null;
  const pid = Number(fields[1]), time = Number(fields[2]);
  if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(time) || time > Date.now() / 1000) return null;
  const args = fields[3]!.split(",");
  if (args.length !== 3 && args.length !== 4) return null;
  const [exe, command, threadId, flag] = args.map(decode);
  if (!absolute(exe) || !isCodexExecutable([exe]) || exe.endsWith(".js")) return null;
  if (command !== "resume" || !threadId || !UUID.test(threadId) || (flag !== undefined && flag !== "--no-daemon")) return null;
  if (fields[4] !== undefined && !absolute(decode(fields[4]))) return null;
  return Object.freeze({ pid, time, threadId: threadId.toLowerCase() });
}

export function codexResumeHint(paneId: string, terminalId = active.get(paneId)?.terminalId): CodexResumeHint | null {
  if (!terminalId) return null;
  const report = codexResumeObservation(paneId, terminalId);
  return report?.threadId ? report : null;
}

/** No observation on a new stream, null during an incomplete or malformed report. A clear belongs to its process. */
export function codexResumeObservation(paneId: string, terminalId: string): Observation {
  const owner = active.get(paneId);
  if (!owner || owner.terminalId !== terminalId) return undefined;
  if (typeof owner.report === "string") owner.report = parse(owner.report);
  return owner.report;
}

export function watchCodexResume(paneId: string, terminalId: string) {
  const owner: Owner = { terminalId, report: undefined };
  active.set(paneId, owner);

  // undefined between control strings, null skips an unrelated or rejected string through its terminator.
  let body: string | null | undefined;
  let escape = false;
  function feed(data: string, atGround = false): void {
    if (active.get(paneId) !== owner || !data) return;
    if (atGround && body === undefined && !escape && !data.includes(PREFIX)) return;
    if (escape) { data = "\x1b" + data; escape = false; }
    for (let at = 0; at < data.length;) {
      if (body === undefined) {
        const start = data.indexOf("\x1b", at);
        if (start === -1) return;
        if (start + 1 === data.length) { escape = true; return; }
        at = start + 1;
        if (!"]P_X^".includes(data[at]!)) continue;
        body = data[at++] === "]" ? "" : null;
      }
      NEXT_CONTROL.lastIndex = at;
      const delimiter = NEXT_CONTROL.exec(data);
      const end = delimiter?.index ?? data.length;
      if (body !== null) {
        const head = body.length >= PREFIX.length ? PREFIX : body + data.slice(at, Math.min(end, at + PREFIX.length - body.length));
        if (head === PREFIX) owner.report = null;
        if (!PREFIX.startsWith(head) || body.length + end - at > MAX_BODY) body = null;
        else body += data.slice(at, end);
      }
      if (!delimiter) return;
      at = end + 1;
      if (delimiter[0] === "\x1b") {
        if (at === data.length) { escape = true; return; }
        if (data[at] !== "\\") {
          owner.report = null;
          body = null;
          continue;
        }
        at++;
      } else if (delimiter[0] === "\x18" || delimiter[0] === "\x1a") {
        body = undefined;
        continue;
      } else if (delimiter[0] !== "\x07") {
        body = null;
        continue;
      }
      if (body?.startsWith(PREFIX)) owner.report = body;
      body = undefined;
    }
  }
  function reset(): void {
    // Backpressure can discard an older positive hint, but cannot undo this process's explicit clear.
    const report = typeof owner.report === "string" ? parse(owner.report) : owner.report;
    owner.report = report?.threadId === null ? report : undefined;
    body = undefined;
    escape = false;
  }
  return {
    feed,
    reset,
    close() {
      if (active.get(paneId) === owner) active.delete(paneId);
      owner.report = undefined;
      body = undefined;
      escape = false;
    },
  };
}
