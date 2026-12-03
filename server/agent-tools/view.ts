import type { AcpChildren } from "../acp/children.ts";
import type { AgentDetector } from "../agent-catalog-detect.ts";
import { agentCatalogFor } from "../agent-catalog-routes.ts";
import { catalogPlatform } from "../../shared/agent-catalog.ts";
import { answer, refuse } from "../../shared/harness-tool.ts";
import { paneConversation } from "../conversation.ts";
import { paneRead, sessionSnapshot } from "../herdr/client.ts";
import { coreConnection } from "../herdr-core/runtime.ts";
import type { Machine } from "../../shared/machines.ts";
import { readPrompt, readRequestCard } from "../prompt.ts";
import { acpCard, acpCardKinds, acpPrompt } from "../approvals/acp.ts";
import { childTier, harnessCapabilities, harnessForks, harnessPresets, harnessTier, terminalTier } from "./harnesses.ts";
import { childState, ChildTurns, untrusted } from "./turns.ts";
import type { Ledger } from "./ledger.ts";
import type { NativeFapDriver } from "./drivers/fap.ts";
import { findProgram } from "./drivers/fap-process.ts";
import { cardRequest } from "./fap-requests.ts";
import { loadFapSpecs } from "./fap-specs.ts";

export interface ViewOptions {
  readonly detector?: AgentDetector;
  readonly machines?: () => readonly Machine[];
  readonly hasHook?: (kind: string) => boolean;
  readonly specsDir?: string;
  /** whether the pane's TUI runs on its own server Ovis is connected to (its description's `sdk`): such a session is tier A */
  readonly servedBy?: (paneId: string, kind: string) => boolean;
}
const eligible = (pane: { pane_id: string; agent?: string | null }) => !!pane.agent && !pane.pane_id.includes("/");
export class HarnessView {
  readonly signInNeeded = new Set<string>();
  constructor(private readonly options: ViewOptions, private readonly acp: AcpChildren, private readonly ledger: Ledger, private readonly native: NativeFapDriver) {}
  /** Device reads use the same cards as Ovis, not a terminal status guessed into a card. */
  async cards(session: string, signal: AbortSignal) {
    const trust = (text: string) => untrusted(session, text);
    const child = this.acp.forPane(session);
    if (child) {
      if (!child.client.connected || child.client.status !== "blocked") return [];
      const pending = child.client.pending();
      if (pending.length) return pending.map(approval => cardRequest(acpCard(child.harness, approval), trust, acpCardKinds(approval))).filter(request => request !== null);
      const card = acpPrompt(child);
      const request = card && cardRequest(card, trust);
      return request ? [request] : [];
    }
    if (this.ledger.children.get(session)?.native) return [];
    const card = await readRequestCard(session, signal).catch(() => null);
    const request = card && cardRequest(card, trust, card.agent === "cmd" && card.kind === "approval" ? ["allow_once", "reject_once"] : []);
    return request ? [request] : [];
  }
  async query(verb: string, args: Record<string, unknown>, turns: ChildTurns, reader: string) {
    switch (verb) {
      case "machines": return answer("machines", { machines: (this.options.machines?.() ?? []).map(m => ({ id: m.id, name: m.name, online: m.state === "connected", versions: {}, reach: m.kind === "local" ? "local" : m.kind === "hc" ? "hc-via" : m.kind === "ssh" ? "hc-ssh" : m.kind })) });
      case "harnesses": {
        if (!this.options.detector) return refuse("unavailable", "No harness catalog.");
        const { agents } = await agentCatalogFor(catalogPlatform(process.platform), this.options.detector);
        const attached = loadFapSpecs(this.options.specsDir);
        return answer("harnesses", { harnesses: agents.map(agent => ({ kind: agent.id, installed: agent.state.installed, version: agent.state.version,
          signed_in: this.signInNeeded.has(agent.id) ? false : null, capabilities: harnessCapabilities(agent.id, this.options.hasHook?.(agent.id) ?? false, agent.state.version ?? null),
          tier: agent.state.installed === true ? harnessTier(agent.id, agent.state.version ?? null) : null, fork: harnessForks(agent.id), presets: harnessPresets(agent.id) })).concat(attached.specs.map(spec => {
            const external = { label: spec.label, usage: spec.usage ?? "none", ...(spec.default_model && { default_model: spec.default_model }) };
            if (spec.wire === "acp") {
              const capabilities = harnessCapabilities(spec.id, false, null, spec);
              const installed = capabilities.drive.includes("acp");
              return { kind: spec.id, installed, version: null, signed_in: this.signInNeeded.has(spec.id) ? false : null,
                tier: installed ? childTier(spec.id, "acp", null) : null, fork: false, presets: harnessPresets(spec.id), capabilities, external };
            }
            const installed = findProgram(spec.command[0]) !== null;
            // an agent that speaks FAP enforces its preset itself, so it takes all four
            return { kind: spec.id, installed, version: null, signed_in: null, tier: installed ? "A" : null, fork: false, presets: ["full-access", "auto", "accept-edits", "read-only"],
              capabilities: { level: "structured", drive: ["fap"], acp_protocol: null, transcript: "none", approvals: [], turn_end: "strong", turn_end_from: ["fap"], model_switch: "launch",
                resume: spec.resume === true, images: false, slash_commands: false, subagents: false, tool_delivery: [], browser_tool: false, memory_tool: false },
              fap: { ...external, steer: spec.steer === true } };
          })), rejected: attached.rejected });
      }
      case "ls": {
        const { panes } = await sessionSnapshot();
        const native = await Promise.all([...this.ledger.children.values()].filter(row => row.native).map(async row => ({ ...this.native.ref(row), state: await this.native.state(row) })));
        return answer("sessions", { sessions: [...native, ...panes.filter(eligible).map(p => {
          const child = this.acp.forPane(p.pane_id), row = this.ledger.children.get(p.pane_id);
          const own = !!row && (row.drive === "terminal" || row.id === child?.id);
          return { address: p.pane_id, uid: own ? row.id : child?.id ?? null, drive: child ? "acp" : "terminal", tier: child ? childTier(p.agent ?? "", "acp", own ? row?.version ?? null : null) : this.options.servedBy?.(p.pane_id, p.agent ?? "") ? "A" : terminalTier(p.agent ?? ""), real_tui: child ? "handoff" : "attached",
            owner: own ? "agent" : null, place: { workspace_id: p.workspace_id, tab_id: p.tab_id }, harness: p.agent, machine: "local", parent: panes.some(parent => parent.pane_id === p.parent_pane_id) ? p.parent_pane_id : null, agent_session_id: child?.client.session ?? p.agent_session?.value ?? null,
            ...(own && row?.version && { version: row.version }),
            started_by: own ? "agent" : "human", state: child ? childState(child, row) : { state: p.agent_status === "blocked" ? "waiting_human" : p.agent_status, turn: null } };
        })] });
      }
      default: return this.read(args, turns, reader);
    }
  }
  private async read(args: Record<string, unknown>, turns: ChildTurns, reader: string) {
    const session = String(args.session);
    if (session.includes("/")) return refuse("unknown_session", "Only sessions on this PC can be read.");
    const child = this.acp.forPane(session), row = this.ledger.children.get(session);
    if (row?.native) {
      if (args.what === "state") return answer("state", { session, state: await this.native.state(row) });
      if (args.what === "result") return row.starter === reader ? this.native.result(row, args.turn) : refuse("not_owner", "Not your child.");
      return refuse("unsupported", "A native FAP thread provides a result, not a terminal or pane transcript.");
    }
    const target = child ? null : (await sessionSnapshot()).panes.find(p => p.pane_id === session && eligible(p));
    if (!child && !target) return refuse("unknown_session", "No eligible agent in this pane.");
    let uncertain = false;
    const observe = () => { uncertain ||= this.acp.forPane(session) !== child || child?.client.status === "unknown"; };
    const off = child?.client.onChange(observe);
    try {
    observe();
    if (uncertain) return refuse("taken_over", "ACP does not own this conversation.");
    const state = async () => {
      if (child) return childState(child, row, row?.id === child.id && row.starter === reader);
      const read = await readPrompt(session);
      if (!eligible(read.pane) || read.pane.terminal_id !== target?.terminal_id || read.pane.agent !== target?.agent) throw new Error("Agent session changed.");
      if (read.stale || read.inputUnverified) throw new Error("Session changed.");
      return { state: read.prompt || read.status === "blocked" ? "waiting_human" : read.status, turn: null };
    };
    const before = await state();
    const stateOnly = (s: typeof before) => answer("state", { session, state: s });
    if (args.what === "state" || before.state === "waiting_human" || before.state === "waiting_parent" || child && !child.client.connected) return stateOnly(before);
    if ((child || args.what === "result") && before.state === "working") return stateOnly(before);
    if (args.what === "result" && child && row) return turns.result(child, row, undefined, row.id === child.id && row.starter === reader);
    let output: object;
    if (args.what === "screen") {
      const screen = await paneRead({ paneId: session, source: "visible", format: "text" });
      const { cols, rows } = await coreConnection().call("terminal.get", { terminal: session });
      output = answer("screen", { session, text: untrusted(session, screen.text), cols, rows });
    } else {
      const page = { prompts: 1, ...(typeof args.cursor === "string" ? { before: args.cursor } : {}) };
      const history = child ? await child.client.history.page(page) : await paneConversation(session, undefined, page);
      const items = history.turns.flatMap(t => t.parts.flatMap(p => {
        if (p.kind === "tool") return [{ type: p.name === "plan" ? "plan" : "tool_call", text: untrusted(session, p.name === "plan" ? p.input : p.summary) }];
        return p.kind === "text" || p.kind === "thinking" ? [{
          type: p.kind === "thinking" ? "agent_thought_chunk" : t.role === "user" ? "user_message_chunk" : "agent_message_chunk", text: untrusted(session, p.text),
        }] : [];
      }));
      output = args.what === "result" ? answer("result", { session, final_message: before.state === "done" ? items.reverse().find(item => item.type === "agent_message_chunk")?.text ?? null : null,
        end_from: "reader", answer_from: "reader", turn_end: "weak", fidelity: "derived", stop_reason: "unknown", usage: null, error: null, model: null, turn_id: null }) : answer("transcript", { session, items, next: history.cursor ?? null });
    }
    const after = await state();
    observe();
    if (uncertain) return refuse("taken_over", "ACP ownership changed during the read.");
    return after.state === "waiting_human" || after.state === "waiting_parent" || (child || args.what === "result") && after.state === "working" || child && !child.client.connected ? stateOnly(after) : output;
    } finally { off?.(); }
  }
}
