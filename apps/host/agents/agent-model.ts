import { createHmac, randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { agentSessionKey, samePaneSession } from "../../../packages/protocol/live-session.ts";
import type { PaneModelVia } from "../../../packages/protocol/pane-model.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { servedConnection, type Connection } from "../approvals/codex.ts";
import { paneGet } from "../herdr/client.ts";
import { codexDisagrees, codexSelectionCurrent } from "./codex/codex-send.ts";
import { AGENT_CHANGED, ModelChangeFailed, ModelChangeUnconfirmed, type ModelControl, type MayWrite } from "./common/model-control.ts";
import { bridgeState, piForegroundBridge, type PiForegroundBridge } from "./pi/pi.ts";

/** The pane supplies the write gate and transports that depend on its terminal and transcript. */
export interface ModelHost {
  live(channel: LiveControl): ModelControl;
  omoSocket(pane: HerdrPane): Promise<string | null>;
  omo(socket: string, mayWrite: MayWrite, bind: (id: string | null, path: string | null) => string): ModelControl;
  pi(paneId: string, front: () => Promise<PiForegroundBridge | null>, changeMs: number | undefined, mayWrite: MayWrite): ModelControl;
  claude(): Promise<ModelControl | null>;
  agy(): Promise<ModelControl | null>;
}

/**
 * What a live control was resolved for: `holds` asks again whether the pane still shows it (its terminal, and the
 * thread, socket or process of its channel), and `lost` is what the user reads when it no longer does.
 */
interface Binding {
  readonly token: string;
  connected(): boolean;
  holds(): Promise<boolean>;
  readonly lost: string;
}

/** A control whose requests go as data on a channel of the agent's own, each asking `mayWrite` right before it goes. */
export interface LiveControl {
  readonly binding: Binding;
  control(mayWrite: MayWrite): ModelControl;
}

const codexWords: Record<"refused" | "unsent" | "unknown", string> = {
  refused: "Codex refused the change",
  unsent: "Codex shows another conversation in this pane now; change the model in its terminal",
  unknown: "Codex did not answer the change; check its terminal",
};

const bindingKey = randomBytes(32);
const launches = new WeakMap<Connection, string>();

export function modelBinding(pane: HerdrPane, via: PaneModelVia, ...channel: (string | number | null)[]): string {
  const identity = [pane.pane_id, pane.terminal_id, pane.agent, agentSessionKey(pane.agent_session), via, ...channel];
  return createHmac("sha256", bindingKey).update(JSON.stringify(identity)).digest("base64url");
}

/**
 * The file a socket path names now (device, inode and its change time to the nanosecond): a listener made again at the
 * same path is another file, even where the file system gives it the inode number just freed.
 */
const socketFile = (path: string): string | null => {
  try { const { dev, ino, ctimeNs } = statSync(path, { bigint: true }); return `${dev}:${ino}:${ctimeNs}`; } catch { return null; }
};

/**
 * A Codex on the server Ovis started for it, bound to Ovis's connection to that server and the thread the pane shows
 * now: a launch that took the pane's place since, even one resuming the same thread, is another connection.
 */
export function codexModel(pane: HerdrPane, host: ModelHost): ModelControl | null {
  const connection = servedConnection(pane.pane_id);
  const threadId = connection?.status()?.threadId;
  if (connection === null || threadId === undefined || codexDisagrees(pane, threadId)) return null;
  const launch = launches.get(connection) ?? crypto.randomUUID();
  launches.set(connection, launch);
  const connected = () => !connection.closed && servedConnection(pane.pane_id) === connection
    && connection.status()?.threadId === threadId && codexSelectionCurrent(pane);
  const binding: Binding = {
    token: modelBinding(pane, "codex", launch, threadId),
    connected,
    holds: async () => samePaneSession(pane, await paneGet(pane.pane_id).catch(() => null)) && connected(),
    lost: codexWords.unsent,
  };
  return host.live({
    binding,
    control: (mayWrite) => ({
      read: refresh => connection.modelState(refresh),
      change: async (change) => {
        const answer = await connection.changeSettings(threadId, change, mayWrite);
        if (answer === "unknown") throw new ModelChangeUnconfirmed(codexWords.unknown);
        if (answer !== "applied") throw new ModelChangeFailed(codexWords[answer]);
      },
    }),
  });
}

/** Where herdr names no pi session, the extension's session file identifies it. */
async function piExtensionSession(bridge: PiForegroundBridge): Promise<string | null> {
  const state = await bridgeState(bridge.socket);
  return state?.pid === bridge.pid && typeof state.sessionFile === "string" && state.sessionFile !== "" ? state.sessionFile : null;
}

export async function socketModel(pane: HerdrPane, host: ModelHost): Promise<ModelControl | null> {
  const socket = await host.omoSocket(pane);
  if (socket !== null) {
    const file = socketFile(socket);
    if (file === null) return null;
    const connected = () => socketFile(socket) === file;
    const token = modelBinding(pane, "omo", socket, file);
    // OmO can resume a different session on the same listener. Its get_state names that session when available.
    return host.live({
      binding: { token, connected, holds: async () => await host.omoSocket(pane) === socket && connected(), lost: AGENT_CHANGED },
      control: (mayWrite) => host.omo(socket, mayWrite, (id, path) => modelBinding(pane, "omo", socket, file, id, path)),
    });
  }
  if (pane.agent !== "pi") return null;
  const bridge = await piForegroundBridge(pane.pane_id);
  if (bridge === null) return null;
  const file = socketFile(bridge.socket);
  if (file === null) return null;
  const session = pane.agent_session == null ? await piExtensionSession(bridge) : null;
  if (pane.agent_session == null && session === null) return null;
  const connected = () => socketFile(bridge.socket) === file;
  const holds = async () => samePaneSession(pane, await paneGet(pane.pane_id).catch(() => null))
    && (session === null || await piExtensionSession(bridge) === session) && connected();
  const front = async () => {
    const now = await piForegroundBridge(pane.pane_id);
    return now?.pid === bridge.pid && now.socket === bridge.socket && await holds() ? now : null;
  };
  return host.live({
    binding: { token: modelBinding(pane, "pi", bridge.pid, bridge.socket, file, session), connected, holds, lost: AGENT_CHANGED },
    control: (mayWrite) => host.pi(pane.pane_id, front, undefined, mayWrite),
  });
}
