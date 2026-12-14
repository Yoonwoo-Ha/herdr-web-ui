import { piTranscriptPath } from "../agents/pi/pi.ts";
import { HerdrError } from "../herdr/client.ts";
import type { PendingIdentity } from "../panes/pending-input.ts";

type Target = NonNullable<PendingIdentity["piSession"]>;

/** Start at frame admission, not in the pane's serialized lane. A cold result stays cold. */
export async function piTarget(paneId: string, onForegroundPi?: () => void): Promise<Target | undefined> {
  const found = await piTranscriptPath(paneId, undefined, { confirmExtensionSession: true, requireBranch: true, onForegroundPi }).catch(() => null);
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

/** Keep the foreground evidence available while the slower branch check is still running. */
export function submittedPi(paneId: string) {
  let foreground = false, settled = false;
  let writer: PendingIdentity | undefined;
  const observed = () => {
    foreground = true;
    if (writer) writer.piConflict = true;
  };
  const target = piTarget(paneId, observed);
  void target.then(pi => {
    if (pi) observed();
    settled = true;
  });
  return {
    target,
    watchNonPi(identity: PendingIdentity) {
      if (foreground) throw new HerdrError("pending_target_changed", "Pi was in front when the message was submitted.");
      if (!settled) {
        writer = identity;
        // Finishing discovery later cannot excuse a lost foreground match between paste and Enter.
        writer.requireProgram = true;
      }
    },
  };
}
