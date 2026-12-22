import { isCmdProcess, SHELL_AGENT_KINDS } from "../../../packages/hc/agent-identity.ts";
import type { HerdrPane, SlashCommand } from "../../../packages/protocol/protocol.ts";
import type { PaneProcessInfoProcess } from "../../../packages/protocol/runtime-api.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import type { SessionHistoryAgent } from "../../../packages/protocol/session-history.ts";
import { claudeApprovals, claudeHookSelection } from "../approvals/claude.ts";
import { claudeGeneration } from "./claude/claude-selection.ts";
import { cmdApprovals, cmdLauncher } from "../approvals/cmd.ts";
import type { CodexServers } from "../approvals/codex-servers.ts";
import { copilotApprovals } from "../approvals/copilot.ts";
import type { ApprovalAdapter, ApprovalHub } from "../approvals/hub.ts";
import { omoApprovals } from "../approvals/omo.ts";
import { ompApprovals } from "../approvals/omp.ts";
import { piApprovals } from "../approvals/pi.ts";
import { answerServed, questionClosed, withServedAsk } from "./codex/codex-question.ts";
import { boundCopilotQuestion, dialogs, ownDialogs, recordedApproval, type Keyboard, type PromptDriver } from "./agent-prompt.ts";
import { commandSource, type AgentCommandSource, type CommandAgent } from "../skills/index.ts";
import { cliProbe, codexProbe, type ModelProbe } from "./agent-model-probe.ts";
import { codexModel, socketModel, type ModelHost } from "./agent-model.ts";
import { pageReaders, streamReaders, type StreamReader } from "./agent-transcript.ts";
import { parseClaudeSuggestion } from "./claude/claude-input.ts";
import { claudeProgram, nativeClaude } from "./claude/claude-program.ts";
import { agentStartArgs } from "./claude/claude-settings-file.ts";
import { codexCommands, codexTakesAsData, sendCodexTextAsData } from "./codex/codex-send.ts";
import { versionReader, type VersionReader } from "./common/agent-version.ts";
import type { CommandDataRoute, DataSent, TextSent } from "./common/command-driver.ts";
import { ConversationUnavailable, type StreamSource } from "./common/conversation-shared.ts";
import type { ModelControl } from "./common/model-control.ts";
import { sessionResume } from "./common/resume.ts";
import { isDshProcess } from "./dsh/dsh.ts";
import { isGjcProcess } from "./gjc/gjc-runtime.ts";
import { isGeminiProcess } from "./gemini/store.ts";
import { isHermesForeground } from "./hermes/hermes-process.ts";
import { isKiroChatProcess } from "./kiro/kiro.ts";
import { isOmoProcess, omoProcessIdentity } from "./omo/omo.ts";
import { startDshTui } from "./dsh/dsh-launch.ts";
import { omoCommand, sendOmoCommand } from "./omo/omo-send.ts";
import { parseGjcSuggestion, parseOmpSuggestion } from "./omp/omp-input.ts";
import { isPiProcess } from "./pi/pi.ts";
import { openCodeCommand, sendOpenCodeCommand, type OpenCodeCommandContext } from "./opencode/opencode-send.ts";

type Launcher = { program: string; abandon(): void };
interface ShellLaunch {
  readonly shell: true;
  readonly file?: undefined;
  readonly windows: boolean;
  readonly process: (argv: readonly string[]) => boolean;
  readonly foreground?: (entry: PaneProcessInfoProcess) => boolean;
  readonly start?: typeof startDshTui;
  readonly mod?: (hub: ApprovalHub, paneId: string, executable: string, args: string[] | undefined, plain: string[] | undefined) => Launcher | undefined;
}
interface NativeLaunch {
  readonly shell?: false;
  readonly projectSettings?: true;
  readonly args?: typeof agentStartArgs;
  /**
   * The agent's own file, for one its installer may leave off the PATH: `installed` where it is on this PC, `toStart` what
   * to start in place of the name, null to start the name. Only herdr-core starts an agent by its file; herdr types the name.
   */
  readonly file?: { installed(): string | null; toStart: typeof claudeProgram };
  readonly program?: (servers: CodexServers, paneId: string, args: string[] | undefined, version: string | null) => Launcher | undefined;
}

interface CommandDriver {
  /** The request sent to the agent names the selected conversation. */
  readonly sessionBound?: true;
  route(name: string, text: string): CommandDataRoute | null;
  readonly liveCatalog?: (paneId: string, commands: SlashCommand[]) => SlashCommand[];
  send(context: OpenCodeCommandContext & { omoSocket(): Promise<string | null>; confirm?: (() => Promise<boolean>) | undefined }, route: CommandDataRoute): Promise<DataSent | null>;
}

