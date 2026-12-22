import { countRuntime } from "../runtime/quality.ts";
import { AGENT_LABELS } from "../../../packages/hc/agent-identity.ts";
import type { AgentKind } from "../../../packages/protocol/agents.ts";
import type { SavedLaunchModes } from "../../../packages/protocol/launch-rules.ts";
import type { CreateWorkspaceRequest, PendingMessage, SessionResumeRequest, WorkspaceCreated } from "../../../packages/protocol/protocol.ts";
import { claudeRewindOpen } from "../agents/claude/claude-input.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import { mergeCatalogSources } from "../agents/common/catalog-sources.ts";
import { paneContext, resolveAgent } from "../agents/common/pane-context.ts";
import { openCodeFlagVersion, openCodeInstalledVersion } from "../agents/opencode/opencode-service.ts";
import { SHELL_AGENTS, type ShellAgentLocator } from "../agents/shell-agents.ts";
import { withCheck } from "../herdr/channel.ts";
import { agentManifests, agentRename, HerdrError, paneProcessInfo, paneRead } from "../herdr/client.ts";
import { hcMachine } from "../herdr-core/runtime.ts";
import { requestFault } from "../herdr/worded-errors.ts";
import { paneControl, terminalModelReason, type PaneLane } from "../pane-models/pane-control.ts";
import { agentLaunch } from "../panes/agent-launch.ts";
import { withDataRoutes } from "../panes/command-data-send.ts";
import { rememberPaneCommands, scanPaneCommands } from "../panes/commands.ts";
import { readCodexHistoryView } from "../panes/codex-history-view.ts";
import { paneConversation, type ConversationPage } from "../panes/conversation.ts";
import { versionSourceOf } from "../panes/pane-agent.ts";
import type { FirstMessageAsk } from "../panes/pending-input.ts";
import { confirmClaudeModelSwitch, handlePromptRequest } from "../panes/prompt.ts";
import type { PromptRequestOptions } from "../panes/prompt-read.ts";
import { withSavedLaunchMode } from "../panes/saved-launch-mode.ts";
import type { ResumeLock } from "../panes/session-resume.ts";
import { paneProcessRoots, paneTranscript } from "../panes/transcript-paths.ts";
import { plainPosixShell } from "../platform/shell-quote.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { ovisWriter, admitted, inputController } from "../terminal/input-ledger.ts";
import { createSubmitText } from "./composer.ts";
import { createPendingDelivery } from "./pending.ts";
import { readHistory, resumeHistory, type HistoryQuery, type StoreOptions } from "./session-history.ts";
import type { NewPane, SessionManager } from "./session-manager.ts";

export type AgentLaunch = NonNullable<CreateWorkspaceRequest["agent"]>;
export interface AgentStores {
  codexHome?: string;
  codexStatuslineHome?: () => string;
  grokHome?: string;
  museData?: string;
  opencodeDb?: string;
  devinDbPath?: string;
  hermesHome?: string;
  openCodeStateDir?: string;
}

type Composer = Parameters<typeof createSubmitText>[0];
type Pending = Parameters<typeof createPendingDelivery>[0];
type Delivery = Omit<Pending, "options" | "submitText" | "captureLifetime" | "clientSnapshot">
  & Omit<Composer, "options" | "currentLifetime"> & { deliverySnapshot: Pending["clientSnapshot"] };
type Interaction = Required<Pick<PromptRequestOptions, "approvals" | "openCodeState">> & {
  serialize: PaneLane;
  readOnly: boolean;
  claudeTranscript: (paneId: string) => string | null;
  onAnswering?: NonNullable<PromptRequestOptions["onAnswering"]>;
};

export interface PaneInput {
  serialize?: PaneLane;
  settleAfterTyping?: (paneId: string) => Promise<void>;
  personTyped?: (paneId: string) => void;
}

interface FirstMessage {
  text: string;
  requester: string | null;
  ask(requester: string | null): FirstMessageAsk;
  queue(paneId: string, text: string, kind: string, requester: FirstMessageAsk, launchedPid: number | null, current: () => boolean): Promise<PendingMessage>;
}

/** The queue replied, but none of the former runtime's pane IDs can be used for recovery. */
export class FirstMessageInterrupted extends HerdrError {
  constructor(readonly receipt: NonNullable<WorkspaceCreated["first_message"]>) {
    super("first_message_interrupted", "id" in receipt
      ? "The previous session accepted the first message. Check its history before sending again."
      : "The session ended before the first message was queued. Select a session again.");
  }
}

