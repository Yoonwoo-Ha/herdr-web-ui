/** herdr's calls answered from hc, one request at a time: the answers core-wire.ts serves under herdr's address. */
import { existsSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { linuxCodexStartup } from "./codex-startup.ts";
import { descendantProcesses, windowsProcessTable } from "../platform/windows-processes.ts";
import { jobProcessesBelow, linuxForegroundJob } from "../platform/foreground-job.ts";
import { PAINT_END } from "./attach-session.ts";
import { encodeChord, type KeyboardModes } from "./key-encoding.ts";
import { KeyModeTracker } from "./key-modes.ts";
import { type HcConnection, HcError, HcReplyError } from "../../../packages/hc/connection.ts";
import { foreignLayout, OVIS_LAYOUT_DOC, type PaneDirection } from "../../../packages/hc/layout-doc.ts";
import { AGENT_LABELS, isCmdProcess, isHermesInstalledLauncher, SHELL_AGENT_KINDS } from "../../../packages/hc/agent-identity.ts";
import { AGENT_INPUT_DRAFT_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
import { isRecord } from "../../../packages/hc/record.ts";
import { agentInfoOf, agyPlanReview, coreHost, effectiveStatus, type FirstTurn, type SessionOf, type HcTerminal, hcKeyName, HERDR_PROTOCOL, keyBytes, LAYOUT_DOC, onOtherMachine, OTHER_WORKSPACE_ID, paneOf as buildPane, processInfoOf, runsCommandString, SPACE_LABEL, TAB_LABEL, terminalPlatform, WORKSPACE_NAME_LABEL } from "../../../packages/hc/snapshot.ts";
import { AdapterError } from "../../../packages/hc/errors.ts";
import { decided, type HandOff, handOverAs, handOverHeld, HerdrError, UNNAMED } from "../herdr/channel.ts";
import { layoutCalls, LayoutStore, moveBesideEdit, newLayoutId, ownsLayout, ratioEdit, readCore, RESIZE_STEP, resizeEdit, swapEdit, zoomEdit } from "../../../packages/hc/layout-ops.ts";
import { ownTerminals } from "../../../packages/hc/own-terminals.ts";
import { checkoutFactsOf, checkoutHolding, defaultCheckoutPath, factsOf, git, gitDirIdentity, invalidateRepositoryCache, labeledWorktree, readGitDir, realPath, type Checkout, type Repository, repositoryOf, type RepositoryReads, WORKTREE_LABEL, WorktreeError, worktreeFolder, worktreeLabel } from "../../../packages/hc/worktrees.ts";
import type { PaneInfo, PaneProcessInfo, SessionSnapshot, WorkspaceWorktreeInfo } from "../../../packages/protocol/runtime-api.ts";
import type { WorktreeInfo } from "../../../packages/hc/worktree-info.ts";
import type { HerdrPane, HerdrWorkspaceWorktree } from "../../../packages/protocol/protocol.ts";
import { lostAtHc, AGENT_COMMANDS, AGENT_START_MS, alternateScreenAt, CHECKOUT_FACTS_MS, CHECKOUT_FACTS_WAIT_MS, CONSOLE_HOSTS, cwdOf, DRAFT_HOLD_MS, envOf, herdrCode, moveLabel, namesAgent, PAINT_CLEAR, PAINT_MS, PAINT_START, paintedScreen, paneIdOf, type PanePlaces, REMOTE_CHECKOUT_FACTS_MS, REMOTE_CHECKOUT_FACTS_WAIT_MS, shellName, startLine, startShellOf, windowsProgram } from "./core-wire-parts.ts";
import type { AdapterOptions } from "./core-wire.ts";

interface Request { method: string; params: Record<string, unknown>; handOff?: HandOff | undefined; beforeWrite?: (() => void) | undefined }
type Reply = { result: unknown } | { error: { code: string; message: string } };

// Codex 0.177.4's commands other than the chat TUI, resume and fork.
const NON_INTERACTIVE_CODEX = new Set(["agents", "exec", "e", "review", "login", "logout", "mcp", "plugin", "app-server", "remote-control",
  "completion", "update", "doctor", "sandbox", "debug", "queue", "archive", "delete", "migrate-rollouts", "migrate-nfs-db", "unarchive",
  "exec-server", "features", "help", "-h", "--help", "-V", "--version", "mcp-server", "apply", "a", "cloud", "proto", "responses-api-proxy", "stdio-to-uds", "generate-ts"]);

const CODEX_VALUE_FLAGS = new Set(["-c", "--config", "--enable", "--disable", "--env", "-i", "--image", "-m", "--model",
  "--local-provider", "-p", "--profile", "-s", "--sandbox", "-C", "--cd", "--add-dir", "-a", "--ask-for-approval", "--remote-auth-token-env"]);

export function createAnswers(hc: HcConnection, firstTurn: FirstTurn, forgetTurns: (live: ReadonlySet<string>) => void, options: AdapterOptions, layoutChanged: () => void, places: PanePlaces, sessionOf?: SessionOf): (request: Request) => Promise<Reply> {
  const platform = options.platform ?? process.platform;
  const processTable = options.processTable ?? windowsProcessTable;
  const localLinux = !options.otherMachine && platform === "linux";
  const missingJob = (t: HcTerminal) => localLinux && t.state === "live" && !onOtherMachine(t.address) && !t.foreground && t.pid != null;
  /** the app a terminal's shown report names (snapshot.ts `effectiveStatus`): its root report's, else a blocked child record's */
  const reportedApp = (t: HcTerminal) => effectiveStatus(t.status, t.records)?.app;
  const needsJob = (t: HcTerminal) => missingJob(t) && reportedApp(t) === "codex";
  const startupJob = (t: HcTerminal) => missingJob(t) && !reportedApp(t) ? linuxCodexStartup(t.pid!) : null;
  function withJob(t: HcTerminal): HcTerminal {
    if (!needsJob(t)) return t;
    const foreground = linuxForegroundJob(t.pid!);
    if (!foreground) return t;
    // With hc run -- codex the terminal's own program leads the job. A shell with stale Codex status is not a TUI.
    if (foreground.pid === t.pid) {
      const [program = "", ...args] = foreground.argv;
      if (!/^codex(?:-(?:x86_64|aarch64)-[a-z0-9_-]+)?$/.test(basename(program))) return t;
      for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (arg === "--") break;
        if (CODEX_VALUE_FLAGS.has(arg)) { i++; continue; }
        if (arg === "--remote" || arg.startsWith("--remote=") || NON_INTERACTIVE_CODEX.has(arg)) return t;
      }
    }
    const { pid, name, argv } = foreground;
    return { ...t, foreground: { pid, name, argv } };
  }
  /** Where a shell starts in place of `folder`: hc refuses a folder since removed (a deleted worktree) with `spawn_failed`, so this PC's home instead; another machine's folders are not on this disk, so they go as they are. */
  const startFolder = (folder: string | undefined): string | undefined => options.otherMachine ? folder : (folder && existsSync(folder) ? folder : homedir());

  const terminal = async (address: string, missing = "pane_not_found", cancel?: AbortSignal) => {
    const found = await hc.call("terminal.get", { terminal: address }, undefined, cancel).catch((error: unknown) => {
      throw error instanceof HcError ? new AdapterError(herdrCode(error, missing), error.message) : error;
    });
    if (found.state !== "live") throw new AdapterError(missing, `terminal ${address} has finished`);
    return found;
  };

  /**
   * git run on the machine whose terminals these are, by the core (`hc exec --on`): read-only lookups of its checkouts,
   * in English as this PC's git (worktrees.ts gitEnvironment): an older git's refused -z is told by its message.
   * A repository its core was started inside is not the one asked about, and an answer cut short is none.
   */
  const gitOnMachine: typeof git = async (cwd, args) => {
    const unset = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"].flatMap((name) => ["-u", name]);
    const ran = await hc.call("machine.exec", { argv: ["/usr/bin/env", ...unset, "/usr/bin/git", "-C", cwd, ...args], env: { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" }, timeout: 8 });
    const text = (base64: string) => Buffer.from(base64, "base64").toString("utf8");
    return { ok: ran.code === 0 && !ran.timed_out && !ran.truncated, stdout: text(ran.stdout), stderr: text(ran.stderr).trim() };
  };
  /** another machine's folders and git folders are not on this disk: git runs there, and no path is resolved or stat'ed here */
  const gitReads: RepositoryReads = options.otherMachine ? { run: gitOnMachine, real: (path) => path } : {};
  /**
   * git's answer per folder: the checkout's facts and its git folder's identity (as a label keeps it),
   * or null outside git. Kept a few seconds; past that the last answer still serves while git is asked
   * again, so a snapshot waits on git only for a folder it never answered for, once and at most a
   * moment: a slow git (a network folder, a huge repository) leaves that row flat rather than hold
   * every snapshot. Its late answer, and an answer that differs from the last one, asks the clients
   * for a fresh snapshot.
   */
  type GitAnswer = { facts: WorkspaceWorktreeInfo; gitId: string | null } | null;
  type GitEntry = { until: number; answer: GitAnswer; asking: Promise<GitAnswer> | null; first: Promise<GitAnswer> | null; waitedOut: boolean; used: number };
  const invalidatePlaces = (structural = true): void => {
    if (typeof places?.invalidate === "function") places.invalidate(structural);
  };
  const placesHearing = (): boolean => typeof places?.isHearing === "function" && places.isHearing();
  const placesGeneration = (): number => typeof places?.generation === "function" ? places.generation() : -1;
  const placedOf = (paneId: string): HerdrPane | undefined => typeof places?.place === "function" ? places.place(paneId) : undefined;
  const cachedPaneOf = (paneId: string): HerdrPane | undefined => typeof places?.pane === "function" ? places.pane(paneId) : undefined;

  const checkoutFacts = new Map<string, GitEntry>();
  const checkoutFactsMs = options.otherMachine ? REMOTE_CHECKOUT_FACTS_MS : CHECKOUT_FACTS_MS;
  const checkoutFactsWaitMs = options.otherMachine ? REMOTE_CHECKOUT_FACTS_WAIT_MS : CHECKOUT_FACTS_WAIT_MS;
  const askGit = (folder: string, entry: GitEntry): Promise<GitAnswer> => {
    entry.asking = checkoutFactsOf(folder, gitReads).then(({ facts, git_dir }) => ({ facts, gitId: options.otherMachine ? null : gitDirIdentity(git_dir) }), () => null).then((answer) => {
      const changed = entry.waitedOut ? answer !== null : entry.until !== 0 && JSON.stringify(answer) !== JSON.stringify(entry.answer);
      Object.assign(entry, { until: Date.now() + checkoutFactsMs, answer, asking: null, waitedOut: false });
      if (changed) {
        invalidatePlaces(false);
        layoutChanged();
      }
      return answer;
    });
    return entry.asking;
  };
  const answerFor = (folder: string): Promise<GitAnswer> => {
    let entry = checkoutFacts.get(folder);
    if (!entry) checkoutFacts.set(folder, entry = { until: 0, answer: null, asking: null, first: null, waitedOut: false, used: 0 });
    entry.used = Date.now();
    // never answered: the first snapshot waits a moment for the first answer, and the ones after it share that wait
    if (entry.until === 0) {
      const waiting = entry;
      return waiting.first ??= Promise.race([waiting.asking ?? askGit(folder, waiting), Bun.sleep(checkoutFactsWaitMs).then(() => {
        if (waiting.until === 0) waiting.waitedOut = true;
        return null;
      })]);
    }
    if (entry.until <= Date.now() && !entry.asking) void askGit(folder, entry);
    return Promise.resolve(entry.answer);
  };
  /**
   * The folder each workspace's checkout is read from, and the git folder identity it had when first
   * seen from a fresh answer. It stays while a terminal of the workspace started there: a tab moved in
   * front does not change the checkout a confirmation names, and a checkout removed and added again at
   * that path since is not the one drawn, however often git is asked again.
   */
  const pinned = new Map<string, { folder: string; gitId: string | null; at: number }>();
  /** per snapshot, the folder each workspace without a label is read from, as its row is drawn */
  const homesOf = new WeakMap<SessionSnapshot, Map<string, string>>();
  /**
   * herdr's snapshot of the core, whether Ovis keeps its layout (ownsLayout), from one read of the
   * app's document, and the git folder identity behind each workspace's facts that git gave.
   */
  type ReadResult = Awaited<ReturnType<typeof readCore>> & { gitIds: Map<string, string | null>; started: Map<string, string>; processInfos?: Record<string, PaneProcessInfo> };
  // another machine's terminals are only mirrored in this core's memory: they are listed, which asks that machine
  const terminals = options.otherMachine ? undefined : ownTerminals(hc);
  const readOnce = async (): Promise<ReadResult> => {
    const began = Date.now();
    const stamp = places.begin();
    const { shown, own, terminals: listed } = await readCore(hc, {
      firstTurn, sessionOf, host: coreHost(options.otherMachine, platform), terminals,
      shown: (live) => {
        forgetTurns(new Set(live.map((terminal) => terminal.address)));
        return options.codexSession && live.some(needsJob) ? live.map(withJob) : live;
      },
    });
    const processInfos: Record<string, PaneProcessInfo> | undefined = options.otherMachine ? undefined : Object.fromEntries(
      listed
        .filter((entry) => entry.state === "live" && !onOtherMachine(entry.address) && !needsJob(entry) && !runsCommandString(entry.foreground))
        .map((entry) => [entry.address, processInfoOf(entry, null)] as const),
    );
    const gitIds = new Map<string, string | null>();
    const started = new Map(listed.map((terminal) => [terminal.address, terminal.cwd]));
    const homes = new Map<string, string>();
    homesOf.set(shown, homes);
    // herdr reports every workspace's checkout from git; hc has none, so a workspace no label claims (one
    // the app arranges, or a checkout Ovis did not open) gets git's facts for the folder its first
    // terminal started in: as herdr's stays with a workspace, a shell there going elsewhere (a `cd`, an
    // agent changing folder) does not move the row, before or after a restart of Ovis. Clients draw and
    // act on these as on herdr's: removing a checkout asks git again first. No label is written.
    // Another machine's folders are not on this disk: git runs there for them (gitOnMachine), and only draws:
    // its worktree.* calls are refused here.
    const asked = new Map<SessionSnapshot["workspaces"][number], string>();
    for (const workspace of shown.workspaces) {
      if (workspace.worktree || workspace.workspace_id === OTHER_WORKSPACE_ID) continue;
      const folders = shown.panes.filter((pane) => pane.workspace_id === workspace.workspace_id).map((pane) => started.get(pane.pane_id));
      const kept = pinned.get(workspace.workspace_id)?.folder;
      const folder = kept !== undefined && folders.includes(kept) ? kept : folders[0];
      if (!folder) continue;
      asked.set(workspace, folder);
      homes.set(workspace.workspace_id, folder);
    }
    // an older read finishing late does not forget what a newer one asked
    const folders = new Set(asked.values());
    for (const [folder, entry] of checkoutFacts) if (!folders.has(folder) && !entry.asking && entry.used < began) checkoutFacts.delete(folder);
    const ids = new Set(shown.workspaces.map((workspace) => workspace.workspace_id));
    for (const [id, pin] of pinned) if (!ids.has(id) && pin.at < began) pinned.delete(id);
    await Promise.all([...asked].map(async ([workspace, folder]) => {
      const answer = await answerFor(folder);
      if (!answer) return;
      let pin = pinned.get(workspace.workspace_id);
      // the folder drawn is kept from the first draw; a pin a newer read took stands over this older one
      if (!pin || (pin.folder !== folder && pin.at < began)) pinned.set(workspace.workspace_id, pin = { folder, gitId: null, at: Date.now() });
      // its identity only from an answer git gave since: a cached one may be of a checkout no longer there
      if (pin.folder === folder && pin.gitId === null && (checkoutFacts.get(folder)?.until ?? 0) > Date.now()) pin.gitId = answer.gitId;
      const gitId = pin.folder === folder ? pin.gitId ?? answer.gitId : answer.gitId;
      gitIds.set(workspace.workspace_id, gitId);
      // the row carries the identity it is drawn with, which a delete it confirms sends back (#4211)
      const drawn: HerdrWorkspaceWorktree = { ...answer.facts, ...(gitId ? { git_id: gitId } : {}) };
      workspace.worktree = drawn;
    }));
    places.keep(stamp, shown.panes);
    return { shown, own, terminals: listed, gitIds, started, ...(processInfos ? { processInfos } : {}) };
  };
  /**
   * Concurrent reads share an in-flight read when hc's event stream is active and neither an hc event
   * nor a local write has invalidated the core since that read began. When no event stream is active,
   * or after an invalidating write/event, callers wait for a fresh next read so post-write reads never
   * observe pre-write state (#5227).
   */
  let reading: { promise: Promise<ReadResult>; gen: number } | null = null;
  let next: Promise<ReadResult> | null = null;
  const read = (): Promise<ReadResult> => {
    if (reading !== null) {
      if (placesHearing() && placesGeneration() === reading.gen) return reading.promise;
      next ??= reading.promise.then(() => undefined, () => undefined).then(() => { next = null; return read(); });
      return next;
    }
    const gen = placesGeneration();
    const running = readOnce();
    const current = { promise: running, gen };
    reading = current;
    const done = () => { if (reading === current) reading = null; };
    void running.then(done, done);
    return running;
  };
  const snapshot = async (): Promise<SessionSnapshot> => (await read()).shown;
  /** A read guaranteed to begin after a mutation has committed, never reusing a pre-write in-flight read. */
  const freshSnapshot = (): Promise<SessionSnapshot> => {
    invalidatePlaces(true);
    return snapshot();
  };
  /** The read, for a call that changes the layout Ovis keeps in labels: refused where the Herdr app arranges this core. */
  const ownRead = async (): Promise<Awaited<ReturnType<typeof read>>> => {
    const found = await read();
    if (!found.own) throw new AdapterError("unsupported", "the Herdr app arranges this core's workspaces, tabs and panes");
    return found;
  };
  const layoutOptions = { snapshot: read, newId: newLayoutId, terminal, terminalEnv: options.terminalEnv, startFolder, terminals };
  const layouts = new LayoutStore(hc, layoutOptions);
  // Each operation keeps its own authority through snapshot, environment and reconnect waits.
  const guardedLayouts = (beforeWrite?: () => void) => !beforeWrite ? layouts : new LayoutStore({
    hello: () => hc.hello(),
    call: (method, params, timeout, cancel) => hc.call(method, params, timeout, cancel, beforeWrite),
  }, layoutOptions);
  /** A name asked for, as herdr's rename takes it: the workspace-routes refuse an empty one first. */
  const nameOf = (params: Record<string, unknown>): string => {
    const name = params["label"];
    if (typeof name !== "string" || name === "") throw new AdapterError("invalid_params", "label is required");
    return name;
  };

  /** How herdr answers a layout call: the tab's layout after it, and its focused pane. */
  const outcome = async (paneId: string, changed: boolean, reason: string | null) => {
    const shown = await freshSnapshot();
    const tabId = shown.panes.find((pane) => pane.pane_id === paneId)?.tab_id;
    const layout = shown.layouts.find((candidate) => candidate.tab_id === tabId);
    if (!layout) throw new AdapterError("pane_not_found", `pane ${paneId} not found`);
    return { changed, reason: changed ? null : reason, focused_pane_id: layout.focused_pane_id, layout };
  };

  const host = coreHost(options.otherMachine, platform);
  const snapshotPaneOf = async (paneId: string, missing = "pane_not_found"): Promise<HerdrPane> => {
    const found = (await snapshot()).panes.find((pane) => pane.pane_id === paneId);
    if (!found) throw new AdapterError(missing, `pane ${paneId} not found`);
    return found;
  };
  const paneOf = async (paneId: string, missing = "pane_not_found"): Promise<HerdrPane> => {
    const placed = placedOf(paneId);
    if (placed) {
      const record = await terminal(paneId, missing);
      const shownRecord = options.codexSession && needsJob(record) ? withJob(record) : record;
      const shownIds = placed.parent_pane_id ? new Set([placed.parent_pane_id]) : new Set<string>();
      const built = buildPane(shownRecord, placed.workspace_id, placed.tab_id, shownIds, host, firstTurn, sessionOf);
      if (placed.own_tab && !built.own_tab) return { ...built, own_tab: true };
      if (!placed.own_tab && built.own_tab) {
        const { own_tab: _own, ...rest } = built;
        return rest;
      }
      return built;
    }
    return snapshotPaneOf(paneId, missing);
  };
  const readPanePlace = async (paneId: string): Promise<HerdrPane> => cachedPaneOf(paneId) ?? snapshotPaneOf(paneId);

  /**
   * Bytes typed into the terminal, as a person at it would: over an attach at the grid hc says the
   * terminal has (a viewer that typed sets the size, so it must set this one), answered once hc
   * took the close that follows them, so what the caller does next comes after the bytes. `hand` is admitted at the
   * pane's write gate first, in the pane's turn, and held until the bytes went (no lease is granted meanwhile), then told
   * where the channel takes them, once the attach opened. `bytes` that depend on the program's keyboard modes wait for
   * hc's first paint, which says them, before the last checks. False: the modes gave none, nothing was typed, and the attach
   * is over.
   */
  const type = async (paneId: string, bytes: string | ((modes: KeyboardModes) => string | null), hand: HandOff, automatic: boolean, beforeWrite?: () => void): Promise<boolean> => {
    const modes = new KeyModeTracker(), decoder = new TextDecoder(), painted = Promise.withResolvers<void>();
    const encoded = () => typeof bytes === "string" ? bytes : modes.asked && bytes(modes.asked);
    const admission = await hand.admit();
    let lost = false;
    let handed = false;
    // the line to hc ended under this stream: its close then settles without hc having taken it
    let lineLost = false;
    // the stream is over (hc's CLOSE, which can come with its answer to the attach, or the line went): no byte goes
    let ended = false;
    const stillOpen = () => { if (ended) throw new HcError("closed", `hc ended the attach of ${paneId} before it took any typing`); };
    try {
      const record = await terminal(paneId);
      const { result, channel } = await hc.open("terminal.attach", { terminal: paneId, cols: record.cols, rows: record.rows }, {
        onData: (payload) => {
          if (typeof bytes === "string") return;
          modes.feed(decoder.decode(payload, { stream: true }));
          if (modes.painted) painted.resolve();
        },
        onClose: (reason) => { ended = true; if (reason?.["reason"] === "connection_lost") lineLost = true; painted.resolve(); },
      }, undefined, beforeWrite);
      stillOpen();
      // no bytes for the program's modes: nothing was or will be typed here, and the caller goes another way
      const withoutBytes = async (): Promise<false> => {
        // only once hc let go of this viewer, or, silent on the CLOSE for the connection's timeout, lost the line with it
        await channel.close();
        return false;
      };
      try {
        if (typeof bytes !== "string") {
          const timer = setTimeout(painted.resolve, PAINT_MS);
          await painted.promise;
          clearTimeout(timer);
          stillOpen();
          if (encoded() === null) return await withoutBytes();
        }
        if (hand.confirmWrite) {
          await hand.confirmWrite();
          stillOpen();
        }
        const text = encoded();
        if (text === null) return await withoutBytes();
        beforeWrite?.();
        // resized since it was looked up: type at the size it has now
        const now = result.terminal;
        if (now && (now.cols !== record.cols || now.rows !== record.rows)) channel.resize(now.cols, now.rows);
        handOverAs(admission, () => automatic ? channel.writeAutomatic(text) : channel.write(text));
        handed = true;
      } finally {
        // With no handoff, a silent CLOSE must not replace a known refusal with a timeout.
        if (handed) await channel.close();
        else void channel.close().catch(() => {});
      }
      if (lineLost) throw new HcError("closed", `the line to hc ended before it took the typing into ${paneId}`);
      return true;
    } catch (error) {
      // the bytes went and the line was lost before hc took the close behind them: they may still be typed
      lost = handed && lostAtHc(error);
      throw error;
    } finally {
      if (lost) admission.unsure(); else admission.leave();
    }
  };

  /**
   * The first paint (with `history` lines, else a screen's worth) of an attach that only watches, which never types or
   * resizes, closed once the screen is in, and the rows it was painted at. null: no paint within
   * PAINT_MS of hc answering the attach, or a stream that ended first. Another machine's line may drop
   * in the middle of a paint: hc then attaches again on the same channel and paints afresh
   * (remote/viewers.rs `reattach`), so only the last paint that began before the screen's end counts.
   */
  const watchedPaint = async (paneId: string, history?: number, onCaptured?: () => void): Promise<{ paint: string | null; rows: number }> => {
    const record = await terminal(paneId);
    const decoder = new TextDecoder();
    let paint = "";
    const { promise, resolve } = Promise.withResolvers<string | null>();
    const { result, channel } = await hc.open("terminal.attach", { terminal: paneId, cols: record.cols, rows: record.rows, history: history ?? record.rows, observe: true }, {
      onData: (payload) => {
        paint += decoder.decode(payload, { stream: true });
        const end = paint.indexOf(PAINT_END);
        if (end !== -1) resolve(paint.slice(Math.max(paint.lastIndexOf(PAINT_START, end), 0)));
      },
      onClose: () => resolve(null),
    });
    // from hc's answer on: opening may take longer itself (another machine's relayed attach)
    const timer = setTimeout(() => resolve(null), PAINT_MS);
    try {
      // resized since it was looked up: the paint has the rows it has now
      const captured = await promise;
      onCaptured?.();
      return { paint: captured, rows: result.terminal?.rows ?? record.rows };
    } finally {
      clearTimeout(timer);
      await channel.close();
    }
  };

  /**
   * hc's text read of the screen with its colors (paintedScreen): hc reads text only, so this is the
   * first paint of a watch-only attach. No paint, or a paint of another shape, answers the plain
   * text, as a read without colors. Concurrent requests for the same pane share one in-flight
   * attach channel until its paint is captured, then evict before channel cleanup so newer callers
   * read a fresh screen (#5616).
   */
  const coloredReads = new Map<string, Promise<string>>();
  const coloredScreen = (paneId: string): Promise<string> => {
    const inFlight = coloredReads.get(paneId);
    if (inFlight) return inFlight;
    const evict = () => {
      if (coloredReads.get(paneId) === running) coloredReads.delete(paneId);
    };
    const running = (async () => {
      const { paint, rows } = await watchedPaint(paneId, undefined, evict);
      const screen = paint === null ? null : paintedScreen(paint, rows);
      return screen ?? (await hc.call("terminal.read", { terminal: paneId, lines: 0 })).text;
    })().finally(evict);
    coloredReads.set(paneId, running);
    return running;
  };

  /**
   * Whether the terminal's program is on the alternate screen, which hc's record does not say: hc
   * paints its reset, which ends in a clear, then the main screen, then switches to the alternate
   * screen and paints it if the program is on it (herdr-core ghostty-vt `paint`, alternateScreenAt).
   * No paint, a paint without that clear, or an attach hc refused (a kept terminal whose program is
   * lost, whose stored screen hc still reads), counts as the alternate screen.
   */
  const onAlternateScreen = async (paneId: string): Promise<boolean> => {
    const { paint } = await watchedPaint(paneId, 0).catch((error: unknown) => {
      if (error instanceof HcError) return { paint: null };
      throw error;
    });
    return paint === null || !paint.includes(PAINT_CLEAR) || alternateScreenAt(paint) !== -1;
  };

  /** Input to one pane in the order it was asked for: each attach and its bytes finish before the next. */
  const turns = new Map<string, Promise<unknown>>();
  const inTurn = <T>(paneId: string, work: () => Promise<T>): Promise<T> => {
    const run = (turns.get(paneId) ?? Promise.resolve()).then(work, work);
    const settled = run.then(() => {}, () => {});
    turns.set(paneId, settled);
    void settled.then(() => { if (turns.get(paneId) === settled) turns.delete(paneId); });
    return run;
  };

  /**
   * What runs in a pane's shell, each program by the parts of the words that name it (its name, then
   * argv), or null when that cannot be read. hc names the program in front of the shell, but on
   * Windows only ever the shell (live-verified, hc 0.1.17: a running claude.exe was the shell's
   * child, and the shell was in front): there it is what is below the shell in this PC's process
   * table, in lower case as Windows takes a name in any.
   */
  const running = async (record: HcTerminal, timeoutMs: number, on: NodeJS.Platform = platform): Promise<string[][] | null> => {
    // another machine's programs are in no table of this PC's: hc names them there, on Windows from 0.1.21 (`programPlatform`)
    if (on !== "win32" || options.otherMachine) return inFront(record, on) ?? [];
    if (!record.pid) return null;
    const rows = await processTable(timeoutMs);
    // a PC runs hundreds of processes: none at all is a table that could not be read
    if (rows.length === 0) return null;
    return descendantProcesses(rows, record.pid).filter((entry) => !CONSOLE_HOSTS.has(windowsProgram(entry.argv[0] ?? "")))
      .map((entry) => entry.argv.slice(0, 2).flatMap((word) => word.toLowerCase().split(/[\\/]/)));
  };

  /**
   * The program hc names in front of a pane's shell, by the parts of the words that name it, as `running` reads them;
   * null for the shell itself or none. On Windows hc names the shell in front whatever it runs before 0.1.21, and from
   * then the newest program the shell started (herdr-core windows_foreground.rs, a0f3347): a program below it that was
   * started through a shim (a `.cmd` running node) may still be named by the shim only.
   */
  const inFront = (record: HcTerminal, on: NodeJS.Platform): string[][] | null => {
    const front = record.foreground;
    if (!front || front.pid === record.pid) return null;
    const words = [front.name, ...(front.argv ?? []).slice(0, 2)];
    return [on === "win32" ? words.flatMap((word) => word.toLowerCase().split(/[\\/]/)) : words.flatMap((part) => part.split("/"))];
  };
  /**
   * The platform a pane's programs run on, which its start line is typed for and what runs in it is read on: this PC's
   * for its own core. Another machine's is read off its folder (snapshot.ts `terminalPlatform`), POSIX unless that
   * shows Windows. Its programs are in no table of this PC's, and a Windows core names the program its shell runs only
   * from hc 0.1.21 (`inFront`): null for an older one, or one whose version machine.list no longer tells.
   */
  // Every supported remote core is >= 0.1.23 (MachineScopedConnection enforces that floor before calls run), so
  // remote Windows cores already report foreground children (herdr-core a0f3347).
  const programPlatform = (record: HcTerminal): NodeJS.Platform =>
    !options.otherMachine ? platform : terminalPlatform(record.foreground?.cwd || record.cwd, "elsewhere") === "windows" ? "win32" : "linux";

  /** A remote Linux hc can omit the foreground for Codex 0.176+. Read only the native process's argv[0]:
   * Linux also gives a shell script named codex the command name "codex". */
  const remoteCodexJob = async (shell: number, run: (argv: string[]) => Promise<string | null>) => {
    if (!Number.isSafeInteger(shell) || shell <= 1) return null;
    const listing = await run(["/usr/bin/ps", "--sid", String(shell), "-o", "pid=,ppid=,pgid=,sid=,tpgid=,tty=,comm="]);
    if (!listing) return null;
    const rows = listing.trim().split("\n").map((line) => {
      const [pid, parent, group, session, front, tty, ...command] = line.trim().split(/\s+/);
      return { pid: Number(pid), parent: Number(parent), group: Number(group), session: Number(session), front: Number(front), tty, name: command.join(" ") };
    });
    const owner = rows.find((row) => row.pid === shell && row.session === shell);
    if (!owner?.tty || owner.tty === "?" || !Number.isSafeInteger(owner.front) || owner.front <= 1 || owner.front === shell) return null;
    const job = rows.filter((row) => row.session === shell && row.tty === owner.tty && row.group === owner.front && row.front === owner.front);
    const leader = job.find((row) => row.pid === owner.front);
    if (!leader) return null;
    const codex = (name: string) => /^codex(?:-(?:x86_64|aarch64)-[a-z0-9_-]+)?$/u.test(name);
    const native = job.find((row) => codex(row.name) && (row === leader || (leader.name === "node" && row.parent === leader.pid)));
    if (!native || !Number.isSafeInteger(native.pid) || native.pid <= 1) return null;
    const first = await run(["/usr/bin/head", "-z", "-n", "1", `/proc/${native.pid}/cmdline`]);
    if (!first || first.indexOf("\0") !== first.length - 1 || !codex(basename(first.slice(0, -1)))) return null;
    return leader;
  };

  /** The repository a workspace works in: the checkout its facts name, or its first pane's folder. */
  const inRepository = async (workspaceId: string): Promise<{ shown: SessionSnapshot; terminals: readonly HcTerminal[]; repository: Repository }> => {
    // a checkout opens as a workspace Ovis places: refused where the Herdr app arranges the core, as ping says
    const { shown, terminals } = await ownRead();
    const workspace = shown.workspaces.find((candidate) => candidate.workspace_id === workspaceId);
    if (!workspace) throw new AdapterError("workspace_not_found", `workspace ${workspaceId} not found`);
    // where its row is read from, else where its shell is now: a shell gone into a repository from outside makes worktrees there
    const home = workspace.worktree?.checkout_path ?? homesOf.get(shown)?.get(workspaceId);
    const now = shown.panes.find((pane) => pane.workspace_id === workspaceId)?.cwd;
    const folder = home ?? now;
    if (!folder) throw new AdapterError("not_git_worktree", `workspace ${workspaceId} has no folder`);
    const repository = await repositoryOf(folder).catch((error: unknown) => {
      if (workspace.worktree || !now || now === folder) throw error;
      return repositoryOf(now);
    });
    return { shown, terminals, repository };
  };
  /**
   * Which workspace shows each checkout: the one its facts name, else the one whose first pane works
   * in it. A folder below a checkout's own is that checkout's only when git says so: it may be a
   * repository of its own nested in it. Subdirectory rev-parse checks run in parallel.
   */
  const openWorkspaces = async (shown: SessionSnapshot, repository: Repository): Promise<Map<string, string>> => {
    const candidates: { workspaceId: string; checkout: string; real: string }[] = [];
    for (const workspace of shown.workspaces) {
      if (workspace.workspace_id === OTHER_WORKSPACE_ID) continue;
      const facts = workspace.worktree;
      const folder = facts ? (facts.repo_key === repository.repo_key ? facts.checkout_path : null) : homesOf.get(shown)?.get(workspace.workspace_id) ?? shown.panes.find((pane) => pane.workspace_id === workspace.workspace_id)?.cwd;
      if (!folder) continue;
      const real = realPath(folder);
      const checkout = checkoutHolding(repository.checkouts, real);
      if (!checkout) continue;
      candidates.push({ workspaceId: workspace.workspace_id, checkout, real });
    }
    const verified = await Promise.all(candidates.map(async (candidate) => {
      if (candidate.checkout === candidate.real) return true;
      const top = await git(candidate.real, ["rev-parse", "--show-toplevel"], { optionalLocks: true });
      return top.ok && realPath(top.stdout.trim()) === candidate.checkout;
    }));
    const open = new Map<string, string>();
    for (let i = 0; i < candidates.length; i++) {
      if (!verified[i]) continue;
      const { checkout, workspaceId } = candidates[i]!;
      if (!open.has(checkout)) open.set(checkout, workspaceId);
    }
    return open;
  };
  /** create, open and remove serialized per repository (`repo_key`): different repos proceed in parallel */
  const repoQueues = new Map<string, Promise<unknown>>();
  const oneAtATimeFor = <T>(key: string, run: (waited: boolean) => Promise<T>): Promise<T> => {
    const prev = repoQueues.get(key);
    const waited = prev !== undefined;
    const nextOp = (prev ?? Promise.resolve()).then(() => run(waited), () => run(waited));
    const settled = nextOp.then(() => undefined, () => undefined);
    repoQueues.set(key, settled);
    void settled.then(() => { if (repoQueues.get(key) === settled) repoQueues.delete(key); });
    return nextOp;
  };
  const infoOf = (repository: Repository, checkout: Checkout, open: ReadonlyMap<string, string>): WorktreeInfo => ({
    ...checkout,
    label: checkout.branch ? worktreeFolder(checkout.branch) : basename(checkout.path),
    is_linked_worktree: checkout.path !== repository.repo_root,
    open_workspace_id: open.get(checkout.path) ?? null,
  });
  /**
   * Opens a checkout as a workspace of its own, a shell in its folder carrying its facts. The
   * repository's own workspace gets its facts too, so the new one is drawn under it.
   */
  const openCheckout = async (
    shown: SessionSnapshot,
    terminals: readonly HcTerminal[],
    repository: Repository,
    checkout: string,
    name: string,
    beforeWrite?: () => void,
    precomputedOpen?: ReadonlyMap<string, string>,
  ) => {
    const writes = guardedLayouts(beforeWrite);
    const open = precomputedOpen ?? await openWorkspaces(shown, repository);
    const head = open.get(repository.repo_root);
    // the repository's own checkout keeps its git folder in the common one
    // (a label: facts git gave only for drawing keep no git folder identity)
    if (head && !(await layouts.worktreeLabelOf(shown, head, terminals))[WORKTREE_LABEL]) {
      await writes.label(shown.panes.filter((pane) => pane.workspace_id === head).map((pane) => pane.pane_id), { [WORKTREE_LABEL]: worktreeLabel(factsOf(repository, repository.repo_root), repository.repo_key) });
    }
    const own = checkout === repository.repo_root ? repository.repo_key : (readGitDir(checkout) ?? (await repositoryOf(checkout)).git_dir);
    return writes.startShell({
      [SPACE_LABEL]: `ovis-${crypto.randomUUID()}`,
      [TAB_LABEL]: `ovis-${crypto.randomUUID()}`,
      [WORKSPACE_NAME_LABEL]: name,
      [WORKTREE_LABEL]: worktreeLabel(factsOf(repository, checkout), own),
    }, { cwd: checkout }, { shown });
  };
  const textOf = (params: Record<string, unknown>, field: string): string | undefined => {
    const value = params[field];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  };

  const methods: Record<string, (params: Record<string, unknown>, hand: HandOff, beforeWrite?: () => void) => Promise<unknown>> = {
    async ping() {
      const [hello, doc, ovis] = await Promise.all([hc.hello(), hc.call("doc.get", { name: LAYOUT_DOC }), hc.call("doc.get", { name: OVIS_LAYOUT_DOC })]);
      const own = ownsLayout(doc.value);
      // splits, their ratios, zoom, swap and order live in Ovis's document: only where hc writes one this Ovis may write
      const arrange = own && layoutCalls(hello) && !foreignLayout(ovis.value);
      // a checkout opens as a workspace Ovis places: only where Ovis keeps the layout
      // hc's `restore_screen` is set in this PC's own settings file (runtime.ts coreRestoreScreen)
      const restoreScreen = !options.otherMachine && (platform === "linux" || platform === "darwin");
      return { version: hello.version, protocol: HERDR_PROTOCOL, capabilities: { direct_terminal_attach: true, runtime: "herdr-core", layout: { rename: own, split: arrange, move: own, arrange, worktrees: own && !options.otherMachine }, ...(restoreScreen ? { restore_screen: true } : {}) } };
    },
    async "session.snapshot"() {
      const { shown, terminals, processInfos } = await read();
      // A TUI can wait for folder trust before hc has a foreground or status report. Show it in
      // the roster, but leave the adapter's internal panes, process facts and conversation bindings alone.
      let snapshot = shown;
      if (localLinux) {
        const byAddress = new Map(terminals.map((t) => [t.address, t]));
        let changed = false;
        const panes = shown.panes.map((pane) => {
          const t = byAddress.get(pane.pane_id);
          if (pane.agent || !t || startupJob(t) === null) return pane;
          changed = true;
          return { ...pane, agent: "codex" };
        });
        if (changed) snapshot = { ...shown, panes, agents: panes.filter((pane) => pane.agent).map(agentInfoOf) };
      }
      return processInfos ? { snapshot, process_infos: processInfos } : { snapshot };
    },
    async "pane.get"(params) {
      return { pane: await paneOf(paneIdOf(params)) };
    },
    async "agent.get"(params) {
      const pane = await paneOf(paneIdOf(params, "target", "agent_not_found"), "agent_not_found");
      if (!pane.agent) throw new AdapterError("agent_not_found", `no agent in pane ${pane.pane_id}`);
      return { type: "agent_info", agent: agentInfoOf(pane) };
    },
    async "pane.process_info"(params) {
      const paneId = paneIdOf(params);
      // another machine's pids name nothing here: a reader must not take one of this PC's processes for it, nor fetch terminal.get over SSH only to discard it.
      // One that holds a message to the program there asks for it, and gets it apart from the rest (core/far-program.ts)
      if (options.otherMachine) {
        const far = params["far"] === true ? { far: processInfoOf(await terminal(paneId)) } : {};
        return { type: "pane_process_info", process_info: { pane_id: paneId, other_machine: true, shell_pid: null, foreground_process_group_id: null, foreground_processes: [], ...far } };
      }
      const found = withJob(await terminal(paneId));
      // a template's program runs below the shell hc names in front: read the rest of that job (#4052)
      const job = runsCommandString(found.foreground) ? await jobProcessesBelow(found.foreground.pid) : null;
      return { type: "pane_process_info", process_info: processInfoOf(found, job) };
    },
    async "pane.read"(params) {
      const paneId = paneIdOf(params);
      const pane = await readPanePlace(paneId);
      const source = typeof params["source"] === "string" ? params["source"] : "visible";
      const format = typeof params["format"] === "string" ? params["format"] : "text";
      const recent = source === "recent" || source === "recent_unwrapped";
      const wanted = typeof params["lines"] === "number" && params["lines"] > 0 ? Math.floor(params["lines"]) : null;
      if (format === "ansi" && source === "visible" && params["strip_ansi"] !== true) {
        return { read: { pane_id: paneId, workspace_id: pane.workspace_id, tab_id: pane.tab_id, source, format, text: await coloredScreen(paneId), revision: pane.revision, truncated: false } };
      }
      // hc reads the screen plus `lines` of history above it; herdr's recent read is the last `lines` lines.
      // A program on the alternate screen keeps no history there, as on herdr: for one, hc would scroll
      // the program to read its own, then repaint every viewer, a drag in it included (#3128)
      const history = recent && !(await onAlternateScreen(paneId));
      const read = await hc.call("terminal.read", { terminal: paneId, lines: history ? wanted ?? 1000 : 0 });
      let text = read.text;
      if (recent && wanted !== null) {
        const rows = text.split("\n");
        if (rows.length > wanted) text = rows.slice(-wanted).join("\n");
      }
      // hc reads text only: plain text is an ANSI screen without colours
      return { read: { pane_id: paneId, workspace_id: pane.workspace_id, tab_id: pane.tab_id, source, format, text, revision: pane.revision, truncated: !read.complete || (recent && !history) } };
    },
    // herdr starts an agent by its kind (its command is its kind) from herdr's own manifests; hc has
    // none, so the kinds Ovis knows are offered, and the start types the command into the pane's
    // shell as a person would. Ovis's own shell-started agents are offered and started by the
    // server itself (shell-agents.ts), through pane.send_text, except Command Code, which uses
    // agent.start here so the adapter checks for an idle shell. Its resolved executable is local, and
    // `cmd` is cmd.exe on Windows; neither Windows nor a machine-scoped adapter offers Command Code.
    async "server.agent_manifests"() {
      const manifests = Object.keys(AGENT_LABELS).filter((agent) => agent === "cmd" ? platform !== "win32" && !options.otherMachine : !SHELL_AGENT_KINDS.some((kind) => kind === agent))
        .map((agent) => ({ agent, source: "herdr-core", source_kind: "herdr-core", local_override_shadowing_remote: false }));
      return { manifests };
    },
    async "agent.start"(params, hand, beforeWrite) {
      const paneId = paneIdOf(params);
      const kind = params["kind"];
      if (typeof kind !== "string" || !/^[a-z][a-z0-9-]*$/.test(kind)) throw new AdapterError("invalid_params", "kind is required");
      // Command Code's command `cmd` is cmd.exe here, which would answer as a started agent
      if (!options.otherMachine && platform === "win32" && kind === "cmd") throw new AdapterError("invalid_params", "Command Code's command is cmd.exe on Windows");
      const args = Array.isArray(params["args"]) ? params["args"].filter((arg): arg is string => typeof arg === "string") : [];
      // a control character could end the quoted line early and type something else
      if (args.some((arg) => /[\u0000-\u001f\u007f]/.test(arg))) throw new AdapterError("invalid_params", "an argument holds a control character");
      const command = AGENT_COMMANDS[kind] ?? kind;
      // a launcher Ovis wrote for this start (apps/host/approvals/codex.ts) runs in place of the command, which it starts
      const program = params["program"];
      if (program !== undefined && (typeof program !== "string" || !isAbsolute(program) || /[\u0000-\u001f\u007f]/.test(program))) throw new AdapterError("invalid_params", "program must be an absolute path");
      // the agent's own file in place of its name, run with its args: one only an alias of the user's shell names, which
      // the quoted name below would not expand to (agent-launch.ts), or one not on the PATH (claude-program.ts)
      const agentProgram = params["agent_program"];
      if (agentProgram !== undefined && (typeof agentProgram !== "string" || !isAbsolute(agentProgram) || /[\u0000-\u001f\u007f]/.test(agentProgram))) throw new AdapterError("invalid_params", "agent_program must be an absolute path");
      const run = program ?? agentProgram ?? command;
      // only into the pane's own shell, once hc has seen it in front: a running program would take
      // the line as its input (agent-launch.ts retries a busy pane while a new shell comes up). The
      // pane's input turn is held for the check and the typing only, so nothing typed after waits on the start.
      // the look at the shell runs once the write gate admitted the line, the admission held until it is typed: another
      // connection's typing lease can hold it at the gate, and its holder may start a program in that shell meanwhile
      let line = "";
      let launching: Awaited<ReturnType<typeof terminal>> | undefined;
      /** the platform the pane's programs run on (`programPlatform`) */
      let on: NodeJS.Platform = platform;
      await inTurn(paneId, () => decided(hand, async () => {
        const ready = await terminal(paneId);
        on = programPlatform(ready);
        if (on === "win32" && kind === "cmd") throw new AdapterError("invalid_params", "Command Code's command is cmd.exe on Windows");
        // the terminal's own program must be a plain shell: one the app started as a program (`claude`)
        // is in front of itself too, and `sh -c claude` (a template, a line) runs it under dash's pid.
        // Such a pane never takes a start: no retry
        const own = ready.argv ?? [];
        const shell = startShellOf(own, on);
        if (shell === null) throw new AdapterError("agent_pane_unsupported", `pane ${paneId} runs no shell of its own to start an agent in`);
        // fish reads a backslash inside single quotes as an escape: the argument would change
        const front = ready.foreground;
        const frontArgv = front?.argv ?? (front ? [front.name] : []);
        if ([own[0], frontArgv[0]].some((program) => /(?:^|\/)-?fish$/u.test(program ?? "")) && args.some((arg) => arg.includes("\\"))) throw new AdapterError("invalid_params", "fish would read a backslash in an argument differently");
        // Command Code's program is the agent itself; the Codex launcher already carries its args.
        const agentArgs = program === undefined || kind === "cmd" ? args : [];
        line = startLine(shell, program ?? command, agentArgs, program === undefined ? agentProgram : undefined);
        // and a plain shell in front now: a program it runs, or one it `exec`ed (same pid, `exec bash -c …` too), would take the line
        if (!ready.pid || front?.pid !== ready.pid || startShellOf(frontArgv, on) === null) throw new AdapterError("agent_pane_busy", `pane ${paneId} has no idle shell in front`);
        // on Windows the shell is in front whatever it runs before hc 0.1.21, and hc samples what is in front only twice a
        // second: what it runs is below it in this PC's table. Another machine's is not in it: hc's foreground says
        if (on === "win32" && !options.otherMachine) {
          const programs = await running(ready, AGENT_START_MS);
          if (programs === null) throw new AdapterError("agent_pane_busy", `what runs in pane ${paneId} could not be read`);
          if (programs.length > 0) throw new AdapterError("agent_pane_busy", `pane ${paneId} has no idle shell in front`);
        }
        if (localLinux && kind === "codex") launching = ready;
        return undefined;
      }, () => type(paneId, line, hand, false, beforeWrite)));
      // started means the agent itself came up in front (hc samples it about twice a second), or
      // below the shell on Windows: a program or script named for the kind (`claude`,
      // `node …/claude-code/cli.js`, `codex-x86_64-…`, `claude.exe`). Not any program: a shell's
      // command-not-found handler runs in front too, and then the shell is back
      const deadline = Date.now() + AGENT_START_MS;
      const runName = basename(run);
      const remotePoll = Boolean(options.otherMachine);
      const remoteCodex = remotePoll && on !== "win32" && kind === "codex";
      const failed = () => new AdapterError("agent_start_failed", `${kind} did not come up in pane ${paneId}`);
      // A shorter hc transport timeout can drop every attach. Cancel just this read and do not wait for the cancellation reply.
      const beforeDeadline = async <T>(read: (signal: AbortSignal) => Promise<T>): Promise<T> => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw failed();
        const cancel = new AbortController();
        const late = Promise.withResolvers<never>();
        const timer = setTimeout(() => { late.reject(failed()); cancel.abort(); }, remaining);
        try {
          const value = await Promise.race([read(cancel.signal), late.promise]);
          if (Date.now() >= deadline) throw failed();
          return value;
        } finally { clearTimeout(timer); }
      };
      const poll = () => remotePoll ? beforeDeadline((signal) => terminal(paneId, "agent_start_failed", signal)) : terminal(paneId);
      const sameLaunch = (t: Awaited<ReturnType<typeof terminal>>) => launching?.address === t.address
        && launching.pid === t.pid && launching.created_ms === t.created_ms && launching.identity === t.identity;
      let left = false;
      for (;;) {
        // a table that could not be read answers neither way
        const sampled = await poll();
        if (launching) {
          if (!sameLaunch(sampled)) throw failed();
          const job = startupJob(sampled);
          if (job !== null) {
            const now = await beforeDeadline((signal) => terminal(paneId, "agent_start_failed", signal));
            if (!sameLaunch(now)) throw failed();
            if (startupJob(now) === job) {
              // hc did not report this transition, so ask listeners for a fresh roster.
              invalidatePlaces(false);
              layoutChanged();
              return { type: "agent_started", pane_id: paneId };
            }
          }
        }
        const record = withJob(sampled);
        if (remoteCodex && !record.foreground && record.pid != null && (!reportedApp(record) || reportedApp(record) === "codex")) {
          const job = await remoteCodexJob(record.pid, async (argv) => {
            const ran = await beforeDeadline((signal) => hc.call("machine.exec", { argv, timeout: 1 }, undefined, signal).catch(() => null));
            return ran?.code === 0 && !ran.timed_out && !ran.truncated ? Buffer.from(ran.stdout, "base64").toString("utf8") : null;
          });
          if (job) {
            const now = await poll();
            if (now.address !== sampled.address || now.pid !== sampled.pid || now.created_ms !== sampled.created_ms || now.identity !== sampled.identity
              || (reportedApp(now) && reportedApp(now) !== "codex")
              || (now.foreground && (now.foreground.pid !== job.pid || now.foreground.name !== job.name))) throw failed();
            return { type: "agent_started", pane_id: paneId };
          }
        }
        // hc 0.1.21+ names the agent in front of a Windows shell itself: this PC's whole table is read only when it does not
        const named = on === "win32" ? inFront(record, on) : null;
        const programs = named && namesAgent(named.flat(), kind) ? named : await running(record, Math.max(500, deadline - Date.now()), on);
        if (programs?.length) {
          const installedHermes = kind === "hermes" && on !== "win32" && isHermesInstalledLauncher(record.foreground?.argv ?? []);
          const front = record.foreground;
          const started = kind === "cmd"
            ? !!front && isCmdProcess(front.argv?.length ? front.argv : [front.name])
            : installedHermes || namesAgent(programs.flat(), kind);
          if (started) {
            if (remotePoll && Date.now() >= deadline) throw failed();
            return { type: "agent_started", pane_id: paneId };
          }
          // a shell still reading its rc files puts programs of its own in front (conda, brew, a prompt's git) before
          // it reads the typed line (#5061): only one the line ran, or a command-not-found handler named for it
          // (`… -- amp`, `command not found: amp`), ends the start. A word naming the kind whole (`claude`,
          // `claude.exe`), not one only starting with it (`claude-tools`)
          left ||= on === "win32" || [front?.name ?? "", ...(front?.argv ?? [])].some((word) => word === run
            || word.split(/[\\/\s:]/).some((part) => part === runName || part.toLowerCase() === command || part.toLowerCase().startsWith(`${command}.`)));
        } else if (programs && left) throw new AdapterError("agent_start_failed", `${kind} did not start in pane ${paneId}`);
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw failed();
        await Bun.sleep(Math.min(100, remaining));
      }
    },
    async "pane.send_text"(params, hand, beforeWrite) {
      const text = params["text"];
      if (typeof text !== "string") throw new AdapterError("invalid_params", "text is required");
      const paneId = paneIdOf(params);
      await inTurn(paneId, () => type(paneId, text, hand, params["automatic"] === true, beforeWrite));
      return { type: "ok" };
    },
    async "pane.send_keys"(params, hand, beforeWrite) {
      const paneId = paneIdOf(params);
      const keys = Array.isArray(params["keys"]) ? params["keys"].filter((key): key is string => typeof key === "string") : [];
      await inTurn(paneId, async () => {
        // `direct`: the keys go now, on what the caller has just checked. hc would hold a named one until nobody has typed
        // for ~3 s, a paste right before it included, and then press it on whatever is there. Without sure bytes: by name
        if (params["direct"] === true && keys.some((key) => keyBytes(key) === null)) {
          const bytes = (modes: KeyboardModes) => {
            const each = keys.map((key) => keyBytes(key) ?? encodeChord(key, modes));
            return each.includes(null) ? null : each.join("");
          };
          if (await type(paneId, bytes, hand, params["automatic"] === true, beforeWrite)) return;
        }
        // in order: a run of printable characters typed at once, a run of named keys and chords
        // through hc, which encodes them for the program's current keyboard modes
        let typed = "";
        let named: string[] = [];
        const sendRun = async () => {
          if (typed) { await type(paneId, typed, hand, params["automatic"] === true, beforeWrite); typed = ""; }
          // hc holds a named key until nobody has typed for a moment (#6311): held until it answers
          if (named.length > 0) { await handOverHeld(hand, begin => hc.call("terminal.keys", { terminal: paneId, keys: named }, undefined, undefined, begin, hand.confirmWrite), lostAtHc, beforeWrite); named = []; }
        };
        for (const key of keys) {
          const bytes = keyBytes(key);
          if (bytes !== null ? named.length > 0 : typed !== "") await sendRun();
          if (bytes !== null) typed += bytes;
          else named.push(hcKeyName(key));
        }
        await sendRun();
      });
      return { type: "ok" };
    },
    async "agent.prompt"(params, hand, beforeWrite) {
      const paneId = paneIdOf(params, "target");
      const text = params["text"];
      if (typeof text !== "string") throw new AdapterError("invalid_params", "text is required");
      await inTurn(paneId, async () => {
        const pane = await paneOf(paneId, "agent_not_found");
        const current = await terminal(paneId, "agent_not_found");
        if (!pane.agent) throw new AdapterError("agent_not_found", `no agent in pane ${paneId}`);
        const force = agyPlanReview(effectiveStatus(current.status, current.records));
        // past hc's quiet pause, a send it still holds waits for a draft typed in the terminal (hc 0.1.20+), which the
        // person cannot send or clear from Ovis while this message holds the pane: hc is asked to drop it, and only
        // its own `cancelled` says nothing was typed. A send it had begun typing answers as usual
        const draftHeld = new AbortController();
        const asked = setTimeout(() => draftHeld.abort(), DRAFT_HOLD_MS);
        try {
          await handOverHeld(hand, begin => hc.call("terminal.send", { terminal: paneId, text, ...(force ? { force } : {}) }, 30_000, draftHeld.signal, begin, hand.confirmWrite), lostAtHc, beforeWrite);
        } catch (error) {
          if (error instanceof HcReplyError && error.kind === "cancelled") throw new AdapterError("input_draft", AGENT_INPUT_DRAFT_MESSAGE);
          throw error;
        } finally {
          clearTimeout(asked);
        }
      });
      return { type: "ok" };
    },
    // A new workspace or tab is a shell hc starts, labeled into place (LayoutStore `createWorkspace`, `createTab`).
    // A workspace given no folder starts at home, as herdr's does: hc would start it where this server runs (its install folder).
    async "workspace.create"(params, _hand, beforeWrite) {
      const pane = await guardedLayouts(beforeWrite).createWorkspace({ name: shellName(params), cwd: cwdOf(params) ?? startFolder(undefined), env: envOf(params), labels: moveLabel(params), direct: true });
      return { type: "workspace_created", ...pane };
    },
    async "tab.create"(params, _hand, beforeWrite) {
      // App and SDK writes carry the runtime guard. Check ownership in the same
      // read that selects their workspace, before starting the shell.
      const { tab, root_pane } = await guardedLayouts(beforeWrite).createTab(
        paneIdOf(params, "workspace_id"),
        { name: shellName(params), cwd: cwdOf(params), env: envOf(params), labels: moveLabel(params) },
        beforeWrite ? ownRead : read,
      );
      return { type: "tab_created", tab, root_pane };
    },
    async "pane.close"(params, _hand, beforeWrite) {
      await guardedLayouts(beforeWrite).close({ pane: paneIdOf(params) });
      return { type: "ok" };
    },
    async "tab.close"(params, _hand, beforeWrite) {
      await guardedLayouts(beforeWrite).close({ tab: paneIdOf(params, "tab_id") });
      return { type: "ok" };
    },
    async "workspace.close"(params, _hand, beforeWrite) {
      await guardedLayouts(beforeWrite).close({ workspace: paneIdOf(params, "workspace_id"), group: params["close_group"] === true });
      return { type: "ok" };
    },
    // A name Ovis gives is a label (LayoutStore `rename`).
    async "workspace.rename"(params) {
      const workspaceId = paneIdOf(params, "workspace_id");
      await layouts.rename({ workspace: workspaceId, name: nameOf(params) });
      return { type: "ok" };
    },
    async "tab.rename"(params) {
      const tabId = paneIdOf(params, "tab_id");
      await layouts.rename({ tab: tabId, name: nameOf(params) });
      return { type: "ok" };
    },
    async "pane.rename"(params) {
      const paneId = paneIdOf(params);
      const name = params["label"];
      if (name !== null && typeof name !== "string") throw new AdapterError("invalid_params", "label must be a string or null");
      await layouts.rename({ pane: paneId, name });
      return { type: "ok" };
    },
    // A split is one more shell and one edit of Ovis's document (LayoutStore `split`). hc has no focus to move: `focus` changes nothing.
    async "pane.split"(params) {
      const paneId = paneIdOf(params, "target_pane_id");
      const direction = params["direction"];
      if (direction !== "right" && direction !== "down") throw new AdapterError("invalid_params", "direction must be right or down");
      // a move from herdr (runtime-move-run.ts) names the folder the new side had there
      const cwd = typeof params["cwd"] === "string" && params["cwd"] !== "" ? params["cwd"] : undefined;
      const made = await layouts.split(paneId, direction, { cwd, labels: moveLabel(params) });
      return { pane: made };
    },
    async "layout.set_split_ratio"(params) {
      const tabId = paneIdOf(params, "tab_id");
      const path = params["path"];
      const ratio = params["ratio"];
      if (!Array.isArray(path) || !path.every((step) => typeof step === "boolean")) throw new AdapterError("invalid_params", "path must be a list of booleans");
      if (typeof ratio !== "number" || !Number.isFinite(ratio)) throw new AdapterError("invalid_params", "ratio must be a number");
      const { changed } = await layouts.edit(ratioEdit(tabId, path, ratio));
      if (!changed) throw new AdapterError("split_not_found", `tab ${tabId} has no split at that path`);
      return { type: "ok" };
    },
    async "pane.resize"(params) {
      const paneId = paneIdOf(params);
      const direction = paneDirection(params["direction"]);
      const amount = typeof params["amount"] === "number" && Number.isFinite(params["amount"]) ? params["amount"] : RESIZE_STEP;
      const { changed, reason } = await layouts.edit(resizeEdit(paneId, direction, amount));
      return { resize: await outcome(paneId, changed, reason) };
    },
    async "pane.swap"(params) {
      const source = typeof params["source_pane_id"] === "string" ? params["source_pane_id"] : paneIdOf(params);
      const explicit = typeof params["target_pane_id"] === "string" ? params["target_pane_id"] : null;
      const direction = explicit === null ? paneDirection(params["direction"]) : null;
      const { changed, reason, target } = await layouts.edit(swapEdit(source, explicit, direction));
      return { swap: { ...(await outcome(source, changed, reason)), target_pane_id: target } };
    },
    async "pane.zoom"(params) {
      const paneId = paneIdOf(params);
      const mode = params["mode"] ?? "toggle";
      if (mode !== "toggle" && mode !== "on" && mode !== "off") throw new AdapterError("invalid_params", "mode must be toggle, on or off");
      const { changed, reason } = await layouts.edit(zoomEdit(paneId, mode));
      const after = await outcome(paneId, changed, reason);
      return { zoom: { ...after, zoomed: after.layout.zoomed } };
    },
    // Order lives in Ovis's document; Other terminals and a helper's tab follow what they follow
    async "tab.move"(params) {
      const { workspace } = await layouts.moveTab(paneIdOf(params, "tab_id"), params["insert_index"]);
      return { type: "tab_list", tabs: (await freshSnapshot()).tabs.filter((candidate) => candidate.workspace_id === workspace) };
    },
    async "workspace.move"(params) {
      await layouts.moveWorkspace(paneIdOf(params, "workspace_id"), params["insert_index"]);
      return { type: "ok" };
    },
    // A pane goes to a new tab of another workspace by its labels alone (LayoutStore `moveToNewTab`), or
    // beside another pane: of its own tab in one edit of the document (moveBesideEdit), where herdr moves
    // only into another tab (client.ts `paneMoveBeside`), and of another tab by its labels, then that edit
    // (LayoutStore `moveIntoTab`). `new_tab` and `tab` are the destinations Ovis asks for.
    async "pane.move"(params, _hand, beforeWrite) {
      const paneId = paneIdOf(params);
      const destination = params["destination"];
      /** the tab and workspace the pane left (`left`, as it was before) when they are gone after its move */
      const closed = (after: SessionSnapshot, left: PaneInfo | null) => ({
        closed_tab_id: left && !after.tabs.some((tab) => tab.tab_id === left.tab_id) ? left.tab_id : null,
        closed_workspace_id: left && !after.workspaces.some((candidate) => candidate.workspace_id === left.workspace_id) ? left.workspace_id : null,
      });
      if (isRecord(destination) && destination["type"] === "tab") {
        const targetId = paneIdOf(destination, "target_pane_id");
        const split = destination["split"];
        if (split !== "right" && split !== "down") throw new AdapterError("invalid_params", "split must be right or down");
        const tabId = paneIdOf(destination, "tab_id");
        const within = await layouts.edit(moveBesideEdit(paneId, tabId, targetId, split));
        const left = within.reason === "cross_tab" ? await layouts.moveIntoTab(paneId, tabId, targetId, split) : null;
        const after = await freshSnapshot();
        const moved = after.panes.find((candidate) => candidate.pane_id === paneId);
        if (!moved) throw new AdapterError("pane_not_found", `pane ${paneId} not found`);
        const changed = within.changed || left !== null;
        return { move_result: { changed, reason: changed ? null : within.reason, pane: moved, ...closed(after, left) } };
      }
      if (!isRecord(destination) || destination["type"] !== "new_tab") throw new AdapterError("unsupported", "herdr-core moves a pane only to a new tab or beside another pane");
      const workspaceId = paneIdOf(destination, "workspace_id");
      const tabName = typeof destination["label"] === "string" ? destination["label"] : "";
      const pane = await guardedLayouts(beforeWrite).moveToNewTab(paneId, workspaceId, tabName);
      const after = await freshSnapshot();
      const moved = after.panes.find((candidate) => candidate.pane_id === paneId);
      if (!moved) throw new AdapterError("internal", `hc relabeled ${paneId}, but it is not in the snapshot`);
      return { move_result: { pane: moved, ...closed(after, pane) } };
    },
  };

  methods["worktree.list"] = async (params) => {
    const { shown, repository } = await inRepository(paneIdOf(params, "workspace_id"));
    const open = await openWorkspaces(shown, repository);
    return {
      source: { repo_key: repository.repo_key, repo_name: repository.repo_name, repo_root: repository.repo_root, source_checkout_path: repository.checkout, source_workspace_id: open.get(repository.repo_root) ?? null },
      worktrees: repository.checkouts.map((checkout) => infoOf(repository, checkout, open)),
    };
  };
  methods["worktree.create"] = async (params, _hand, beforeWrite) => {
    if (params["expected_core"] !== undefined && params["expected_core"] !== (await hc.hello()).core.id) {
      throw new AdapterError("worktree_other_core", "The Ovis server serves another core");
    }
    const workspaceId = paneIdOf(params, "workspace_id");
    const branch = textOf(params, "branch");
    if (!branch) throw new AdapterError("invalid_params", "branch is required");
    const base = textOf(params, "base");
    const initial = await inRepository(workspaceId);
    return oneAtATimeFor(initial.repository.repo_key, async (waited) => {
      const { shown, terminals, repository } = waited ? await inRepository(workspaceId) : initial;
      if (params["expected_repo"] !== undefined && params["expected_repo"] !== repository.repo_key) {
        throw new AdapterError("worktree_target_changed", "The workspace no longer names the selected repository");
      }
      // as herdr: a worktree starts from the repository's own checkout, which the caller can ask instead
      if (repository.checkout !== repository.repo_root) throw new AdapterError("linked_worktree_source", `workspace ${workspaceId} is on a linked checkout of ${repository.repo_name}`);
      const path = typeof params["path"] === "string" && params["path"] !== "" ? params["path"] : defaultCheckoutPath(repository.repo_name, branch);
      // Parallelize ref checks: commit existence on HEAD/base, whether branch exists, and the starting commit OID.
      const [baseStart, existingRef, branchStart] = await Promise.all([
        git(repository.repo_root, ["rev-parse", "--verify", "--end-of-options", `${base || "HEAD"}^{commit}`], { optionalLocks: true }),
        git(repository.repo_root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { optionalLocks: true }),
        git(repository.repo_root, ["rev-parse", "--verify", "--end-of-options", `refs/heads/${branch}^{commit}`], { optionalLocks: true }),
      ]);
      // a repository with no commit has nothing to start from: newer git would make an orphan branch, herdr refuses in git's words
      if (!base && !baseStart.ok) throw new AdapterError("worktree_create_failed", "fatal: invalid reference: HEAD");
      // an existing branch is checked out as it is, whatever base was asked (as herdr and the dialog say); a new one starts from `base`, or from HEAD
      const existing = existingRef.ok;
      const start = existing ? branchStart : baseStart;
      beforeWrite?.();
      const added = await git(repository.repo_root, existing ? ["worktree", "add", "--", path, branch] : ["worktree", "add", "-b", branch, "--", path, ...(base ? [base] : [])]);
      if (!added.ok) throw new AdapterError("worktree_create_failed", added.stderr || `git could not add a worktree at ${path}`);
      invalidateRepositoryCache(repository.repo_key);
      const checkout = realPath(path);
      // A different Git client can edit the checkout or move its branch during shell startup.
      // Only undo our own clean checkout, and delete a new ref only at the commit we started from.
      const opened = await openCheckout(shown, terminals, repository, checkout, textOf(params, "label") ?? worktreeFolder(branch), beforeWrite).catch(async (error: unknown) => {
        const ref = `refs/heads/${branch}`;
        const remove = async () => {
          const [name, head, status] = await Promise.all([
            git(checkout, ["symbolic-ref", "--quiet", "HEAD"], { optionalLocks: true }),
            git(checkout, ["rev-parse", "--verify", "HEAD"], { optionalLocks: true }),
            git(checkout, ["status", "--porcelain", "--ignored"], { optionalLocks: true }),
          ]);
          if (!name.ok || name.stdout.trim() !== ref) return false;
          if (!start.ok || !head.ok || head.stdout.trim() !== start.stdout.trim()) return false;
          if (!status.ok || status.stdout) return false;
          return (await git(repository.repo_root, ["worktree", "remove", "--", checkout])).ok;
        };
        if (!await remove().catch(() => false)) {
          throw new AdapterError("worktree_checkout_retained", `Could not open a workspace. Check the retained checkout at ${checkout} (branch ${branch}) before retrying.`);
        }
        invalidateRepositoryCache(repository.repo_key);
        if (!existing) {
          const removed = await git(repository.repo_root, ["update-ref", "--no-deref", "-d", ref, start.stdout.trim()]).catch(() => null);
          if (!removed?.ok) throw new AdapterError("worktree_branch_retained", `Removed the checkout at ${checkout}. Check the retained branch ${branch} before retrying.`);
        }
        throw error;
      });
      const made: Checkout = { path: checkout, branch, is_bare: false, is_detached: false, is_prunable: false };
      return { type: "worktree_created", ...opened, worktree: infoOf(repository, made, new Map([[checkout, opened.workspace.workspace_id]])) };
    });
  };
  methods["worktree.open"] = async (params, _hand, beforeWrite) => {
    const workspaceId = paneIdOf(params, "workspace_id");
    // a path is taken as git names it, spaces and all
    const path = typeof params["path"] === "string" && params["path"] !== "" ? params["path"] : undefined;
    const branch = textOf(params, "branch");
    if (!path && !branch) throw new AdapterError("invalid_params", "path or branch is required");
    const initial = await inRepository(workspaceId);
    return oneAtATimeFor(initial.repository.repo_key, async (waited) => {
      const { shown, terminals, repository } = waited ? await inRepository(workspaceId) : initial;
      const wanted = path ? realPath(path) : null;
      const matches = repository.checkouts.filter((checkout) => (wanted ? checkout.path === wanted : checkout.branch === branch));
      if (matches.length === 0) throw new AdapterError("worktree_not_found", `no checkout of ${repository.repo_name} at ${path ?? branch}`);
      if (matches.length > 1) throw new AdapterError("ambiguous_worktree_branch", `more than one checkout of ${repository.repo_name} has ${branch}`);
      const checkout = matches[0]!;
      const open = await openWorkspaces(shown, repository);
      const already = open.get(checkout.path);
      if (already) {
        const workspace = shown.workspaces.find((candidate) => candidate.workspace_id === already)!;
        const tab = shown.tabs.find((candidate) => candidate.tab_id === workspace.active_tab_id)!;
        const root_pane = shown.panes.find((pane) => pane.tab_id === tab.tab_id)!;
        return { type: "worktree_opened", workspace, tab, root_pane, worktree: infoOf(repository, checkout, open), already_open: true };
      }
      const opened = await openCheckout(shown, terminals, repository, checkout.path, textOf(params, "label") ?? (checkout.branch ? worktreeFolder(checkout.branch) : basename(checkout.path)), beforeWrite, open);
      return { type: "worktree_opened", ...opened, worktree: infoOf(repository, checkout, new Map([[checkout.path, opened.workspace.workspace_id]])), already_open: false };
    });
  };
  methods["worktree.remove"] = async (params) => {
    if (params["expected_core"] !== undefined && params["expected_core"] !== (await hc.hello()).core.id) {
      throw new AdapterError("worktree_other_core", "The Ovis server serves another core");
    }
    const workspaceId = paneIdOf(params, "workspace_id");
    const initial = await ownRead();
    const initialWorkspace = initial.shown.workspaces.find((candidate) => candidate.workspace_id === workspaceId);
    if (!initialWorkspace) throw new AdapterError("workspace_not_found", `workspace ${workspaceId} not found`);
    const initialFacts = initialWorkspace.worktree;
    if (!initialFacts?.is_linked_worktree) throw new AdapterError("not_linked_worktree", `workspace ${workspaceId} is not a linked worktree`);
    return oneAtATimeFor(initialFacts.repo_key, async (waited) => {
      const { shown, terminals, gitIds, started } = waited ? await ownRead() : initial;
      const workspace = shown.workspaces.find((candidate) => candidate.workspace_id === workspaceId);
      if (!workspace) throw new AdapterError("workspace_not_found", `workspace ${workspaceId} not found`);
      const facts = workspace.worktree;
      if (!facts?.is_linked_worktree) throw new AdapterError("not_linked_worktree", `workspace ${workspaceId} is not a linked worktree`);
      if ((params["expected_checkout"] !== undefined && params["expected_checkout"] !== facts.checkout_path)
        || (params["expected_repo"] !== undefined && params["expected_repo"] !== facts.repo_key)) {
        throw new AdapterError("worktree_target_changed", "The workspace no longer names the confirmed checkout");
      }
      // only this workspace closes with the checkout: another one open on it, or with a terminal in it
      // (started there or gone there since), would be left in a deleted folder
      const inCheckout = (folder: string | null | undefined): boolean => {
        if (!folder) return false;
        // git names the checkout by its real path; a terminal may have started through a link to it
        const below = relative(facts.checkout_path, realPath(folder));
        return below === "" || (below !== ".." && !below.startsWith(`..${sep}`) && !isAbsolute(below));
      };
      const sharing = shown.workspaces.filter((candidate) => candidate.workspace_id !== workspaceId && (candidate.worktree?.checkout_path === facts.checkout_path
        || shown.panes.some((pane) => pane.workspace_id === candidate.workspace_id && (inCheckout(pane.cwd) || inCheckout(started.get(pane.pane_id))))));
      if (sharing.length > 0) throw new AdapterError("worktree_in_use", `${facts.checkout_path} is also open in ${sharing.map((candidate) => JSON.stringify(candidate.label)).join(", ")}: close ${sharing.length === 1 ? "that workspace" : "those workspaces"} first`);
      // Reuse `terminals` from `ownRead()` for gitId lookup while running live rev-parse (`checkoutFactsOf`) in parallel.
      const listed = new Map(terminals.map((entry) => [entry.address, entry]));
      const workspacePanes = shown.panes.filter((candidate) => candidate.workspace_id === workspaceId);
      const readGitId = async (): Promise<string | null> => {
        for (const pane of workspacePanes) {
          const entry = listed.get(pane.pane_id);
          const labels = entry ? entry.labels : (await terminal(pane.pane_id)).labels;
          const id = labeledWorktree(labels)?.gitId ?? null;
          if (id) return id;
        }
        return gitIds.get(workspaceId) ?? null;
      };
      // the folder the label names must still be a linked checkout of that repository, not one moved away or replaced by another
      const [now, gitId] = await Promise.all([
        checkoutFactsOf(facts.checkout_path).catch(() => null),
        readGitId(),
      ]);
      const nowGitId = now ? gitDirIdentity(now.git_dir) : null;
      if (params["expected_git_id"] !== undefined && (!now || params["expected_git_id"] !== nowGitId)) {
        throw new AdapterError("worktree_target_changed", "The confirmed checkout was replaced");
      }
      if (!now || now.facts.repo_key !== facts.repo_key || now.facts.checkout_path !== facts.checkout_path || !now.facts.is_linked_worktree || (gitId !== null && nowGitId !== gitId)) {
        throw new AdapterError("worktree_not_found", `${facts.checkout_path} is no longer a worktree of ${facts.repo_name}`);
      }
      const force = params["force"] === true;
      const locked = existsSync(join(now.git_dir, "locked"));
      const hasSubmodules = existsSync(join(facts.checkout_path, ".gitmodules")) || existsSync(join(now.git_dir, "modules"));
      let useGitRemove = locked || hasSubmodules;
      if (!useGitRemove && !force) {
        // Check cleanliness before moving anything: a dirty worktree leaves the workspace open.
        const status = await git(facts.checkout_path, ["status", "--porcelain"], { optionalLocks: true });
        if (!status.ok) {
          useGitRemove = true;
        } else if (status.stdout !== "") {
          throw new AdapterError("dirty_worktree_requires_force", `fatal: '${facts.checkout_path}' contains modified or untracked files, use --force to delete it`);
        }
      }
      if (!useGitRemove) {
        // Targeted fast path: verify `now.git_dir` sits directly under `<repo_key>/worktrees/`,
        // atomically rename the checkout to a sibling hidden trash path (~0.2ms so existsSync === false),
        // remove ONLY this worktree's admin entry (never pruning unrelated worktrees), verify removal,
        // and unlink the trash directory asynchronously in the background.
        const worktreesAdminParent = realPath(join(facts.repo_key, "worktrees"));
        const targetAdminDir = realPath(now.git_dir);
        const isScopedAdminDir = dirname(targetAdminDir) === worktreesAdminParent && targetAdminDir !== worktreesAdminParent;
        if (isScopedAdminDir) {
          const trash = join(dirname(facts.checkout_path), `.ovis-trash-${process.pid}-${crypto.randomUUID()}`);
          const renamed = await rename(facts.checkout_path, trash).then(() => true, () => false);
          if (renamed) {
            try {
              await rm(targetAdminDir, { recursive: true, force: false });
              if (existsSync(targetAdminDir)) throw new Error(`worktree metadata still present at ${targetAdminDir}`);
            } catch (error) {
              await rename(trash, facts.checkout_path).catch(() => {});
              const detail = error instanceof Error ? error.message : String(error);
              throw new AdapterError("worktree_remove_failed", `git could not remove metadata for ${facts.checkout_path}: ${detail}`);
            }
            void rm(trash, { recursive: true, force: true }).catch(() => {});
          } else {
            useGitRemove = true;
          }
        } else {
          useGitRemove = true;
        }
      }
      if (useGitRemove) {
        // git refuses a checkout with changes or locks before it deletes anything: the workspace stays open then
        const removed = await git(facts.repo_root, ["worktree", "remove", ...(force ? ["--force"] : []), "--", facts.checkout_path]);
        if (!removed.ok) throw new AdapterError(/contains modified or untracked files/u.test(removed.stderr) ? "dirty_worktree_requires_force" : "worktree_remove_failed", removed.stderr || `git could not remove ${facts.checkout_path}`);
      }
      invalidateRepositoryCache(facts.repo_key);
      await layouts.end(workspacePanes.map((pane) => pane.pane_id));
      return { type: "worktree_removed", workspace_id: workspaceId, path: facts.checkout_path, forced: force };
    });
  };

  methods["worktree.create_checked"] = methods["worktree.create"];
  methods["worktree.remove_checked"] = methods["worktree.remove"];
  const STRUCTURAL_WRITES = new Set([
    "workspace.create", "tab.create", "pane.close", "tab.close", "workspace.close",
    "workspace.rename", "tab.rename", "pane.rename", "pane.split", "layout.set_split_ratio",
    "pane.resize", "pane.swap", "pane.zoom", "tab.move", "workspace.move", "pane.move",
    "worktree.create", "worktree.create_checked", "worktree.open", "worktree.remove", "worktree.remove_checked",
  ]);
  const INPUT_WRITES = new Set(["pane.send_text", "pane.send_keys", "agent.prompt", "agent.start"]);
  return async (request) => {
    const method = methods[request.method];
    // git runs here, and another machine's checkouts are there
    if (options.otherMachine && request.method.startsWith("worktree.")) return { error: { code: "unsupported", message: "worktrees open only on the PC that runs Ovis" } };
    if (!method) return { error: { code: "unsupported", message: `${request.method} is not available on herdr-core` } };
    const isStructural = STRUCTURAL_WRITES.has(request.method);
    const isWrite = isStructural || INPUT_WRITES.has(request.method);
    try {
      return { result: await method(request.params, request.handOff ?? UNNAMED, request.beforeWrite) };
    } catch (error) {
      // a HerdrError is the caller's own refusal at the write gate (a card no longer asking, wire.ts): its code as it is
      if (error instanceof AdapterError || error instanceof WorktreeError || error instanceof HerdrError) return { error: { code: error.code, message: error.message } };
      if (error instanceof HcError) return { error: { code: herdrCode(error, "pane_not_found"), message: error.message } };
      // what failed is the server's own business: its log has it, the caller a plain reason
      console.error(`herdr-core adapter: ${request.method} failed:`, error);
      return { error: { code: "internal", message: `herdr-core could not answer ${request.method}` } };
    } finally {
      if (isWrite) invalidatePlaces(isStructural);
    }
  };
}

function paneDirection(value: unknown): PaneDirection {
  if (value !== "left" && value !== "right" && value !== "up" && value !== "down") throw new AdapterError("invalid_params", "direction must be left, right, up or down");
  return value;
}