/** An absent operation leaves the pane on its normal terminal path. No driver owns the input lane or PTY. */
export interface AgentDriver {
  readonly source: AgentCommandSource | undefined;
  readonly readVersion: VersionReader | undefined;
  readonly commands?: CommandDriver;
  readonly text?: {
    readonly sessionBound?: true;
    accepts(text: string, sent: string): boolean;
    send(pane: HerdrPane, text: string, mayWrite: () => boolean, clientId?: string, confirm?: () => Promise<boolean>): Promise<TextSent | null>;
  };
  readonly rewriteCommand?: (text: string) => string;
  readonly backslashContinuesLine?: true;
  /** Choices for launching a new process, independent of controls on a running pane. */
  readonly models?: ModelProbe;
  /** Model and reasoning controls bound to the process occupying this pane. */
  readonly model?: (pane: HerdrPane, host: ModelHost) => ModelControl | null | Promise<ModelControl | null>;
  /**
   * `model` types the agent's own command into its terminal (pane-models/typed-model.ts), so a host that types no
   * commands has no such control (type-command.ts canTypeTerminalCommand: a local herdr-core).
   */
  readonly typedModel?: true;
  readonly terminalModelReason?: (canType: boolean) => string;
  readonly launch: ShellLaunch | NativeLaunch;
  readonly resume?: ReturnType<typeof sessionResume>;
  readonly approval?: ApprovalAdapter;
  readonly prompt?: PromptDriver;
  readonly stream?: StreamReader;
  readonly page?: (typeof pageReaders)[keyof typeof pageReaders];
}

export const HOST_SHELL_KINDS = [...SHELL_AGENT_KINDS, "gemini"] as const;
type ShellKind = (typeof HOST_SHELL_KINDS)[number];
type DriverKind = CommandAgent | ShellKind | keyof typeof streamReaders | Exclude<keyof typeof pageReaders, "dsh">;
type Registration = Omit<AgentDriver, "source" | "readVersion" | "launch"> & { launch?: NativeLaunch | ShellLaunch };
type Registry = {
  [K in DriverKind]: Registration
    & (K extends ShellKind ? { launch: ShellLaunch } : { launch?: NativeLaunch })
    & (K extends SessionHistoryAgent ? { resume: ReturnType<typeof sessionResume> } : { resume?: never })
    & (K extends keyof typeof streamReaders ? { stream: StreamReader } : { stream?: never })
    & (K extends keyof typeof pageReaders ? { page: (typeof pageReaders)[K] } : {});
};