/** Resolve the occupant for each operation. Native writes go through the ledger's InputController. */
/** The process of the pane's agent; null for a pane without one, or one that cannot be read. */
async function agentInFront(paneId: string): Promise<number | null> {
  const { agent } = await paneContext(paneId).catch(() => ({ agent: null }));
  return agent === null ? null : (await paneProcessRoots(paneId, agent)).pid;
}

export class AgentController {
  private readonly starts = new WeakMap<AgentLaunch, (paneId: string) => Promise<void>>();

  constructor(private readonly stores: AgentStores & Composer["options"] & Pending["options"], readonly sessions: SessionManager, private readonly shellAgents?: ShellAgentLocator,
    private readonly savedModes: () => SavedLaunchModes = () => ({})) {}

  /** Both paths use one pane lane and runtime. The queue must read delivery status, without the display's cards. */
  delivery({ deliverySnapshot, ...input }: Delivery): ReturnType<typeof createPendingDelivery> {
    const submitText = createSubmitText({ ...input, options: this.stores, currentLifetime: this.sessions.currentHerdrLifetime });
    return createPendingDelivery({
      ...input, options: { ...this.stores, currentLifetime: this.sessions.currentHerdrLifetime }, submitText,
      clientSnapshot: deliverySnapshot, captureLifetime: this.sessions.captureLifetime,
    });
  }

  async available(has: (kind: string) => Promise<boolean>): Promise<AgentKind[]> {
    const kinds = new Set((await agentManifests()).manifests.map((manifest) => manifest.agent));
    const remote = hcMachine() !== null;
    const probed = new Map<string, Promise<boolean>>();
    const check = (kind: string): Promise<boolean> => {
      let pending = probed.get(kind);
      if (!pending) {
        pending = has(kind);
        probed.set(kind, pending);
      }
      return pending;
    };
    const shellStarted = new Set<string>();
    // A different machine of the core has its own PATH. Only its manifests speak for it.
    if (!remote) {
      if (capabilities().runtime === "herdr") {
        kinds.add("omp");
        kinds.add("claude");
      }
      const shellHits = await Promise.all(Object.keys(SHELL_AGENTS).map(async (kind) => [kind, await check(kind)] as const));
      for (const [kind, found] of shellHits) if (found) {
        shellStarted.add(kind);
        kinds.add(kind);
      }
    }
    const pathEnv = process.env["PATH"] ?? "";
    const agents = await Promise.all([...kinds].map(async (kind) => ({
      kind, label: AGENT_LABELS[kind] ?? kind,
      ...(!remote && { installed: shellStarted.has(kind) || Bun.which(kind, { PATH: pathEnv }) !== null || await check(kind)
        // only herdr-core starts an agent by its file; herdr types the name
        || (capabilities().launcher && (agentDriver(kind).launch.file?.installed() ?? null) !== null) }),
    })));
    return agents.sort((left, right) => left.label.localeCompare(right.label) || left.kind.localeCompare(right.kind));
  }

  rename(paneId: string, name: string | null) {
    return agentRename(paneId, name);
  }

  /** What an SDK or CLI call starts: an Ovis page sends its own mode, "Agent default" included, and is never changed here. */
  asSaved(agent: AgentLaunch): AgentLaunch {
    return withSavedLaunchMode(agent, this.savedModes());
  }

  /** `started` is a part of this agent's launch, once it runs: its first message is not queued before. */
  onStart(agent: AgentLaunch, started: (paneId: string) => Promise<void>): void {
    this.starts.set(agent, started);
  }

  launch(paneId: string, agent: AgentLaunch, launched?: (pid: number) => void, resumeLock?: ResumeLock, current = this.sessions.captureLifetime(), env?: NewPane["env"]) {
    const customHome = env && (Object.hasOwn(env, "HOME") || Object.hasOwn(env, "CODEX_HOME"));
    return agentLaunch(paneId, agent, launched, this.shellAgents, {
      guard: current, ...(resumeLock && { resumeLock }), codexStatuslineHome: customHome ? undefined : this.stores.codexStatuslineHome,
    }).then(async result => {
      countRuntime(result.agent_started ? "launch_started" : "launch_failed");
      if (result.agent_started && current()) await this.starts.get(agent)?.(paneId);
      return result;
    }, (error: unknown) => { countRuntime("launch_failed"); throw error; });
  }

