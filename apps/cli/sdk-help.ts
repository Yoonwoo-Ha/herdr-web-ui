import { DEFAULT_PORT } from "../../packages/protocol/protocol.ts";

export const DEFAULT_OVIS_URL = `http://127.0.0.1:${DEFAULT_PORT}`;

export function sdkHelp(subcommand?: string): string {
  switch (subcommand ?? "") {
    case "list":
      return [
        "Usage: ovis sdk list [--read-only] [--json]",
        "",
        "List all tools registered in OVIS_SDK_SURFACE.",
        "",
        "Flags:",
        "  --read-only         Show only read-only tools",
        "  --json              Output tool definitions as JSON",
        "  -h, --help          Show this help",
        "",
      ].join("\n");
    case "guide":
      return "Usage: ovis sdk guide <topic>\n\nTopics: sdk, agents, machines, orchestration, browser, recovery\n";
    case "describe":
      return [
        "Usage: ovis sdk describe <toolName> [--json]",
        "",
        "Show a tool's description, read-only flag, and JSON Schema.",
        "",
        "Flags:",
        "  --json         Output the raw surface entry as JSON",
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
        "  --read-only              Allow only passive reads",
        "  --                       Treat all following --key flags as tool arguments",
        "  -h, --help               Show this help",
        "",
      ].join("\n");
    default:
      return [
        "Usage: ovis sdk <command> [arguments]",
        "",
        "Inspect and invoke SDK tools on an existing Ovis host.",
        "Use tasks.start for a new native tab or tasks.assign for a selected agent pane.",
        "Use tasks.background for a tracked FAP task and tasks.interrupt for its recorded turn.",
        "With the owner's confirmation, tasks.release ends local tracking of an unknown FAP task. The worker may still run.",
        "Background tasks require owner access to this PC and an explicit surface and permission preset.",
        "Use sessions.* for native Ovis agent panes and agents.* for FAP threads.",
        "",
        "Commands:",
        "  list [--read-only] [--json]               List available SDK tools",
        "  guide <topic>                             Read an offline agent guide",
        "  describe <toolName> [--json]              Show tool metadata and JSON Schema",
        "  call <toolName> [--input <json> | --k v]  Invoke a tool and print JSON result",
        "",
        "Environment:",
        `  OVIS_URL           Target Ovis host URL (default: the Ovis the ovis command belongs to, else ${DEFAULT_OVIS_URL})`,
        "  OVIS_TOKEN         Bearer token for Ovis host authentication",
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
    "",
    "Tool Filtering:",
    "  --read-only                   List and allow only passive reads",
    "  --only <csv>                  Allow only matching tools or prefixes (e.g. sessions.*,terminals.read)",
    "                                Name sessions.prompt, sessions.answer, sessions.spawn, tasks.assign, tasks.artifact,",
    "                                tasks.background, tasks.interrupt, tasks.release, machines.exec and each jobs tool explicitly",
    "  --exclude <csv>               Exclude matching tools or prefixes (e.g. workspaces.*,files.upload_image)",
    "",
    "Other:",
    "  -h, --help                    Show this help",
    "",
  ].join("\n");
}
