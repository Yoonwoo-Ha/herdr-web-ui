import { piTranscriptPath } from "../agents/pi/pi.ts";
import { HerdrError } from "../herdr/client.ts";
import type { PendingIdentity } from "../panes/pending-input.ts";

type Target = NonNullable<PendingIdentity["piSession"]>;

/** Start at frame admission, not in the pane's serialized lane. A cold result stays cold. */
export async function piTarget(paneId: string): Promise<Target | undefined> {
  const found = await piTranscriptPath(paneId, undefined, { confirmExtensionSession: true, requireBranch: true }).catch(() => null);
  if (!found) return undefined;
  return "unwritten" in found ? { path: found.unwritten.path, fileIdentity: null }
    : { path: found.path, fileIdentity: found.identity, selection: found.selection?.generation };
}

export function checkPiTarget(expected: Target, now: Target | undefined): void {
  if (now?.path !== expected.path || now.selection !== expected.selection
    || (expected.fileIdentity !== null && now.fileIdentity !== expected.fileIdentity)) {
    throw new HerdrError("pending_target_changed", "Pi changed conversations. Review the message before sending it again.");
  }
}