  /** Track the requesting page before making the pane. The launch may take a minute and the page can leave meanwhile. */
  async open(target: NewPane, agent?: AgentLaunch, first?: FirstMessage): Promise<WorkspaceCreated> {
    const asked = agent && first ? first.ask(first.requester) : null;
    try {
      const current = this.sessions.captureLifetime();
      const checkRuntime = () => { if (!current()) throw new HerdrError("connect_failed", "herdr changed while opening the pane"); };
      const { workspace_id, pane_id } = await this.sessions.create(target, current);
      const created = { workspace_id, pane_id };
      checkRuntime();
      if (!agent) return { ...created, agent_started: false };
      const paneId = created.pane_id;
      asked?.at(paneId);
      let pid: number | null = null;
      const launched = await this.launch(paneId, agent, value => { pid = value; }, undefined, current, target.env);
      checkRuntime();
      if (!first || !asked) return { ...created, ...launched };
      if (!launched.agent_started) return { ...created, ...launched, first_message: null };
      // The first send uses the same pending path and process binding as later messages.
      let receipt: WorkspaceCreated["first_message"];
      try {
        const message = await first.queue(paneId, first.text, agent.kind, asked, pid, current);
        receipt = { id: message.id, ...(message.state === "held" && message.error ? { held: message.error.code } : {}) };
      } catch (error) {
        console.warn(`first message for ${paneId} not queued: ${error instanceof Error ? error.message : String(error)}`);
        const own = error instanceof HerdrError ? undefined : (error as { code?: unknown } | null)?.code;
        const fault = typeof own === "string" ? { code: own, message: error instanceof Error ? error.message : String(error) } : requestFault(error, "first_message_not_queued");
        receipt = { error: fault };
      }
      if (!current()) throw new FirstMessageInterrupted(receipt);
      return { ...created, ...launched, first_message: receipt };
    } finally {
      asked?.end();
    }
  }

  history(query: HistoryQuery, options: StoreOptions) {
    return readHistory(query, options);
  }

  async codexHistoryView(paneId: string, threadId: string, before?: string) {
    const current = this.sessions.captureLifetime();
    const answer = await readCodexHistoryView(paneId, threadId, { before }, this.stores.codexHome);
    return current() ? answer : null;
  }

  resume(target: SessionResumeRequest, options: StoreOptions, late: () => boolean) {
    return resumeHistory(this, target, options, late);
  }

  transcript(paneId: string) {
    const { codexHome, devinDbPath, opencodeDb, hermesHome, grokHome, museData } = this.stores;
    return paneTranscript(paneId, codexHome, undefined, devinDbPath, opencodeDb, hermesHome, grokHome, museData);
  }

  conversation(paneId: string, page: ConversationPage, signal?: AbortSignal) {
    const { codexHome, devinDbPath, opencodeDb, hermesHome, grokHome, museData } = this.stores;
    return paneConversation(paneId, codexHome, page, devinDbPath, opencodeDb, hermesHome, grokHome, museData, signal);
  }

  commands(agent: string, cwd: string | null, signal: AbortSignal) {
    const version = agent === "opencode" ? openCodeInstalledVersion(this.stores.openCodeStateDir) : undefined;
    return scanPaneCommands(agent, cwd, undefined, version, signal);
  }

  async paneCommands(paneId: string, signal: AbortSignal, began: number) {
    const context = await paneContext(paneId);
    const roots = await paneProcessRoots(paneId, context.agent);
    const { agent } = resolveAgent(context.pane, roots);
    const store = agentDriver(agent).readVersion ? await this.transcript(paneId).then(versionSourceOf, () => null) : null;
    const { version: stored } = resolveAgent(context.pane, roots, store);
    // Without a session the OpenCode service or flags can tell the syntax. An unreadable existing session may be v1.
    const argv = roots.processes?.foreground_processes?.find((entry) => entry.pid === roots.pid)?.argv;
    const { codexHome, openCodeStateDir } = this.stores;
    const version = stored ?? (agent === "opencode" && !context.pane.agent_session ? openCodeInstalledVersion(openCodeStateDir) ?? openCodeFlagVersion(argv) : null);
    const scanned = await scanPaneCommands(agent, context.cwd, { ...roots.omo, environ: roots.environ }, version, signal, began);
    const commands = withDataRoutes(agent, paneId, await mergeCatalogSources(agent, context.pane, context.cwd, scanned, undefined, { codexHome, openCodeStateDir }));
    rememberPaneCommands(context.pane, agent, commands);
    return commands;
  }

