import { realpathSync } from "node:fs";
import { isAgentAtRest } from "../../../../packages/protocol/agent-status.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { paneRead } from "../../herdr/client.ts";
import { processStartedAt, processStartIdentity as unixProcessStartIdentity } from "../../platform/process-start.ts";
import { windowsProcessStarted } from "../../platform/windows-processes.ts";
import { codexHistoryTail, defaultCodexHome, loadedRollouts, rolloutThread } from "./codex.ts";
import { codexArgsAt, isCodexInterpreter } from "../../herdr-core/codex-executable.ts";
import { footedTurnOwner } from "./codex-footed.ts";
import { certainProcessCodexHome, paneProcessStore, windowsCodexHome, arg0LockedHome, codexStoreIdentity, runningStoreServers } from "./codex-home.ts";
import { codexProcessesOf, codexProcessKey } from "./codex-processes.ts";
import { localCodexCommand } from "../../herdr-core/codex-startup.ts";
import type { CodexResumeHint } from "./codex-resume-hint.ts";
import { rolloutHeader } from "./codex-rollout-paths.ts";
import { type Candidate, completedTurnOf, footedAnswer, footedView, turnOf } from "./codex-screen-match.ts";
import { activeExchange, codexColumns, completedExchange, runningQuestion } from "./codex-display-screen.ts";
import { sharedDisplayWriters, type SharedDisplayWriters } from "./codex-display-locks.ts";
import { codexDisplayStatus, statusConfigured } from "./codex-display-status.ts";
import { loadedCodexView, type LoadedView } from "./codex-display-store.ts";
import { record } from "./codex-transcript-parser.ts";
import { tipStripped } from "./tip/codex-tip.ts";

/** Windows tells a process's start through its own handle (process-start.ts answers null there). */
export const processStartIdentity = (pid: number) => process.platform === "win32" ? windowsProcessStarted(pid) ?? null : unixProcessStartIdentity(pid);

type CodexDisplayProcess = { home: string; birth: number; pid: number };
type DisplayLaunch = { owner: CodexDisplayProcess; args: string[]; writers: SharedDisplayWriters | null };
type DisplayRollout = CodexDisplayProcess & { path: string; side?: string; view?: LoadedView; editor?: string };

export async function codexDisplayProcess(
  pane: HerdrPane, configuredHome?: string, target?: { threadId: string; hint: CodexResumeHint | null },
): Promise<(CodexDisplayProcess & { view?: LoadedView; editor?: string }) | null> {
  const launch = await displayLaunch(pane, configuredHome);
  if (!launch) return null;
  if (!launch.writers) return launch.owner;
  if (!target) return null;
  const shown = await displayRollout(pane, target.hint, launch);
  return shown?.view && rolloutThread(shown.path) === target.threadId ? shown : null;
}

async function displayLaunch(pane: HerdrPane, configuredHome?: string): Promise<DisplayLaunch | null> {
  if (pane.agent !== "codex") return null;
  try {
    const { list, key } = await codexProcessesOf(pane.pane_id);
    // Windows lists the npm launcher beside the native Codex it runs, which alone holds the store
    const native = process.platform === "win32" && list.length === 2 ? list.filter(({ argv }) => !isCodexInterpreter(argv?.[0] ?? "")) : list;
    const front = native[0];
    if (!front?.argv || native.length !== 1 || key !== codexProcessKey(list) || localCodexCommand(front.argv) !== "interactive") return null;
    const args = front.argv.slice(codexArgsAt(front.argv)!);
    const pid = front.pid;
    const birth = front.started ?? processStartIdentity(pid);
    if (birth === null) return null;
    let writers: DisplayLaunch["writers"] = null;
    let home = await certainProcessCodexHome(pid, front.argv);
    if (process.platform === "win32") home = windowsCodexHome(pid, birth, configuredHome ?? defaultCodexHome());
    if (home === null) {
      const fallback = configuredHome ?? defaultCodexHome();
      // Local 15RA only for a second home sharing all of the default store. For an ordinary
      // hidden TUI, the launch lock alone must never replace the shared daemon's writer checks.
      const ordinary = defaultCodexHome();
      const candidates = [fallback, ...((await runningStoreServers()) ?? []).flatMap(server => server.home ?? [])];
      const locked = arg0LockedHome(pid, candidates);
      const identity = locked && locked !== ordinary ? codexStoreIdentity(ordinary) : null;
      if (locked && identity && codexStoreIdentity(locked) === identity && realpathSync(locked) !== realpathSync(ordinary)) {
        home = locked;
      } else {
        const store = await paneProcessStore(front, fallback);
        if (store) {
          if (store.lockHolderBirth !== birth) return null;
          home = store.home;
        } else {
          writers = sharedDisplayWriters(fallback, pid);
          if (!writers) return null;
          home = fallback;
        }
      }
    }
    if (configuredHome && home !== configuredHome) return null;
    return processStartIdentity(pid) === birth ? { owner: { pid, home, birth }, args, writers } : null;
  } catch { return null; }
}

