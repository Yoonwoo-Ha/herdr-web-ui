import { isAgentAtRest } from "../../../../packages/protocol/agent-status.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { paneRead } from "../../herdr/client.ts";
import { processStartedAt, processStartIdentity as unixProcessStartIdentity } from "../../platform/process-start.ts";
import { windowsProcessStarted } from "../../platform/windows-processes.ts";
import { codexHistoryTail, defaultCodexHome, loadedRollouts, rolloutThread } from "./codex.ts";
import { codexArgsAt, isCodexInterpreter } from "../../herdr-core/codex-executable.ts";
import { footedTurnOwner } from "./codex-footed.ts";
import { certainProcessCodexHome, paneProcessStore, windowsCodexHome } from "./codex-home.ts";
import { codexProcessesOf, codexProcessKey } from "./codex-processes.ts";
import { localCodexCommand } from "../../herdr-core/codex-startup.ts";
import type { CodexResumeHint } from "./codex-resume-hint.ts";
import { rolloutHeader } from "./codex-rollout-paths.ts";
import { type Candidate, completedTurnOf, footedAnswer, footedView, turnOf } from "./codex-screen-match.ts";
import { activeExchange, codexColumns, completedExchange, runningQuestion } from "./codex-display-screen.ts";
import { sharedDisplayWriters, type SharedDisplayWriters } from "./codex-display-locks.ts";
import { codexDisplayStatus, statusConfigured } from "./codex-display-status.ts";
import { loadedCodexView, type LoadedView } from "./codex-display-store.ts";
import { record, string } from "./codex-transcript-parser.ts";
import { tipStripped } from "./tip/codex-tip.ts";

/** Windows tells a process's start through its own handle (process-start.ts answers null there). */
const processStartIdentity = (pid: number) => process.platform === "win32" ? windowsProcessStarted(pid) ?? null : unixProcessStartIdentity(pid);

const INPUT_BOX = /(?:^|│ *)[›»]/m;
const REDRAW_MS = 30;
const LOCK_GAP_MS = 30;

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
    if (process.platform === "win32") home = await windowsCodexHome(pid, birth, configuredHome ?? defaultCodexHome());
    if (home === null) {
      const fallback = configuredHome ?? defaultCodexHome();
      // Codex lets go of each of its database locks now and then, for a few milliseconds: a look between proves nothing
      // (#6973). The time counts from the end of the first look, so a slow PC looks again too
      for (let regained = Infinity; home === null;) {
        const store = await paneProcessStore(front, fallback);
        if (store && store.lockHolderBirth !== birth) return null;
        writers = store ? null : sharedDisplayWriters(fallback, pid);
        if (store || writers) home = store?.home ?? fallback;
        else if (process.platform !== "linux" || Date.now() >= regained) return null;
        else {
          regained = Math.min(regained, Date.now() + LOCK_GAP_MS);
          await Bun.sleep(10);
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
  return launch && (await displayRollout(pane, hint, launch) ?? null);
}

/** Only the configured thread identity. Undefined means this launch has no
 * identity provider, null means it cannot safely identify the current view. */
export async function codexThreadView(pane: HerdrPane, hint: CodexResumeHint | null) {
  const launch = await displayLaunch(pane);
  return launch && displayRollout(pane, hint, launch, true);
}

async function displayRollout(pane: HerdrPane, hint: CodexResumeHint | null, launch: DisplayLaunch, identityOnly = false): Promise<DisplayRollout | null | undefined> {
  // A dialog can hide the status line, so nothing shown then names the thread. Whether
  // this launch has an identity at all can still be told, once no line is on screen.
  const readable = isAgentAtRest(pane.agent_status) || pane.agent_status === "working";
  if (!readable && !identityOnly) return null;
  const { owner, args, writers } = launch;
  const { pid, birth, home } = owner;
  try {
    if (hint) {
      const started = processStartedAt(pid);
      if (pid !== hint.pid || started === null || hint.time < Math.floor(started / 1000) || hint.time > Math.floor(Date.now() / 1000)) return null;
    }
    const rows = pane.scroll?.viewport_rows ?? pane.grid?.rows;
    const look = async () => {
      const { text, truncated } = await paneRead({ paneId: pane.pane_id, source: "detection", timeoutMs: 2000 });
      return truncated ? null : rows ? text.replace(/\r?\n$/, "").split("\n").slice(-rows).join("\n") : text;
    };
    const boxless = (screen: string) => !INPUT_BOX.test(screen.trimEnd().split("\n").slice(-8).join("\n"));
    let live = await look();
    // Without its alternate screen, Codex at work clears its input box and draws it again below the lines it adds. A
    // look between the two shows no conversation at all, for a few milliseconds (#6973)
    for (const drawn = Date.now() + REDRAW_MS; live !== null && pane.agent_status === "working" && boxless(live) && Date.now() < drawn;) {
      await Bun.sleep(10);
      live = await look();
    }
    if (live === null) return null;
    const columns = codexColumns(live);
    const status = codexDisplayStatus(live, columns, pane.grid?.cols);
    if (status !== undefined) {
      if (!readable || !status || !statusConfigured(home, args, status)) return null;
      const view = await loadedCodexView(home, { status, pane, hint: hint?.threadId, writers }, pid);
      if (!view || processStartIdentity(pid) !== birth) return null;
      if (writers) {
        const current = sharedDisplayWriters(home, pid);
        if (!current || current.requireName && !writers.requireName) return null;
        if (current.births.get(view.writer) !== writers.births.get(view.writer)) return null;
      }
      return { ...owner, path: view.path, view, editor: columns ? columns.focus === "side" ? columns.side : columns.main : live };
    }
    if (identityOnly) return statusConfigured(home, args) ? null : undefined;
    if (writers) return null;
    if (!columns && /│|Side from main thread|Ask a follow-up question/.test(live)) return null;
    const loaded = await loadedRollouts(home, "display");
    if (!loaded?.size) return null;
    const candidates = [...loaded.keys()].map(path => ({ path, text: codexHistoryTail(path, 1024 * 1024, home) }));
    if (!candidates.every(hasKnownTurn)) return null;
    const working = pane.agent_status === "working";
    /** The side chat the side's own rows show, opened from the thread `from`, where the screen shows that one too. */
    const sideShown = (screen: string, from?: string) => {
      const child = working ? activeExchange(screen, candidates) : completedExchange(screen, candidates);
      const side = child && rolloutThread(child.path), header = child && rolloutHeader(child.path);
      const parent = string(header?.forked_from_id), path = child && loaded.get(child.path)?.segments.at(-2)?.path;
      if (!child || !path || child.path === path || loaded.get(child.path)?.child || !side || header?.id !== side
        || header.thread_source !== "tui_side_chat" || record(header.history_base).thread_id !== parent || from !== undefined && from !== path) return null;
      const thread = loaded.get(path);
      return thread?.offered && !thread.child && rolloutThread(path) === parent && rolloutHeader(path)?.id === parent
        && (!hint || hint.threadId === parent) ? { path: child.path, side } : null;
    };
    if (columns?.main === null) {
      const shown = sideShown(columns.side);
      return shown && processStartIdentity(pid) === birth ? { ...owner, ...shown } : null;
    }
    const main = columns?.main ?? live;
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
      const shown = sideShown(columns.side, path);
      return shown && processStartIdentity(pid) === birth ? { ...owner, ...shown } : null;
    }
    return processStartIdentity(pid) === birth ? { path, ...owner } : null;
  } catch { return null; }
}
