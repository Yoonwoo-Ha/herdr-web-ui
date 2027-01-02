import { guides } from "./sdk-guides.ts";
import { DEFAULT_PORT } from "../../packages/protocol/protocol.ts";

export const DEFAULT_OVIS_URL = `http://127.0.0.1:${DEFAULT_PORT}`;

export function sdkHelp(subcommand?: string): string {
  switch (subcommand ?? "") {
    case "list":
      return [
        "Usage: ovis sdk list [--read-only] [--json] [--url <url>]",
        "",
        "List all tools registered in OVIS_SDK_SURFACE.",
        "",
        "Flags:",
        "  --read-only         Show only read-only tools",
        "  --json              Output tool definitions as JSON",
        "  --url <url>         Accepted as in ovis sdk call. The list is this command's own: no host is asked",
        "  -h, --help          Show this help",
        "",
      ].join("\n");
    case "guide":
      return `Usage: ovis sdk guide <topic>\n\nTopics: ${[...guides.keys()].join(", ")}\n`;
    case "describe":
      return [
        "Usage: ovis sdk describe <toolName> [--json] [--url <url>]",
        "",
        "Show a tool's description, read-only flag, and JSON Schema.",
        "",
        "Flags:",
        "  --json         Output the raw surface entry as JSON",
        "  --url <url>    Accepted as in ovis sdk call. The schema is this command's own: no host is asked",
        "  -h, --help     Show this help",
        "",
      ].join("\n");
    case "call":
      return [
        "Usage: ovis sdk call <toolName> [flags] [--key value ...]",
        "",
        "Invoke an Ovis SDK tool against a running Ovis host and print JSON output.",
        "",
        "Flags:",
        "  --input <json>           JSON object of tool arguments",
        `  --url <url>              Ovis host URL (default: $OVIS_URL, else the Ovis the ovis command belongs to, else ${DEFAULT_OVIS_URL})`,
        "  --token <tok>            Bearer token (default: $OVIS_TOKEN)",
        "  --token-env <ENV>        Read bearer token from environment variable ENV",
        "  --device-token <tok>     Device token (default: $OVIS_DEVICE_TOKEN)",
        "  --device-token-env <ENV> Read device token from environment variable ENV",
        "  --restart-wait <seconds> How long a call waits for an Ovis that restarts (default: 30). 0 tells the error at once.",
        "                           Reads wait, and writes whose key Ovis takes once: tasks.start, tasks.assign,",
        "                           tasks.report, jobs.start. No other write is ever sent twice",
        "  --read-only              Allow only passive reads",
        "  --                       Treat all following --key flags as tool arguments",
        "  -h, --help               Show this help",
        "",
      ].join("\n");
    case "follow":
      return [
        "Usage: ovis sdk follow <taskId|panelId>... [flags]",
        "",
        "Wait for tasks you handed out with tasks.start or tasks.assign. Returns when one of them reports, ends, dies or",
        "shows a prompt that was not named yet, or when Ovis restarted, with what happened to each and what to do next.",
        "Wait for a web page that the person has, as after browser.hand_over, by its panelId: returns when they are done",
        "there. They gave it back, signed in where you asked for that, or closed it.",
        "It has no time limit of its own. Cut off, run the same command again: it reads the tasks as they are now, so",
        "nothing is missed. To wait again after it returned, run the command it printed: an ID there carries a mark",
        "(ID:mark) of what you were told, so an open prompt does not end the next wait at once.",
        "",
        "Flags:",
        "  --timeout <seconds>      Return after this long with nothing new",
        "  --url, --token, --token-env, --device-token, --device-token-env",
        "                           As in ovis sdk call",
        "  -h, --help               Show this help",
        "",
      ].join("\n");
    default:
      return [
        "Usage: ovis sdk <command> [arguments]",
        "",
        "Inspect and invoke SDK tools on an existing Ovis host.",
        "Use tasks.start for a new native tab or tasks.assign for a selected agent pane.",
        "",
        "Commands:",
        "  list [--read-only] [--json]               List available SDK tools",
        "  guide <topic>                             Read an offline agent guide",
        "  describe <toolName> [--json]              Show tool metadata and JSON Schema",
        "  call <toolName> [--input <json> | --k v]  Invoke a tool and print JSON result",
        "  follow <taskId|panelId>...                Wait until one of your tasks needs you, or a page is yours again",
        "",
        "Environment:",
        `  OVIS_URL           Target Ovis host URL (default: the Ovis the ovis command belongs to, else ${DEFAULT_OVIS_URL})`,
        "  OVIS_TOKEN         Bearer token for Ovis host authentication (default: the token in that Ovis's own settings)",
        "  OVIS_DEVICE_TOKEN  Device token fallback when OVIS_TOKEN is unset",
        "",
      ].join("\n");
  }
}

export function mcpHelp(): string {
  return [
    "Usage: ovis mcp [--stdio | --http --port <n> --token-env <ENV>] [options]",
    "       ovis mcp --codex-statusline",
    "",
    "Run a JSON-RPC 2.0 Model Context Protocol (MCP) server backed by @ovis/sdk.",
    "",
    "  --codex-statusline            Serve only the Ovis Chat marker for Codex /statusline over stdio.",
    "                                No Ovis connection or SDK tools. Only --stdio may accompany it.",
    "",
    "Transport:",
    "  --stdio                       Serve MCP over newline-delimited stdin/stdout (default)",
    "  --http                        Serve MCP over loopback HTTP (127.0.0.1 only)",
    "  --port <n>                    TCP port for --http (0..65535; required with --http)",
    "  --host <addr>                 Bind host for --http (must be 127.0.0.1)",
    "  --token-env <ENV>             Env var holding Bearer auth token (required with --http)",
    "",
    "Ovis Target:",
    `  --url <ovis-url>              Target Ovis host URL (default: $OVIS_URL, else the Ovis the ovis command belongs to, else ${DEFAULT_OVIS_URL})`,
    "  --ovis-token-env <ENV>        Env var holding Ovis host Bearer token (default: $OVIS_TOKEN)",
    "  --ovis-device-token-env <ENV> Env var holding Ovis host Device token (default: $OVIS_DEVICE_TOKEN)",
    "  --restart-wait <seconds>      How long a call waits for an Ovis that restarts, as in ovis sdk call (default: 30)",
    "",
    "Tool Filtering:",
    "  --read-only                   List and allow only passive reads",
    "  --only <csv>                  Allow only matching tools or prefixes (e.g. sessions.*,terminals.read)",
    "                                Name sessions.prompt, sessions.answer, sessions.spawn, tasks.assign, tasks.artifact,",
    "                                machines.exec and each jobs tool explicitly",
    "  --exclude <csv>               Exclude matching tools or prefixes (e.g. workspaces.*,files.upload_image)",
    "",
    "Other:",
    "  -h, --help                    Show this help",
    "",
  ].join("\n");
}