// A peer can display a streamed answer before saving it. Its last finished exchange
// says nothing about the pending question until that question is in the rollout.
function hasKnownTurn(candidate: Candidate): boolean {
  if (turnOf(candidate) !== true) return completedTurnOf(candidate) !== null;
  return !!runningQuestion(candidate);
}

/** Codex can leave a parent named in OSC 7577 during /side. The hint can veto a mismatch
 * but can never break a tie between loaded conversations or grant an action. */
export async function codexDisplayRollout(pane: HerdrPane, hint: CodexResumeHint | null, configuredHome?: string): Promise<DisplayRollout | null> {
  const launch = await displayLaunch(pane, configuredHome);
  return launch && displayRollout(pane, hint, launch);
}

async function displayRollout(pane: HerdrPane, hint: CodexResumeHint | null, launch: DisplayLaunch): Promise<DisplayRollout | null> {
  if (!isAgentAtRest(pane.agent_status) && pane.agent_status !== "working") return null;
  const { owner, args, writers } = launch;
  const { pid, birth, home } = owner;
  try {
    if (hint) {
      const started = processStartedAt(pid);
      if (pid !== hint.pid || started === null || hint.time < Math.floor(started / 1000) || hint.time > Math.floor(Date.now() / 1000)) return null;
    }
    const screen = await paneRead({ paneId: pane.pane_id, source: "detection", timeoutMs: 2000 });
    if (screen.truncated) return null;
    const rows = pane.scroll?.viewport_rows ?? pane.grid?.rows;
    const live = rows ? screen.text.replace(/\r?\n$/, "").split("\n").slice(-rows).join("\n") : screen.text;
    const columns = codexColumns(live);
    const status = codexDisplayStatus(live, columns, pane.grid?.cols);
    if (status !== undefined) {
      if (!status || !statusConfigured(home, args, status)) return null;
      const view = await loadedCodexView(home, { status, pane, hint: hint?.threadId, writers }, pid);
      if (!view || processStartIdentity(pid) !== birth) return null;
      if (writers) {
        const current = sharedDisplayWriters(home, pid);
        if (!current || current.requireName && !writers.requireName) return null;
        if (current.births.get(view.writer) !== writers.births.get(view.writer)) return null;
      }
      return { ...owner, path: view.path, view, editor: columns ? columns[columns.focus] : live };
    }
    if (writers) return null;
    if (!columns && /│|Side from main thread|Ask a follow-up question/.test(live)) return null;
    const loaded = await loadedRollouts(home, "display");
    if (!loaded?.size) return null;
    const candidates = [...loaded.keys()].map(path => ({ path, text: codexHistoryTail(path, 1024 * 1024, home) }));
    if (!candidates.every(hasKnownTurn)) return null;
    const main = columns?.main ?? live;
    const working = pane.agent_status === "working";
    const candidate = working && columns?.focus !== "side" ? activeExchange(main, candidates) : completedExchange(main, candidates);
    if (!candidate) return null;
    const { path } = candidate;
    if (!working && !columns) {
      const shown = footedAnswer(footedView(tipStripped(main, candidates) ?? main));
      const turn = shown && footedTurnOwner(shown, candidates, [], null);
      if (!turn || turn.path !== path || turn.askedElsewhere(true)) return null;
    }
    const thread = loaded.get(path)!;
    const id = rolloutThread(path);
    if (!thread.offered || thread.child || !id || hint && hint.threadId !== id || rolloutHeader(path)?.id !== id) return null;
    if (columns?.focus === "side") {
      const child = working ? activeExchange(columns.side, candidates) : completedExchange(columns.side, candidates);
      if (!child || child.path === path || loaded.get(child.path)?.child) return null;
      const side = rolloutThread(child.path);
      const header = rolloutHeader(child.path);
      if (!side || header?.id !== side || header.thread_source !== "tui_side_chat"
        || header.forked_from_id !== id || record(header.history_base).thread_id !== id
        || loaded.get(child.path)?.segments.at(-2)?.path !== path) return null;
      return processStartIdentity(pid) === birth ? { ...owner, path: child.path, side } : null;
    }
    return processStartIdentity(pid) === birth ? { path, ...owner } : null;
  } catch { return null; }
}
