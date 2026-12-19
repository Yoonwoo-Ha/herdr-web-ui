import { DELEGATION_ENDED } from "../../../packages/protocol/delegation.ts";
import type { TaskAssignRequest } from "../../../packages/protocol/native-task.ts";
import { agentOf, NativeTaskError, pinTarget } from "../core/index.ts";
import { coreConnection, hcMachine, heldCoreEndpoint } from "../herdr-core/runtime.ts";
import { agyFirstTask } from "../panes/agy-selection.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { BorrowCleanupError, runBorrowedTask, type BorrowSelection } from "../services/fap/borrowed-worker.ts";
import { nativeEnabled } from "../services/fap/native-sdk.ts";
import { backgroundAccess } from "./background-tasks.ts";
import type { RouteRequest } from "./route-request.ts";

export function canBorrow(route: RouteRequest): boolean {
  return nativeEnabled() && backgroundAccess(route) && capabilities().spawner === "core" && !hcMachine() && !!heldCoreEndpoint();
}

/** The SDK owns one turn. Only Ovis can commit the exact assignment to its pinned Chat target. */
export async function borrowedAssignment(route: RouteRequest, input: TaskAssignRequest, id: string, text: string,
  from: string, workspace: string, current: () => boolean) {
  const { nativeTasks: tasks, passiveSnapshot, delegations } = route.ctx.services.core;
  const endpoint = heldCoreEndpoint();
  const { agent, target, to } = input;
  const live = () => current() && endpoint !== null && endpoint === heldCoreEndpoint() && canBorrow(route);
  const fail = () => new NativeTaskError("task_target_changed", "Check the original terminal before assigning this task.");
  let confirmed = target;
  const inspect = async () => {
    if (!live() || agent === "pi") return;
    const roster = await passiveSnapshot();
    const pane = roster.panes.find(row => row.pane_id === to && row.workspace_id === workspace);
    const parent = roster.panes.find(row => row.terminal_id === from && row.workspace_id === workspace);
    if (!parent || !pane?.terminal_id || parent.terminal_id === pane.terminal_id || pane.agent !== agent || !live()) return;
    const hc = coreConnection();
    const [worker, terminal, hello] = await Promise.all([pinTarget(roster, to),
      hc.call("terminal.get", { terminal: pane.terminal_id }, 3000), hc.hello()]);
    if (!worker || worker.pin.terminal !== terminal.address || worker.agent !== agent
      || terminal.address !== pane.terminal_id || !live()) return;
    // After the first send, agy may replace its empty visit with a saved ledger.
    // Only the original task's exact first request can prove that transition.
    const binding = worker.pin.binding;
    if (binding !== confirmed) {
      if (agent !== "agy" || confirmed !== target || !roster.herdr_lifetime || !tasks.get(id).delegationId) return;
      const proof = tasks.needsFirstRequest(id, binding)
        ? await agyFirstTask(pane, roster.herdr_lifetime, binding).catch(() => null) : null;
      if (!live() || !tasks.matchesTarget(id, to, binding, proof)) return;
      confirmed = binding;
    }
    const selection: BorrowSelection = { conversation: target, terminal, core_id: hello.core.id, harness: agent };
    return { selection, worker, parent, roster };
  };
  try {
    await runBorrowedTask(id, text, {
      inspect: async () => (await inspect())?.selection,
      async dispatch({ signal, terminal, thread }) {
        const checked = await inspect();
        if (!checked || signal.aborted || !live() || !tasks.isOpening(id)) throw fail();
        const { worker, parent, roster, selection } = checked;
        const seen = selection.terminal;
        if (seen.address !== terminal.address || seen.pid !== terminal.pid || seen.created_ms !== terminal.created_ms
          || seen.identity !== terminal.identity || seen.foreground?.pid !== terminal.foreground?.pid
          || !["idle", "done"].includes(worker.status)
          || delegations.list(to).some(d => d.to === to && !DELEGATION_ENDED.has(d.state))) throw fail();
        const made = delegations.delegate({ pane: parent.pane_id, terminal: from, grant: route.permissions.terminalGrant(false) },
          to, text, id, ["borrow", id], { from: agentOf(roster, parent.pane_id), to: agent, status: worker.status, taskId: id }, worker.pin);
        tasks.attach(id, target, made.delegation, text, thread);
        const cancel = () => delegations.cancel(made.delegation.id, undefined, false).catch(() => undefined);
        const abort = () => { void cancel(); };
        signal.addEventListener("abort", abort, { once: true });
        try {
          await made.sent;
          const task = await tasks.wait(id, signal, true);
          if (signal.aborted || !live() || task.report?.outcome !== "completed") throw fail();
          return task.report.summary;
        } finally {
          signal.removeEventListener("abort", abort);
          if (signal.aborted) await cancel();
        }
      },
    });
  } catch (error) {
    if (error instanceof BorrowCleanupError) throw new NativeTaskError("borrow_unconfirmed", "Check the terminal before sending again.");
    if (!tasks.opening(id, { state: "needs_terminal", reason: "borrow_unconfirmed" }) && tasks.get(id).state !== "cancelled") throw fail();
  }
}