const omoCommands = { route: omoCommand, send: sendOmoCommand };
/** Antigravity and Devin: one the terminal started as its first program stands where a shell would, so only an idle shell tells that it left. */
const unlessIdleShell = { afterTrust: true, fallback: true } satisfies Keyboard;
const drivers = {
  claude: {
    models: cliProbe("claude"),
    approval: { ...claudeApprovals, selection: claudeHookSelection, generation: claudeGeneration },
    prompt: dialogs("claude", { suggestion: parseClaudeSuggestion }),
    stream: streamReaders.claude, resume: sessionResume("claude", "-r"),
    model: (_pane, host) => host.claude(), typedModel: true, backslashContinuesLine: true, launch: { projectSettings: true, args: agentStartArgs, file: { installed: () => nativeClaude(), toStart: claudeProgram } },
    terminalModelReason: (canType) => canType
      ? "Ovis could not read Claude Code's models: pick one in its terminal with /model"
      : "Ovis types /model for Claude Code only on herdr-core: pick one in its terminal",
  },
  codex: {
    models: codexProbe, model: codexModel, commands: codexCommands, text: { sessionBound: true, accepts: codexTakesAsData, send: sendCodexTextAsData },
    prompt: dialogs("codex", { live: { responder: "codex-question", bind: withServedAsk, answer: answerServed, closed: questionClosed } }), stream: streamReaders.codex, resume: sessionResume("codex"),
    launch: { program(servers, paneId, args, version) {
      const program = servers.launch(paneId, args, version);
      return program == null ? undefined : { program, abandon: () => servers.abandon(paneId, program) };
    } },
  },
  pi: {
    models: cliProbe("pi"),
    model: socketModel, backslashContinuesLine: true, commands: omoCommands, approval: piApprovals,
    // herdr names an omo pane pi too, and omo is pi's own build; omo's cards on such a pane keep their own checks
    prompt: dialogs("pi", { keyboard: { programs: ["pi", "omo"], runs: entry => isPiProcess(entry.argv ?? []), windows: true, cards: "pi-", afterTrust: true } }),
    stream: streamReaders.pi, resume: sessionResume("pi"),
  },
  omo: {
    models: cliProbe("omo"),
    model: socketModel, commands: omoCommands, approval: omoApprovals, launch: {
      shell: true, windows: true, process: isOmoProcess,
      foreground: entry => omoProcessIdentity(entry, "", userHome()) !== null,
    },
    prompt: dialogs("omo"), stream: streamReaders.omo, resume: sessionResume("omo", "--session"),
  },
  omp: {
    models: cliProbe("omp"),
    approval: ompApprovals, prompt: dialogs("omp", { suggestion: parseOmpSuggestion, keyboard: { programs: ["omp"], windows: true, drafts: true } }),
    stream: streamReaders.omp, resume: sessionResume("omp", "-r"),
    rewriteCommand: text => text.trim() === "/model" ? "/switch" : text,
    terminalModelReason: () => "omp lists its models only by refreshing its sign-in: pick one in its terminal with /model",
  },
  copilot: {
    approval: copilotApprovals, prompt: dialogs("copilot", { blockedOnly: true, question: boundCopilotQuestion }), stream: streamReaders.copilot,
    terminalModelReason: () => "Copilot lists its models only in a new session: pick one in its terminal with /model",
  },
  cmd: {
    models: cliProbe("cmd"),
    approval: cmdApprovals, prompt: dialogs("cmd"), stream: streamReaders.cmd, resume: sessionResume("cmd"),
    launch: { shell: true, windows: false, process: isCmdProcess, mod(hub, paneId, executable, args, plain) {
      if (args?.[0] !== "--mod" || !args[1] || args.length !== (plain?.length ?? 0) + 2) return undefined;
      return { program: cmdLauncher(args[1], executable, plain ?? []), abandon: hub.launchCleanup(paneId) };
    } },
  },
  gjc: {
    launch: { shell: true, windows: true, process: isGjcProcess }, prompt: dialogs("gjc", { suggestion: parseGjcSuggestion }),
    stream: streamReaders.gjc, resume: sessionResume("gjc"),
  },
  "dsh-tui": { launch: { shell: true, windows: false, process: isDshProcess, start: startDshTui }, prompt: dialogs("dsh-tui", { blockedOnly: true }), page: pageReaders.dsh },
  opencode: {
    commands: { sessionBound: true, route: openCodeCommand, send: sendOpenCodeCommand }, prompt: dialogs("opencode"),
    page: pageReaders.opencode, resume: sessionResume("opencode"),
  },
  devin: { models: cliProbe("devin"), prompt: ownDialogs("devin", unlessIdleShell), page: pageReaders.devin, resume: sessionResume("devin") },
  hermes: {
    // on Windows its cards stay for the terminal, as an approval its reader leaves out
    prompt: dialogs("hermes", { approval: recordedApproval("hermes"), keyboard: { runs: isHermesForeground, windows: false, fallback: true, below: true } }),
    page: pageReaders.hermes, resume: sessionResume("hermes"),
  },
  grok: { models: cliProbe("grok"), stream: streamReaders.grok, resume: sessionResume("grok") },
  agy: {
    models: cliProbe("agy"), prompt: ownDialogs("agy", unlessIdleShell, recordedApproval("agy")), stream: streamReaders.agy, resume: sessionResume("agy"),
    model: (_pane, host) => host.agy(), typedModel: true,
    terminalModelReason: (canType) => canType
      ? "Ovis could not read Antigravity's models or its status row: pick one in its terminal with /model"
      : "Ovis types /model for Antigravity only on herdr-core: pick one in its terminal",
  },
  kiro: {
    prompt: ownDialogs("kiro", { runs: ({ argv }) => Array.isArray(argv) && isKiroChatProcess(argv), windows: true, fallback: true, below: true }, recordedApproval("kiro")),
    page: pageReaders.kiro,
  },
  kimi: { stream: streamReaders.kimi },
  gemini: { launch: { shell: true, windows: true, process: isGeminiProcess }, stream: streamReaders.gemini },
  muse: { stream: streamReaders.muse },
} satisfies Registry;

const registrations: Readonly<Record<string, Registration>> = drivers;
const registered = new Map<string, AgentDriver>(Object.entries(registrations).map(([agent, driver]) => [agent, {
  launch: {}, ...driver, get source() { return commandSource(agent); }, readVersion: versionReader(agent),
}]));

export function agentDriver<K extends keyof typeof drivers>(agent: K): AgentDriver & (typeof drivers)[K];
export function agentDriver(agent: string | null | undefined): AgentDriver;
export function agentDriver(agent: string | null | undefined): AgentDriver {
  const driver = agent ? registered.get(agent) : undefined;
  if (driver) return driver;
  // An extra catalog source may list commands. It can never opt itself into native execution.
  return { source: commandSource(agent), launch: {}, readVersion: undefined };
}

/** For the hub and drift checks. A driver supplies its hook exactly once. */
export const driverApprovals: readonly ApprovalAdapter[] = Object.values(registrations).flatMap(driver => driver.approval ?? []);

export function transcriptReader(source: StreamSource): StreamReader {
  const reader = registered.get(source.slice(0, -"-transcript".length))?.stream;
  if (!reader) throw new ConversationUnavailable("no_recognized_transcript");
  return reader;
}
