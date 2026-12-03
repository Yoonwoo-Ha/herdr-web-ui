import { refuse, isRecord } from "../../../shared/harness-tool.ts";
import { parseVersion } from "../../../shared/agent-catalog.ts";
import { AcpStartFailed, AcpUnavailable, type AcpChildren } from "../../acp/children.ts";
import { KeeperDisconnected, KeeperRequestError } from "../../acp/client.ts";
import { NO_MODES, allowsDelegatedMode, harnessVersionExecutable, resolveHarness, widerAcpModes, type HarnessCommand } from "../harnesses.ts";
import { acpSpec, type AcpSpec } from "../fap-specs.ts";
import type { Ledger, ToolChild } from "../ledger.ts";
import { PANE_RUN, PEER_RUN, type RunStore } from "../runs.ts";
import { ChildTurns, childRef, childState, delegatedMode } from "../turns.ts";
import type { FapEvents } from "../events.ts";
import type { Interrupted, Launch, Refusal, SessionDriver } from "./driver.ts";
import { contentOf, contentRefusal } from "../fap-content.ts";

/** how long an interrupt watches the turn end after `session/cancel` */
const INTERRUPT_MS = 10_000;

interface AcpDriverOptions {
  readonly acp: AcpChildren;
  readonly ledger: Ledger;
  readonly runs: RunStore;
  readonly now: () => number;
  readonly resolve?: (kind: string) => HarnessCommand | null;
  readonly specsDir?: string;
  /** the stdio MCP server that hands a child's own run its tools */
  readonly tools: (tokenFile: string) => { name: string; command: string; args: string[]; env: never[] };
  readonly address: string;
  /** harnesses whose last start was refused for want of a sign-in (`signed_in: false` in harnesses) */
  readonly signInNeeded: Set<string>;
  readonly events?: FapEvents;
}
/** The ACP wire: the keeper in an hc terminal holds the agent, Ovis is its only ACP client (docs/harness-contract.md). */
export class AcpDriver implements SessionDriver {
  readonly wire = "acp" as const;
  readonly turns: ChildTurns;
  private readonly off: () => void;
  constructor(private readonly options: AcpDriverOptions) {
    this.turns = new ChildTurns(options.ledger, options.acp, options.now, options.events);
    this.off = options.acp.onStatus(child => {
      const row = options.ledger.children.get(child.terminal);
      if (row?.id === child.id && (child.client.keeperGone || child.client.agentGone)) {
        options.runs.revoke(row.run);
        // the keeper went: its watch goes too, after the session's end is told
        if (child.client.keeperGone) { this.turns.tellClosed(row); this.turns.forget(child); return; }
      }
      this.turns.watch(child);
    });
  }
  dispose(): void { this.off(); this.turns.close(); }
  private resolve(kind: string, spec: AcpSpec | undefined): HarnessCommand | null {
    return spec || !this.options.resolve ? resolveHarness(kind, spec) : this.options.resolve(kind);
  }
  opens(kind: string): boolean { return this.resolve(kind, acpSpec(kind, this.options.specsDir)) !== null; }
  private child(row: ToolChild) {
    const child = this.options.acp.forPane(row.terminal);
    return child && child.id === row.id ? child : null;
  }
  content(row: ToolChild): readonly string[] | null {
    const client = this.child(row)?.client;
    return client?.connected && !client.agentGone && !client.terminalReady ? client.promptContent : null;
  }
  async ready(row: ToolChild, signal: AbortSignal): Promise<boolean> {
    const child = this.child(row);
    if (!child) return false;
    await child.client.ready(signal);
    if (this.child(row) !== child) return false;
    this.turns.watch(child);
    return true;
  }
  private live(row: ToolChild) {
    const child = this.child(row);
    if (!child) throw new Error("The child has ended.");
    return child;
  }
  ref(row: ToolChild) { return childRef(row, this.live(row)); }
  async state(row: ToolChild, parent: boolean) { return childState(this.live(row), row, parent); }
  send(row: ToolChild, args: Record<string, unknown>) { return this.turns.send(this.live(row), row, args); }
  answer(row: ToolChild, body: Record<string, unknown>, request?: Record<string, unknown>) {
    const child = this.child(row);
    return child ? this.turns.answerQuestion(child, row, body, request) : Promise.resolve(refuse(request ? "request_unavailable" : "unavailable", "The request's runner is not available."));
  }
  wait(row: ToolChild, ms: number, signal: AbortSignal) { return this.turns.wait(this.live(row), row, ms, signal); }
  async result(row: ToolChild, turn: unknown) { return this.turns.result(this.live(row), row, turn); }
  /**
   * `session/cancel` through the keeper, then a watch for the turn's end. Never while a request waits on a person: the
   * keeper cancels pending requests with the turn, which would be an agent answering a person's card.
   */
  async interrupt(row: ToolChild, turn: unknown): Promise<Interrupted | Refusal> {
    const child = this.child(row);
    if (!child) return refuse("unknown_session", "The child has ended.");
    const { client } = child;
    const last = row.turns.at(-1);
    const turn_id = last ? `${row.id}.${last.n}` : null;
    if (turn !== undefined && turn !== turn_id) return row.turns.some(t => `${row.id}.${t.n}` === turn) ? { outcome: "already_ended", turn_id: String(turn) } : refuse("unknown_session", "Unknown turn.", "no_turn");
    if (row.held || client.terminalReady || client.holdGeneration !== null) return refuse("taken_over", "A person holds this child.");
    if (client.pending().length || client.questions.current) return refuse("waiting_human", "Stopping the turn now would cancel a request a person must answer.");
    if (!client.turn?.running) return { outcome: "already_ended", turn_id };
    const { promise, resolve } = Promise.withResolvers<void>();
    const off = client.onChange(() => { if (!client.turn?.running || client.agentGone) resolve(); });
    const timer = setTimeout(resolve, INTERRUPT_MS);
    try { this.options.acp.cancelTurn(row.id); await promise; }
    finally { off(); clearTimeout(timer); }
    // a turn that ended by itself meanwhile was not stopped by this cancel
    return { outcome: client.agentGone ? "exited" : client.turn?.running ? "still_working" : client.turn?.stopReason === "cancelled" ? "stopped" : "already_ended", turn_id };
  }
  async close(row: ToolChild, signal: AbortSignal): Promise<Refusal | null> {
    const child = this.child(row);
    if (!child) return refuse("unknown_session", "The child has ended.");
    if (row.held || child.client.terminalReady) return refuse("taken_over", "A person holds this session.");
    try {
      const receipt = await child.client.request("_keeper/tool_stop", {}, signal);
      if (!isRecord(receipt) || receipt.stopping !== true) return refuse("unavailable", "Keeper did not confirm stop.");
    } catch (error) {
      if (error instanceof KeeperRequestError && error.code === -32002) return refuse("taken_over", "A person holds this child.");
      throw error;
    }
    await this.options.acp.stop(row.id);
    this.turns.forget(child);
    return null;
  }
  async open({ run, kind, cwd, key, args, regranted, browser }: Launch): Promise<ToolChild | Refusal> {
    const { acp, ledger, runs } = this.options;
    const spec = acpSpec(kind, this.options.specsDir);
    const command = this.resolve(kind, spec);
    if (!command) return refuse("start_failed", "This harness has no supported ACP adapter.");
    const launch = { ...command, cwd, env: { ...command.env, ...browser?.env, OVIS_AGENT_SOCKET: this.options.address, OVIS_AGENT_TOKEN_FILE: key.tokenFile } };
    let started: { id: string } | null = null;
    try {
      const executable = spec ? undefined : harnessVersionExecutable(kind, command);
      const output = executable === undefined ? null : await acp.versionOutput(executable, launch);
      const changed = regranted();
      if (changed) { key.cancel(); return changed; }
      const version = output === null ? undefined : parseVersion(output, "reported") ?? undefined;
      const intent = { run: key.id, parent: run.self, starter: run.id, harness: kind, version, created: this.options.now(), drive: "acp" as const,
        principal: run.harness === PANE_RUN ? "pane" as const : run.harness === PEER_RUN ? "pc" as const : "agent" as const, ...(spec && { acpMode: null }) };
      if (typeof args.key === "string") runs.rememberStart(run.id, args.key, key.id);
      ledger.begin(intent);
      const child = await acp.start({ ...launch, harness: kind, ...(run.self && { parentPane: run.self }), runId: key.id, mcpServers: [this.options.tools(key.tokenFile)], askEveryTime: true });
      started = child;
      this.options.signInNeeded.delete(kind);
      const { client } = child;
      const opening = client.initialPermissions?.mode ?? NO_MODES;
      const pinned = spec ? command.setMode ?? opening : undefined;
      const wider = spec && widerAcpModes(spec, client.configOptions ?? []);
      const allowed = !wider || (command.setMode !== NO_MODES && [opening, client.sessionMode ?? NO_MODES, pinned ?? opening]
        .every(mode => allowsDelegatedMode(kind, mode, wider)));
      const modeSet = allowed && (command.setMode === undefined || await client.request("session/set_mode", { sessionId: client.session, modeId: command.setMode }, AbortSignal.timeout(5000))
        .then(() => true, (error: unknown) => {
          if (error instanceof KeeperRequestError || error instanceof KeeperDisconnected) return false;
          throw error;
        }));
      const startMode = modeSet ? delegatedMode(kind, client, pinned) : null;
      const permitted = startMode !== null && await child.client.request("_keeper/tool_check",
        { sessionId: child.client.session, expectedMode: startMode }, AbortSignal.timeout(5000)).catch((error: unknown) => {
        if (error instanceof KeeperRequestError || error instanceof KeeperDisconnected) return false;
        throw error;
      });
      if (startMode === null || permitted !== true || delegatedMode(kind, client, pinned) !== startMode) {
        key.cancel();
        await acp.stop(child.id);
        ledger.finish(key.id);
        runs.forgetFailedStart(run.id, key.id);
        return refuse("not_granted", "The child's starting permissions could not be confirmed.");
      }
      const unsupported = contentOf(args)?.unsupported(kind, child.client.promptContent);
      if (unsupported) {
        key.cancel();
        await acp.stop(child.id);
        ledger.finish(key.id);
        runs.forgetFailedStart(run.id, key.id);
        return contentRefusal(unsupported);
      }
      const row: ToolChild = { ...intent, ...(spec && { acpMode: startMode }), id: child.id, terminal: child.terminal, created: this.options.now(), held: false, turns: [] };
      ledger.children.set(child.terminal, row); ledger.save();
      this.turns.watch(child);
      ledger.finish(key.id);
      return row;
    } catch (error) {
      // a keeper that started but whose permissions were never confirmed goes, with its intent: nothing may adopt it
      if (started) {
        await acp.stop(started.id).catch(() => undefined);
        ledger.finish(key.id); runs.forgetFailedStart(run.id, key.id);
        key.cancel(); return refuse("start_failed", "The child's starting permissions could not be confirmed.");
      }
      if (error instanceof AcpStartFailed && error.agentCode === -32000) this.options.signInNeeded.add(kind);
      const live = await acp.terminals().catch(() => null);
      if (live && !live.some(t => t.state === "live" && t.labels["ovis.run"] === key.id)) {
        ledger.finish(key.id);
        if (error instanceof AcpStartFailed || error instanceof AcpUnavailable) runs.forgetFailedStart(run.id, key.id);
      }
      key.cancel(); return refuse("start_failed", "The harness did not open an ACP session.");
    }
  }
}
