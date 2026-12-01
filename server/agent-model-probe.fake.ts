import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const log = process.env["OVIS_MODEL_PROBE_FAKE_LOG"];
const fixture = process.env["OVIS_MODEL_PROBE_FAKE_RESULT"];
if (log === undefined || fixture === undefined) process.exit(1);

const args = process.argv.slice(2).join(" ");
const codex = args === "app-server";
appendFileSync(log, `${JSON.stringify({ pid: process.pid, cwd: process.cwd() })}\n`);

const configured: {
  readonly pages?: readonly object[];
  readonly stall?: boolean;
  /** a CLI's own list: `args` (default `models`) and `input` are what it must be given */
  readonly cli?: { readonly output: string; readonly status?: number; readonly stderr?: string; readonly args?: string; readonly input?: string };
} = JSON.parse(readFileSync(fixture, "utf8"));
if (!codex) {
  const cli = configured.cli;
  if (cli === undefined || args !== (cli.args ?? "models")) process.exit(1);
  if (cli.input !== undefined && await Bun.stdin.text() !== cli.input) process.exit(1);
  if (cli.stderr !== undefined) await Bun.write(Bun.stderr, cli.stderr);
  await Bun.write(Bun.stdout, cli.output);
  process.exit(cli.status ?? 0);
}
if (configured.stall) process.on("SIGTERM", () => { /* an agent that does not stop while waiting on its provider */ });

let initialized = false, notified = false, page = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const request: { readonly id?: number; readonly method: string; readonly params?: Record<string, unknown> } = JSON.parse(line);
  const reply = (result: object) => console.log(JSON.stringify({ id: request.id, result }));
  switch (request.method) {
    case "initialize":
      if (JSON.stringify(request.params?.capabilities) !== '{"experimentalApi":true}') process.exit(1);
      initialized = true;
      reply({ userAgent: "ovis/0.171.0 (test)" });
      break;
    case "initialized":
      if (!initialized || request.id !== undefined) process.exit(1);
      notified = true;
      break;
    case "model/list": {
      if (!notified || request.params?.cursor !== (page === 0 ? undefined : `page-${page}`)) process.exit(1);
      if (configured.stall) {
        appendFileSync(log, "waiting\n");
        break;
      }
      const result = configured.pages?.[page++];
      if (result === undefined) process.exit(1);
      reply(result);
      break;
    }
    default:
      process.exit(1);
  }
}