  /** A model confirmation must use the same approval hub, transcript, write lane and authority as a card tap. */
  interaction(context: Interaction) {
    const { codexHome, openCodeStateDir } = this.stores;
    const prompt = { ...context, codexHome, openCodeStateDir };
    return {
      prompt: (request: Request, url: URL) => handlePromptRequest(request, url, prompt),
      model: (paneId: string, signal: AbortSignal) => paneControl(paneId, context.serialize,
        (id, label, card) => confirmClaudeModelSwitch({ paneId: id, label, card, signal }, prompt)),
      terminalModelReason,
    };
  }

  /**
   * The SDK's interrupt is the same Ctrl+C a person sends through the terminal key lane. herdr-core holds a key sent by
   * name until nobody has typed for 3 s, and this one would then stop a later turn or clear a draft: there it goes at
   * once, unless another agent is seen in front by then. None seen is no other: a command the agent runs can be in front.
   */
  interrupt(paneId: string, input: PaneInput) {
    if (capabilities().attach !== "hc") return this.send(paneId, { keys: ["ctrl+c"] }, input);
    const asked = agentInFront(paneId);
    let told = false;
    return this.send(paneId, { keys: ["ctrl+c"] }, input, { direct: true, confirm: async () => {
      const before = await asked, now = before === null ? null : await agentInFront(paneId);
      if (now !== null && now !== before) return false;
      if (!told) input.personTyped?.(paneId); // only now: an interrupt that is refused is no typing, and one that goes is told before its bytes
      told = true;
      return true;
    } });
  }

  /** Raw terminal input from the HTTP API. Composer sends use delivery() with their own lease and receipts. */
  send(paneId: string, action: { text: string } | { keys: string[] }, input: PaneInput, press: { direct?: true; confirm?: () => Promise<boolean> } = {}): Promise<void | "rewind_dialog_open"> {
    const serialize = input.serialize ?? (<T>(_pane: string, task: () => Promise<T>) => task());
    const current = this.sessions.captureLifetime();
    const writer = ovisWriter("http");
    return serialize(paneId, async () => {
      await input.settleAfterTyping?.(paneId);
      if (!current()) throw new HerdrError("connect_failed", "herdr changed before the input was sent");
      let text = "text" in action ? action.text : "";
      // The lease holder may open a dialog or change the foreground job while we wait for admission.
      return admitted<void, "rewind_dialog_open">(paneId, writer, async () => {
        if (!current()) throw new HerdrError("connect_failed", "herdr changed before the input was admitted");
        if ("keys" in action) return undefined;
        const { agent } = await paneContext(paneId).catch(() => ({ agent: null }));
        // Text would land in Summarize's add-context field. Keys still go through so Esc can close the dialog.
        if (agent === "claude" && claudeRewindOpen((await paneRead({ paneId, source: "detection", format: "text" })).text)) {
          return "rewind_dialog_open";
        }
        // A known POSIX shell needs CR to release herdr-core's line hold. LF means Ctrl+J in an agent's input box.
        const front = agent === null ? (await paneProcessInfo(paneId).catch(() => null))?.foreground_processes?.[0]?.argv : null;
        if (front && plainPosixShell(front)) text = text.replace(/\r?\n/g, "\r");
        return undefined;
      }, async () => {
        if (!current()) throw new HerdrError("connect_failed", "herdr changed before the input was sent");
        if ("keys" in action) {
          if (action.keys.length && !press.confirm) input.personTyped?.(paneId);
          await inputController.sendKeys(writer, paneId, action.keys, { guard: current, ...press });
        } else {
          if (text) input.personTyped?.(paneId);
          await inputController.sendText(writer, paneId, text, { guard: current });
        }
      });
    });
  }

  askAgy(paneId: string, text: string, session: string, serialize: PaneLane, signal: AbortSignal) {
    const current = this.sessions.captureLifetime();
    const writer = ovisWriter("http");
    const allowed = () => !signal.aborted && current();
    return serialize(paneId, () => admitted<void>(paneId, writer, async () => {
      if (!allowed()) throw new HerdrError("cancelled", "The side question is no longer current");
      const now = await this.transcript(paneId).catch(() => null);
      if (now?.source !== "agy-transcript" || !("agy" in now) || now.agy?.readOnly || now.agy?.session !== session) {
        throw withCheck(new HerdrError("pending_target_changed", "The pane no longer runs that Antigravity conversation"), "agy-conversation-changed");
      }
      return undefined;
    }, () => inputController.promptAgent(writer, paneId, text, allowed)));
  }
}
