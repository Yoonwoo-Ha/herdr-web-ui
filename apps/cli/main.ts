import { ENTRIES, type EntryName, ROOT } from "../host/platform/entries.ts";

type CliEntryName = EntryName | "sdk" | "mcp";

const RUN: Record<CliEntryName, () => Promise<unknown>> = {
  serve: () => import("../host/index.ts").then((entry) => entry.serve()),
  managed: () => import("../host/managed.ts").then((entry) => entry.runManaged()),
  supervisor: () => import("../host/supervisor.ts").then((entry) => entry.runSupervisor(process.env["OVIS_SOURCE_ROOT"] || ROOT)),
  "launch-plan": () => import("../host/launch-plan.ts").then((entry) => entry.runLaunchPlan()),
  remote: () => import("../host/remote-entry.ts"),
  machine: () => import("../host/machine-entry.ts"),
  plugin: () => import("./plugin-entry.ts").then((entry) => entry.runPluginEntry()),
  askpass: () => import("../host/ssh-askpass.ts"),
  "windows-launch": () => import("../host/windows-launch.ts"),
  "approval-hook": () => import("../host/approvals/relay.ts").then((entry) => entry.runApprovalRelay()),
  "codex-shell": () => import("../host/approvals/codex-shell.ts").then((entry) => entry.runCodexShell()),
  "codex-view": () => import("../host/approvals/codex-view.ts").then((entry) => entry.runCodexView()),
  tui: () => import("./tui-entry.ts"),
  sdk: async () => {
    const { runSdkCommand } = await import("./sdk-cmd.ts");
    const code = await runSdkCommand(process.argv.slice(2));
    if (code !== 0) process.exit(code);
  },
  mcp: async () => {
    const { runMcpCommand } = await import("./mcp-server.ts");
    const code = await runMcpCommand(process.argv.slice(2));
    if (code !== 0) process.exit(code);
  },
  "core-free": () => import("../host/herdr-core/core-free.ts").then(async (entry) => process.exit(await entry.coreFree())),
};

const USAGE = `usage: ovis-server <${Object.keys(ENTRIES).join("|")}> [arguments]`;
// these answer -h and --help themselves, each with its own usage; askpass's argument is the prompt ssh asks, never a flag
const OWN_HELP: ReadonlySet<string> = new Set<CliEntryName>(["askpass", "plugin", "remote", "tui", "sdk", "mcp"]);
const isHelp = (argument: string | undefined) => argument === "-h" || argument === "--help";

const name = process.argv[2];
if (name === undefined || !Object.hasOwn(RUN, name)) {
  console.error(USAGE);
  process.exit(2);
}
const rest = process.argv.slice(3);
if (!OWN_HELP.has(name) && (name === "serve" ? rest.some(isHelp) : isHelp(rest[0]))) {
  console.log(USAGE);
  process.exit(0);
}
if (name === "serve") {
  const unknown = (await import("../host/account/local-confirm.ts")).unknownServeArgument(rest);
  if (unknown !== undefined) {
    console.error(`ovis-server serve: unknown argument ${unknown}\n${USAGE}`);
    process.exit(2);
  }
}
process.argv.splice(2, 1);
await RUN[name as CliEntryName]();
