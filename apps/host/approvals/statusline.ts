import { captureStatusline, MAX_PAYLOAD_BYTES } from "../agents/claude/statusline-capture.ts";

/** Set for the line it draws: were that this program again, each would start the next. */
const DRAWS = "OVIS_DRAWS_STATUSLINE";

/** The command of the line Claude would draw by itself now, in the project its payload names and with the config directory it runs with. */
async function configuredNow(payload: string): Promise<string | null> {
  if (process.env[DRAWS]) return null;
  let project: unknown;
  try { project = (JSON.parse(payload) as { workspace?: { project_dir?: unknown } | null } | null)?.workspace?.project_dir; } catch { return null; }
  if (typeof project !== "string") return null;
  // loaded only for it: a line whose command is given needs none of it
  const command = (await import("../agents/claude/statusline-install.ts")).ownStatusLine(project)?.["command"];
  return typeof command === "string" ? command : null;
}

/**
 * `approval-hook ... --statusline --statusline-command <base64>`: the status line of a Claude Ovis started
 * (server/approvals/claude.ts). It draws the line the user set, the command the launch found (base64), run as Claude
 * runs it (`/bin/sh -c`, the whole payload on its stdin, its output and exit Claude's line); then it keeps what the
 * payload says of the session's context window and of the account's limits, as the installed capture does
 * (server/statusline-capture.ts), where the context ring and Subscription usage read them: Claude hands this line the
 * limits whether or not the Settings switch wraps the user's own line, so they are kept either way, and usage reads
 * them before asking Claude's endpoint. It talks to no hub.
 * Without `--statusline-command`, as in a Claude the new screens started, it draws the line the settings have now.
 */
export async function runStatusline(argv: readonly string[]): Promise<void> {
  const at = argv.indexOf("--statusline-command");
  const payload = await Bun.stdin.bytes(), text = new TextDecoder().decode(payload);
  const command = at >= 0 && argv[at + 1] ? Buffer.from(argv[at + 1]!, "base64").toString("utf8") : await configuredNow(text);
  const drawn = command === null ? null : Bun.spawn(["/bin/sh", "-c", command], { stdin: payload, stdout: "inherit", stderr: "inherit", env: { ...process.env, [DRAWS]: "1" } });
  // a payload past the capture's bound is still the line's: only the capture skips it
  if (payload.byteLength <= MAX_PAYLOAD_BYTES) {
    captureStatusline(text, () => true);
  }
  if (drawn !== null) process.exitCode = await drawn.exited;
}
