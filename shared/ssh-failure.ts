import type { Machine } from "./machines.ts";

export interface SshFailure {
  reason: "refused" | "unreachable" | "timeout" | "unknown-host" | "auth";
  host: string | null;
  port: string | null;
}

export const LINE_BREAK_RE = /\r\n|[\r\n\u0085\u2028\u2029]/;

const SSH_CONNECT_LINE = /^ssh(?:\.exe)?:\s*connect to host (\S+) port (\d+):\s*(.+)$/i;
const SSH_CONNECT_REASONS: ReadonlyArray<[RegExp, Extract<SshFailure["reason"], "refused" | "timeout" | "unreachable">]> = [
  [/connection refused/i, "refused"],
  [/\btimed out\b/i, "timeout"],
  [/no route to host|network is unreachable|host is down/i, "unreachable"],
];
const SSH_UNKNOWN_HOST = /^ssh(?:\.exe)?:\s*Could not resolve hostname (\S+?):(?:\s|$)/i;
const SSH_CONNECTION_TIMED_OUT = /^Connection to (\S+) port (\d+) timed out\b/i;
const SSH_SERVER_TIMEOUT = /^Timeout,\s*server (\S+) not responding\.?$/i;
const SSH_TIMEOUT = /^(?:Connection timed out during banner exchange|Timed out waiting for SSH identification string\.?|SSH (?:connection|port forward) timed out)$/i;
const SSH_AUTH = /^(?:(?:[^:@]+@\S+:\s*)?Permission denied \((?=[^)]*\b(?:publickey|password|keyboard-interactive|gssapi|hostbased)\b)[\w@.,-]+\)\.?|Permission denied, please try again\.?|Received disconnect from \S+ port \d+(?::\d+)?:\s*(?:Too many authentication failures\b.*|Authentication failed\.?)|Too many authentication failures\b.*|(?:[^:@]+@\S+:\s*)?No more authentication methods to try\.?|SSH authentication (?:required|failed)\b.*)$/i;

// ssh's own lines that it could not connect (its address, name or key did not get it in), never this app's words after it
const SSH_DID_NOT_CONNECT = /connect to host|Could not resolve hostname|Permission denied \(/i;

/**
 * How long an open PC has to bring a good roster (rosterUsable) before it has failed as `pc-unresponsive`, on either
 * adapter: the page waits one more of it on each of its tries (otherPcs), the window once, and only Check again opens
 * it anew. An SSH PC whose tries after ssh got in fail for as long has failed alike (sshAway). Here so a PC words its own
 * SSH PCs for other devices (shared/pc-links.ts) as its sidebar does; pcHub re-exports it.
 */
export const NO_ROSTER_MS = 10_000;

type RetryFacts = Pick<Machine, "state"> & Partial<Pick<Machine, "enabled" | "error" | "action_required" | "updating" | "herdr_profile_id" | "failing_ms">>;

/**
 * The server retries this PC on its own after a failure a later try may clear (`reconnecting` with the last failure),
 * not for what waits on a person (a sign-in, a setup, an update) or a PC herdr or herdr-core manages.
 */
export function retryingAfterFailure(machine: RetryFacts): machine is RetryFacts & { error: string } {
  return !!machine.enabled && machine.state === "reconnecting" && machine.error != null && !machine.action_required && !machine.updating && !machine.herdr_profile_id;
}

export type SshAway = "unreachable" | "unresponsive";

/**
 * Why an SSH PC the server keeps retrying fails, the one reading of it on every device (pcSession, and the PC's own
 * pc-links answer): ssh itself did not get in (`unreachable`: its refusal, silence, unknown name or refused key does not
 * prove it off), or it got in and what came after kept failing for as long as an open may take to bring its roster
 * (`unresponsive`, so a herdr restarting is waited out). Null while neither says which yet.
 */
export function sshAway(machine: RetryFacts): SshAway | null {
  if (!retryingAfterFailure(machine)) return null;
  if (SSH_DID_NOT_CONNECT.test(machine.error) && sshFailure(machine.error) !== null) return "unreachable";
  return (machine.failing_ms ?? 0) >= NO_ROSTER_MS ? "unresponsive" : null;
}

/**
 * The sidebar's one-line reading of an SSH failure (G-031): ssh's own words name the host and port it tried
 * (`ssh: connect to host old-desktop port 22: Connection refused`), and a few SSH transport and auth lines are
 * common enough to say in plain words. Null for any other failure (including generic timeout or permission
 * errors from the bridge or OS), which is shown as written.
 */
export function sshFailure(words: string): SshFailure | null {
  const lines = words.split(LINE_BREAK_RE).map((line) => line.trim()).filter((line) => line.length > 0);
  for (const line of lines) {
    const connect = SSH_CONNECT_LINE.exec(line);
    if (!connect) continue;
    const reason = SSH_CONNECT_REASONS.find(([pattern]) => pattern.test(connect[3]!))?.[1];
    if (reason !== undefined) return { reason, host: connect[1]!, port: connect[2]! };
  }
  for (const line of lines) {
    const unknown = SSH_UNKNOWN_HOST.exec(line);
    if (unknown) return { reason: "unknown-host", host: unknown[1]!, port: null };
  }
  for (const line of lines) {
    const timedOut = SSH_CONNECTION_TIMED_OUT.exec(line);
    if (timedOut) return { reason: "timeout", host: timedOut[1]!, port: timedOut[2]! };
  }
  for (const line of lines) {
    const server = SSH_SERVER_TIMEOUT.exec(line);
    if (server) return { reason: "timeout", host: server[1]!, port: null };
  }
  if (lines.some((line) => SSH_TIMEOUT.test(line))) return { reason: "timeout", host: null, port: null };
  if (lines.some((line) => SSH_AUTH.test(line))) return { reason: "auth", host: null, port: null };
  return null;
}
