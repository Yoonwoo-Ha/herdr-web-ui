import { capturePiDeliveryAnchorRetrying, type PiDeliveryAnchor } from "../agents/pi/pi-delivery.ts";
import { piTranscriptPath } from "../agents/pi/pi.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import type { PiBranchSelection } from "../../../packages/protocol/pi-ask-bridge.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { AgentInfo } from "../../../packages/protocol/runtime-api.ts";
import { HerdrError } from "../herdr/client.ts";
import type { PendingIdentity } from "../panes/pending-input.ts";

type Target = NonNullable<PendingIdentity["piSession"]>;

/**
 * The send target of the branch a running Pi's own extension confirmed in its session file, or null: a file not
 * written yet, or one whose branch the extension did not name, is no target. The file goes in as a hash, so its
 * private path stays off the wire, and the branch beside it, as one file holds every branch.
 */
export function piBinding(pane: HerdrPane, target: Target | undefined, lifetime: string | undefined): string | null {
  if (!target?.selection || !target.fileIdentity || pane.agent !== "pi") return null;
  const value = new Bun.CryptoHasher("sha256").update(JSON.stringify([target.path, target.fileIdentity])).digest("hex");
  return sessionBinding({ ...pane, agent_session: { agent: "pi", source: "ovis:pi", kind: "id", value, selection: target.selection } }, lifetime);
}

/** Start at frame admission, not in the pane's serialized lane. A cold result stays cold. */
export async function piTarget(paneId: string, onForegroundPi?: () => void, agent?: AgentInfo | null): Promise<Target | undefined> {
  const found = await piTranscriptPath(paneId, undefined, { confirmExtensionSession: true, requireBranch: true, onForegroundPi, ...(agent === undefined ? {} : { agent }) }).catch(() => null);
  if (!found) return undefined;
  return "unwritten" in found ? { path: found.unwritten.path, fileIdentity: null }
    : { path: found.path, fileIdentity: found.identity, selection: found.selection?.generation };
}

/**
 * An append can land during capture backoff or after the offset was taken, so pair the offset
 * only with a leaf that was selected on both sides of it. Another branch (a new generation) is null.
 */
export async function capturePiSelectedAnchor(paneId: string, found: { path: string; identity: string; selection?: PiBranchSelection }): Promise<PiDeliveryAnchor | null> {
  let selection = found.selection;
  for (let attempt = 0; attempt < 3; attempt++) {
    const anchor = await capturePiDeliveryAnchorRetrying(found.path);
    if (!anchor || !selection) return anchor;
    const current = await piTranscriptPath(paneId, undefined, { confirmExtensionSession: true, requireBranch: true });
    if (!current || !("path" in current) || current.path !== found.path || current.identity !== found.identity
      || current.selection?.generation !== selection.generation) return null;
    if (current.selection.leaf === selection.leaf) return { ...anchor, ...selection };
    selection = current.selection;
  }
  return null;
}

export function checkPiTarget(expected: Target, now: Target | undefined): void {
  if (now?.path !== expected.path || now.selection !== expected.selection
    || (expected.fileIdentity !== null && now.fileIdentity !== expected.fileIdentity)) {
    throw new HerdrError("pending_target_changed", "Pi changed conversations. Review the message before sending it again.");
  }
}

/** Keep the foreground evidence available while the slower branch check is still running. */
export function submittedPi(paneId: string, atArrival?: Promise<AgentInfo | null>) {
  let foreground = false, settled = false, openCode = false;
  let writer: PendingIdentity | undefined;
  const observed = () => {
    foreground = true;
    if (writer) writer.piConflict = true;
  };
  const target = atArrival ? atArrival.then(agent => {
    openCode = agent?.agent === "opencode";
    if (openCode && writer && writer.agent !== "opencode") writer.piConflict = true;
    return piTarget(paneId, observed, agent);
  }) : piTarget(paneId, observed);
  void target.then(pi => {
    if (pi) observed();
    settled = true;
  });
  return {
    target,
    watchNonPi(identity: PendingIdentity) {
      if (openCode && identity.agent !== "opencode") throw new HerdrError("pending_target_changed", "OpenCode was in front when the message was submitted.");
      if (foreground) throw new HerdrError("pending_target_changed", "Pi was in front when the message was submitted.");
      if (!settled) {
        writer = identity;
        // Finishing discovery later cannot excuse a lost foreground match between paste and Enter.
        writer.requireProgram = true;
      }
    },
  };
}
