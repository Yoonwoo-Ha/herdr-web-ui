import "./platform/adopt-legacy-env.ts";
import { LAUNCHED_BY_RUST } from "./platform/launcher-channel.ts";
import { launcherUpdates } from "./services/updates/launcher-updates.ts";
import { claimServerState, machineEngine, machineFailure, machineHerdrBinary, machineSnapshot, machineSocket, machineSocketRefusal, machineUnauthorized, MACHINE_DIRECT_CARRIER_ENABLED, ownerSocketPath } from "./services/machines/machine-profile.ts";
import { ProfileFolderError, profileFolderRefusal } from "./platform/profile-marker.ts";
import { refuseStart, tellRefusal } from "./platform/start-refusal.ts";
import { holdForLife, OwnerGuardBusy } from "./platform/owner-guard.ts";
import { fleetPreview } from "./platform/preview.ts";
import { askTarget, createCore, serverPorts, StoppedSessions, type SocketData } from "./core/index.ts";
import { ClientConnectionLog } from "./routes/client-connection-log.ts";
import { RequestLog } from "./routes/request-log.ts";
import { AuditLog } from "./services/access/audit-log.ts";
import { RelayReceiptIds } from "./services/machines/machine-relay.ts";
import { nextHost } from "./services/machines/next-pcs.ts";
import { randomUUID } from "node:crypto";
import { OrderSequence } from "./platform/order-sequence.ts";
import { stateDirNames } from "./platform/update-state.ts";
import { accessSync, chmodSync, constants, lstatSync, rmSync, statSync } from "node:fs";
import { serverUrl } from "./herdr-core/core-lock.ts";
import { nextOvis } from "./herdr-core/next.ts";
import { appBuild } from "./services/updates/app-revision.ts";
import { dirname, join } from "node:path";
import type { PendingMessage, SessionSnapshot } from "../../packages/protocol/protocol.ts";
import { DEFAULT_PORT } from "../../packages/protocol/protocol.ts";
import { isLoopbackBind, lanExposed } from "./services/access/access.ts";
import { DeviceStore, markBeforeMove } from "./services/access/devices.ts";
import { readDeviceRegistry, type StoredDevice } from "./services/access/device-registry.ts";
import { PreferenceStore } from "./services/preferences.ts";
import { readOmpHeldFilesSetting } from "./agents/omp/omp.ts";
import { readAgentAliases, useApprovalHub } from "./panes/agent-launch.ts";
import { ApprovalHub, relayCommand } from "./approvals/hub.ts";
import { useTerminalCommandDeps } from "./pane-models/type-command.ts";
import { endLeftoverAcpKeepers } from "./services/acp-leftovers.ts";

import { agentDriver, driverApprovals } from "./agents/agent-driver.ts";
import { CodexServers, codexSession } from "./approvals/codex-servers.ts";
import { SeenStore } from "./services/notify/seen.ts";
import { BrowserControls } from "./services/browser/browser-control.ts";
import { ownChromes } from "./services/browser/own-reached.ts";
import { BrowserPanels } from "./services/browser/browser-panels.ts";
import { handsOf } from "./services/browser/page-hands.ts";
import { AGENT_BROWSER_DIR, AgentBrowser } from "./services/browser/headless-page.ts";
import { virtualScreen } from "./services/browser/virtual-screen.ts";
import { ensureManagedChrome } from "./services/browser/managed-chrome.ts";
import { nextPages } from "./services/browser/next-pages.ts";
import type { SeenFinish } from "../../packages/protocol/seen.ts";
import { TailnetIdentitySource } from "./services/access/tailscale.ts";
import { SHELL_AGENTS, ShellAgentLocator } from "./agents/shell-agents.ts";
import { AgentDetector, catalogLocator, defaultLoginProbe } from "./panes/agent-catalog-detect.ts";
import { InstalledLookup } from "./platform/installed-lookup.ts";
import { agentCatalogFor } from "./routes/agent-catalog-routes.ts";
import { AGENT_CATALOG, catalogPlatform } from "../../packages/protocol/agent-catalog.ts";
import { AgentInstaller } from "./panes/agent-catalog-install.ts";
import { herdrSocketPath, ping } from "./herdr/client.ts";
import { coreComesUp, coreConnection, coreRestoreScreen, coreSeenMarker, hcBin, hcMachine, runtime, type RuntimeAgents, setRuntime, startCoreConfig, startRuntime, stopServedRuntime } from "./herdr-core/runtime.ts";
import { typedAgentsKeeper } from "./herdr-core/typed-agents.ts";
import { platformProcesses, ResumeReports } from "./agents/resume-report.ts";
import { opencodeDatabasePath, opencodeRootSessions, opencodeSessionsTitled, opencodeTabsOn } from "./agents/opencode/opencode.ts";
import { processEnvironment } from "./agents/letta/letta-store.ts";
import { capabilities } from "./runtime/capabilities.ts";
import { chooseRuntime, runtimeService, runtimeTraces, type RuntimeChoice, type RuntimeService } from "./herdr-core/runtime-choice.ts";
import { retryCore, startChosenRuntime } from "./herdr-core/runtime-start.ts";
import { answeredTerminalEnv } from "./herdr-core/terminal-env.ts";
import { moveService, type HcInstaller } from "./services/machines/runtime-move-service.ts";
import { moveLockPath } from "./services/machines/runtime-move-lock.ts";
import { bridgePins } from "./herdr-core/pin-label.ts";
import { herdrCoreFacts, rediscoverHc } from "./herdr-core/discovery.ts";
import { HC_RELEASE, hcInstallTarget, installHc } from "./herdr-core/install.ts";
import { giveOvisCommand } from "./services/ovis-command.ts";
import { userHome } from "../../packages/protocol/user-home.ts";
import { LOCAL_MACHINE, paneStorageId, type RuntimeFallback } from "../../packages/protocol/machines.ts";
import { lastPressOf, sharedPreferencesBody } from "../../packages/protocol/preferences.ts";
import { paneAlertsMuted } from "../../packages/protocol/notify-policy.ts";
import { defaultStateDir } from "./services/notify/push.ts";
import { mergeSiblingState, recordedLegacyCredential, siblingStateDir } from "./services/state-merge.ts";
import { mergeTailnetNodes, TailnetNodes } from "./services/access/tailnet-nodes.ts";
import { OpenCodePromptState } from "./agents/opencode/opencode-prompt.ts";
import { noteHookCommand, readHeldApprovals } from "./panes/command-sends.ts";
import { readToldModes } from "./panes/conversation.ts";
import { herdrLifetime } from "./panes/finishes.ts";
import { publishConversationDelta } from "./agents/common/conversation-delta.ts";
import { connectUpdater } from "./services/updates/update-api.ts";
import { HerdrUpdater } from "./services/updates/herdr-update.ts";
import { RelayService } from "./relay/service.ts";
import { AccountMailbox, accountServiceUrl, passAccountService } from "./account/mailbox.ts";
import { PcAccountState } from "./account/pc-binding.ts";
import { inspectSavedServerId, relayIdentityPath } from "./relay/identity.ts";
import { snapshotPorts } from "./account/snapshot-ports.ts";
import { mergeLocalRevokes, migrateAccountState } from "./account/legacy-state.ts";
import { checkStateFolder, claimStateFolder, heldStateFolderPath, realStateDirectory, refuseStateSettings, type StateFolderHold, StateFolderRefusal, stateFolderEntry, stateFolderRefusal } from "./platform/state-folder.ts";
import { deviceStoreRows } from "./account/device-store-rows.ts";
import { mergeAccountState } from "./account/account-merge.ts";
import { openAccountMove } from "./account/account-move-open.ts";
import { openPcAccountSocket } from "./account/recovery-server.ts";
import { JoinNotices } from "./services/access/join-notices.ts";
import { nextCounts } from "./services/next-counts.ts";
import { nextTasks } from "./services/next-handed.ts";
import { nextSettings } from "./services/next-settings.ts";
import { carryPin, lockedBefore, nextPins } from "./services/next-pins.ts";
import { nextStopped } from "./services/next-stopped.ts";
import { Telemetry } from "./services/telemetry.ts";
import { UsageService } from "./services/usage/usage.ts";
import { goesOnWith } from "../../packages/wire/preferences.ts";
import { concealed } from "../../packages/wire/secrets.ts";
import { createSystemSampler } from "./services/system-stats.ts";
import { keepsAwake } from "./services/power/keep-awake.ts";
import { awakeHold } from "./platform/awake-hold.ts";
import { powerSource } from "./platform/power-source.ts";
import { CLIProxyService } from "./services/usage/cliproxy.ts";
import { CLIProxyRoutes } from "./routes/cliproxy-routes.ts";
import { UsageLoginService } from "./services/usage/usage-login.ts";
import { systemUsageContext } from "./services/usage/usage-system.ts";
import { UsageAccountList } from "./services/usage/usage-account-list.ts";
import { homedir } from "node:os";
import { installAgentSkills } from "./services/agent-skills.ts";
import { loopbackRelay, registerBridge, relayTarget } from "./services/machines/bridge.ts";
import { PiSessionReader } from "./agents/pi/pi-session-metadata.ts";
import { herdrConfigPath } from "../../packages/hc/config-file.ts";
import { hasGit } from "../../packages/hc/git.ts";
import { HerdrSidebarConfig, snapshotWithoutHiddenTokens } from "./herdr-host/herdr-sidebar.ts";
import { readHerdrUi } from "./herdr-host/herdr-ui.ts";
import { closeCodexDaemonSources } from "./agents/codex/codex-daemon.ts";
import { defaultCodexHome } from "./agents/codex/codex-home.ts";
import { holdOpenCodeNative } from "./panes/opencode-native.ts";
import { holdCommandHistory } from "./agents/claude/claude-command-history.ts";
import { holdFilePool } from "./platform/file-pool.ts";
import { accessEnds, alertAccess, choicesOf, deviceOf, wishesOf } from "./routes/next-routes.ts";
import { handleRequest, type RequestServices, type ServerContext } from "./routes/dispatch.ts";
import type { ServerOptions } from "./routes/server-options.ts";
import { catalogLocate, startSideQuestions } from "./panes/side-question.ts";
import { omoIn, proving } from "./panes/next-held.ts";
import { lanHttpsCertificate, lanHttpsConfig, privateLanAddresses, privateLanPeer } from "./services/access/lan-https.ts";

export const SUBMIT_DELAY_MS = 120;
/**
 * herdr holds a lone ESC typed through the attach pty ~150ms (measured) to tell it from
 * an Alt+key: a composer message waits this long after the pane's last keystroke, so a
 * Stop tapped just before Send still reaches the pane first.
 */
export const TYPED_SETTLE_MS = 300;
/**
 * A terminal key (WS `keys`) goes through herdr's RPC, around the attach pty: it waits this long
 * after the pane's last pty keystroke so it never overtakes typing on its way through the
 * sidecar and the attach, and the whole TYPED_SETTLE_MS when that keystroke ended in an ESC
 * herdr may still be holding. Short enough that a held arrow between typed letters shows no lag.
 */
export const KEY_SETTLE_MS = 40;
/**
 * Nothing of a composer message is typed once this long has passed since it reached the
 * server (it can wait behind a stalled one in the pane's queue): it answers submit_timeout
 * instead. A send that starts in time ends within two more 10s RPCs, before the client
 * stops waiting (SUBMIT_TIMEOUT_MS in apps/web/src/lib/ws.ts), so a message it gave up on never
 * reaches the pane later.
 */
export const SUBMIT_DEADLINE_MS = 45_000;
const DRAFT_CLEAR_WAIT_MS = 1_500;
const DRAFT_CLEAR_POLL_MS = 50;
const SHUTDOWN_DRAIN_MS = 4_000;


/**
 * What Bun.serve admits before a route runs (64 MiB). The ~55.9 MB body of a 40 MiB file is under it,
 * so the attachment route answers it with its JSON reason. The browser refuses a file over
 * MAX_ATTACHMENT_BYTES before it uploads (apps/web/src/lib/api.ts), so only a non-browser client that sends
 * more than this can still see Bun's own empty 413.
 */
const BUN_BODY_CEILING = 64 * 1024 * 1024;

export function herdrCoreInstaller(): HcInstaller {
  return {
    command: () => giveOvisCommand(),
    offer: () => hcInstallTarget() !== null && herdrCoreFacts()?.version === null ? { version: HC_RELEASE.version } : null,
    install: async () => {
      const installed = await installHc({ home: userHome() });
      if ((await rediscoverHc()) === null) {
        installed.undo();
        throw new Error("herdr-core was installed, but Ovis does not find it; it was taken out again");
      }
    },
  };
}

/** what herdr-core reads off this PC's agents (herdr-core/runtime.ts RuntimeAgents) */
export const herdrCoreAgents: RuntimeAgents = {
  codexSession,
  adapter: {
    opencodeTitled: (title) => opencodeSessionsTitled(opencodeDatabasePath(), title),
    opencodeRoots: (ids, pid) => opencodeTabsOn((pid === null ? null : processEnvironment(pid)) ?? process.env) ? [] : opencodeRootSessions(opencodeDatabasePath(), ids),
  },
  resumeReports: (hc, platform) => {
    const processes = platformProcesses(platform);
    return processes === null ? null : new ResumeReports({ hc, processes });
  },
};

export interface ServerInstance {
  readonly context: ServerContext;
  port: number;
  hostname: string;
  lanHttps: { port: number; addresses: readonly string[]; sha256: string } | null;
  statusReady: Promise<void>;
  focusReady: Promise<void>;
  alertsSettled: () => Promise<void>;
  warmAgentCatalog: () => void;
  queueFirstMessage: (paneId: string, text: string, kind: string, requester?: string | null, launchedPid?: number | null) => Promise<PendingMessage>;
  stop: () => Promise<void>;
}

/** whether this process may look up names inside `dir` (search permission), as reading its identity file needs */
const searchable = (dir: string): boolean => {
  try { accessSync(dir, constants.X_OK); return true; } catch { return false; }
};

type SiblingIdentityCheck =
  | { kind: "same"; ownId: string | undefined; otherId: string | undefined }
  | { kind: "different" }
  | { kind: "unreadable"; reason: string };

/**
 * Compares this folder's saved relay identity with a candidate sibling's without creating or
 * modifying either file. Only an absent identity (`missing`) or matching `server_id` counts as the
 * same install; an identity file that exists yet cannot be read or parsed proves nothing and is
 * reported as `unreadable` so the sibling is neither repaired, migrated, nor merged and paired
 * devices stay out until it is fixed or removed.
 */
function compareSiblingIdentity(stateDir: string, other: string): SiblingIdentityCheck {
  const mine = inspectSavedServerId(stateDir);
  const theirs = inspectSavedServerId(other);
  if (theirs.kind === "unreadable") {
    const both = mine.kind === "unreadable"
      ? `, and this folder's relay identity file ${relayIdentityPath(stateDir)} cannot be read (${mine.reason})`
      : "";
    return {
      kind: "unreadable",
      reason: `its relay identity file ${relayIdentityPath(other)} cannot be read (${theirs.reason})${both}. Restore or fix it, or remove ${other} if it is not this install's`,
    };
  }
  if (mine.kind === "unreadable") {
    return {
      kind: "unreadable",
      reason: `this folder's relay identity file ${relayIdentityPath(stateDir)} cannot be read (${mine.reason}), so the two folders cannot be matched. Restore or fix ${relayIdentityPath(stateDir)}`,
    };
  }
  if (mine.kind === "id" && theirs.kind === "id" && mine.id !== theirs.id) return { kind: "different" };
  return {
    kind: "same",
    ownId: mine.kind === "id" ? mine.id : undefined,
    otherId: theirs.kind === "id" ? theirs.id : undefined,
  };
}

/**
 * What this server may do with the install's other state folder `dir`, a real folder of this account's (another
 * account's is no folder of this install, and the caller leaves it alone first): merge from it and write to it (`use`)
 * when it passes a server's own check (checkStateFolder, which repairs one of the owner's it may not read as the server's
 * own folder is repaired). One that another Ovis serving herdr-core holds, or whose hold cannot be checked, is left alone, but a
 * removal of a device recorded there alone cannot be read: `refused` says why and what to do, and the caller keeps
 * paired devices and tailnet sign-ins out where the folder is this install's own.
 */
function siblingStatus(dir: string): { use: boolean; refused: string | null } {
  try { checkStateFolder(dir); return { use: true, refused: null }; }
  catch (error) {
    if (!(error instanceof StateFolderRefusal)) throw error;
    return { use: false, refused: error.message };
  }
}

// Legacy cleanup and a sibling merge can both remove a row or its origin. Check each folder's
// own numbers first, while they can still show that its counter is missing or behind (P21, S29).
function checkedAccount(dir: string): PcAccountState {
  const registry = readDeviceRegistry(join(dir, "devices.json"), false);
  const account = PcAccountState.open(dir);
  if (registry.kind === "ok") account.checkRows(registry.devices);
  return account;
}

export function createServer(
  provided: ServerOptions = {},
): ServerInstance {
  // resolved once: a merge can give the old dir files of its own, after which resolving again could name the other dir
  const stateDir = provided.stateDir ?? defaultStateDir();
  // a second look for the profile's marker (serve() looked before anything else), before anything here reads the
  // folder, the device list first: a profile that started at the same moment may have marked it since
  if (provided.profile !== "machine") {
    const refusal = profileFolderRefusal(stateDir);
    if (refusal !== null) throw new ProfileFolderError(refusal);
  }
  const options = provided.profile === "machine" ? { ...provided,
    machineEngine: machineEngine(stateDir, provided.port ?? Number(process.env["PORT"] ?? 0)),
    // OVIS_TOKEN lets nobody in: the local owner is the caller on the owner's socket
    token: "", hostname: "127.0.0.1", ipv6Loopback: false, lanHttps: undefined,
    // nothing updates this server from inside it: its updates answer `updates_unmanaged`, whatever updater it is given
    updates: undefined, herdrUpdate: undefined, herdrCoreInstaller: undefined, herdrCoreFacts: undefined, runtimeService: undefined,
    machines: false, bridgeOnly: false, localFiles: true, registerBridge: false, tailscaleServeOnly: false,
  } : provided;
  if (options.profile === "machine") {
    setRuntime("herdr");
    if (options.machineEngine !== "herdr" && options.machineRefusal === undefined) process.env["HERDR_SOCKET"] = join(stateDir, "unavailable", "herdr.sock");
  }
  const bootId = process.env["OVIS_BOOT_ID"] || randomUUID();
  const orderSequence = new OrderSequence(bootId);
  const hostname = options.hostname ?? process.env["HOST"] ?? "127.0.0.1";
  const ipv6Loopback = (options.ipv6Loopback ?? process.env["OVIS_IPV6_LOOPBACK"] === "1") && hostname === "127.0.0.1";
  /** Empty token = gate disabled; every route then behaves exactly as it did before auth existed. */
  const token = options.token ?? process.env["OVIS_TOKEN"] ?? "";
  // A folder of another relay identity is another PC, not a source of rows, account state or pairings, Step 2 on or
  // off (P12, T48): asked before its pin counts for anything, so another PC's folder changes nothing for a PC that
  // follows no list
  // The local pairing registry and owner socket both need the private folder even on a first, accountless run: made 0700
  // where absent, and checked as serve() checks it (claimStateFolder: a real folder of this account's that no other Ovis
  // serving herdr-core holds, its lease let go of at once) before anything here writes to it, unless serve() claimed
  // it already. A machine's server starts here (machine-entry.ts)
  if (options.stateFolderHold) heldStateFolderPath(stateDir, options.stateFolderHold);
  else if (options.stateFolderClaimed !== true) checkStateFolder(stateDir);
  const candidate = options.siblingStateDir;
  const ownedSibling = candidate && realStateDirectory(candidate)
    && (process.platform === "win32" || lstatSync(candidate, { throwIfNoEntry: false })?.uid === process.geteuid?.())
    ? candidate : null;
  // the install's other folder is merged from and written to only once it passes the same check as this server's own;
  // one of this install's it may not write keeps paired devices and tailnet sign-ins out instead (siblingStatus).
  // Another install's folder (its relay identity names another PC) is not looked at further, its mode included; one
  // whose identity this account may not even look up (no search permission) or whose relay identity file cannot be
  // read or parsed is neither repaired nor migrated nor merged from, and, as it may be this install's, keeps paired
  // devices and tailnet sign-ins out as a held one does.
  const siblingIdentity = ownedSibling && searchable(ownedSibling) ? compareSiblingIdentity(stateDir, ownedSibling) : null;
  const siblingSeen = !ownedSibling ? null
    : !searchable(ownedSibling) ? { use: false, refused: `its identity cannot be read (no permission to look inside it). Give your account access to it (chmod u+rwx ${ownedSibling}), or remove it if it is not this install's` }
    : siblingIdentity?.kind === "unreadable" ? { use: false, refused: siblingIdentity.reason }
    : siblingIdentity?.kind === "same" ? siblingStatus(ownedSibling) : null;
  const sibling = ownedSibling && siblingSeen?.use === true ? ownedSibling : null;
  const siblingBlocked = ownedSibling && siblingSeen?.refused
    ? `Paired devices and Tailscale sign-ins are kept out while the install's other state folder ${ownedSibling} cannot be read, as a device's removal may be recorded there alone: ${siblingSeen.refused}; then start Ovis again`
    : null;
  if (siblingBlocked !== null) console.warn(`[state] ${siblingBlocked}`);
  const opensAll = true;
  /** paired devices (apps/host/services/access/devices.ts) and the PC's Tailscale login: the two ways in besides the token and this PC itself */
  const ovisRelay = (typeof options.relay === "function" ? options.relay() : options.relay)
    ?? new RelayService({ stateDir, accountService: passAccountService(options.accountService?.url), ...(options.accountService?.fetch ? { accountFetch: options.accountService.fetch } : {}) });
  const serverIdNow = () => ovisRelay.currentIdentity()?.server_id ?? null;
  const pcAccount = checkedAccount(stateDir);
  const damage = pcAccount.strict ?? (sibling ? checkedAccount(sibling).strict : null);
  const activeMigration = damage ? null : migrateAccountState(stateDir);
  const siblingMigration = sibling && !damage ? migrateAccountState(sibling) : null;
  // Local Revokes apply even while the numbered rows must stay untouched.
  const sharedRevokes = sibling && !activeMigration ? mergeLocalRevokes(stateDir, sibling, { migrationDeferred: damage !== null }) : null;
  const migrationError = damage ?? activeMigration ?? sharedRevokes ?? siblingMigration;
  if (sibling && migrationError === null) pcAccount.takeSibling(sibling);
  const blocked = migrationError ?? pcAccount.strict;
  const untouched = blocked !== null;
  if (blocked) console.error(blocked);
  const accountMerge = sibling && !untouched ? mergeAccountState(stateDir, sibling) : null;
  // A browser-only folder never saved a relay identity: the twin rows and the merge record are the evidence, scoped to
  // the one identity this PC has; two different identities are two PCs and witness nothing.
  const ownIdentity = opensAll && sibling && siblingIdentity?.kind === "same" ? siblingIdentity.ownId : undefined;
  const otherIdentity = opensAll && sibling && siblingIdentity?.kind === "same" ? siblingIdentity.otherId : undefined;
  const ownBinding = pcAccount?.binding()?.bind_id;
  const otherBinding = opensAll && sibling && !untouched ? PcAccountState.open(sibling).binding()?.bind_id : undefined;
  const pcIdentity = ownIdentity === undefined || otherIdentity === undefined || ownIdentity === otherIdentity ? ownIdentity ?? otherIdentity : undefined;
  const sharedLegacyIdentity = pcIdentity !== undefined && (ownBinding === undefined || otherBinding === undefined || ownBinding === otherBinding)
    ? pcIdentity : undefined;
  // Before the first migration, the legacy rows themselves establish the PC's account. A recorded clear is never fresh.
  const bindingRule = pcAccount && pcAccount.strict === null && (!pcAccount.migrating || pcAccount.clears().length > 0)
    ? { boundAccount: pcAccount.account() } : {};
  const moved = (pcAccount?.clears() ?? []).flatMap(({ moved }) =>
    moved && moved.from !== bindingRule.boundAccount ? [{ account: moved.from, at: moved.at }] : []);
  const merge = sibling && !untouched ? mergeSiblingState(stateDir, sibling, undefined, opensAll ? { ...bindingRule, holdImports: false,
    dropConflictingKeys: true, sharedLegacyIdentity,
    ...(moved.length ? { moved: (row: StoredDevice) => moved.reduce(markBeforeMove, row) } : {}) } : {}) : null;
  const siblingLegacyCredential = merge ? merge.legacyCredential : !untouched ? recordedLegacyCredential(stateDir) : undefined;
  const accountBlocked = siblingBlocked ?? migrationError ?? accountMerge;
  // A skipped merge leaves this folder without the sibling's saved or pending node denials.
  let tailnetMerge = sibling ? blocked : null;
  if (sibling && !untouched) {
    try { tailnetMerge = mergeTailnetNodes(stateDir, sibling); }
    catch (error) { tailnetMerge = `cannot merge the tailnet nodes of ${sibling}: ${error instanceof Error ? error.message : String(error)}`; }
  }
  const tailnetNodes = new TailnetNodes(stateDir, siblingBlocked ?? tailnetMerge, Date.now, sibling && !untouched ? sibling : null);
  const opened: { rows: ReturnType<typeof deviceStoreRows> | null } = { rows: null };
  const rowsForDevices = (devices: DeviceStore) => opened.rows = deviceStoreRows({ stateDir, serverId: serverIdNow, pc: pcAccount }, devices,
    key => accountMailbox.listHeld(key));
  const devices: DeviceStore = new DeviceStore(stateDir, merge?.devicesBlocked ?? damage ?? pcAccount.strict, accountBlocked, {
    pc: pcAccount, joinedRows: rowsForDevices, siblingLegacyCredential,
    foreignSibling: siblingIdentity !== null && siblingIdentity.kind !== "same",
  });
  devices.attachTailnetNodes(tailnetNodes);
  // a join is told to every window of this PC that opens until one of them sees it (apps/host/services/access/join-notices.ts)
  const joins = new JoinNotices(join(stateDir, "join-notices.json"), (id) => devices.has(id));
  devices.onPaired((event, origin) => joins.add(event, origin));
  const accountRows = opened.rows;
  const accountHolds = { enrolling: () => pcAccount?.binding()?.pending === true };
  const accountMailbox = new AccountMailbox({
    pendingPath: join(stateDir, "account-pending.json"), completionPath: join(stateDir, "account-completion.json"),
    ...(opensAll ? { snapshot: { account: () => devices.account(), ports: () => readPorts?.() ?? null, used: () => accountRows?.store()?.usedReport() ?? [] } } : {}),
    devices, identity: () => ovisRelay.currentIdentity(),
    service: (() => { try { return accountServiceUrl(options.accountService?.url); } catch (error) { return error instanceof Error ? error : new Error(String(error)); } })(), ...(options.accountService?.fetch ? { fetch: options.accountService.fetch } : {}),
  });
  const accountMove = pcAccount === null ? null : openAccountMove({ stateDir, sibling: sibling ?? null, devices, relay: ovisRelay,
    mailbox: accountMailbox });
  // the machine profile has no open install: from its first answer only the caller on its owner's socket and a device through the relay with its proof get in
  if (options.profile === "machine") { devices.startOver(); devices.closeGate(); }
  const preferences = new PreferenceStore(stateDir);
  readOmpHeldFilesSetting(() => preferences.get().settings.ompHeldFiles === true);
  // hc's settings file is the person's own too: it takes only the choice they made here, and the one amount it names
  // where they named none, the history hc keeps for each terminal (as much as a browser keeps). A choice made once is
  // written again at each start (nothing when it says so already), so a write that failed, or an hc updated to take the
  // key since, ends up as the switch shows (startCoreConfig)
  let restoreLostScreen = preferences.get().settings.restoreLostScreen;
  void startCoreConfig(restoreLostScreen);
  preferences.subscribe((next) => {
    const on = next.settings.restoreLostScreen;
    if (on === restoreLostScreen) return;
    restoreLostScreen = on;
    if (typeof on === "boolean") coreRestoreScreen(on).catch((error: unknown) => console.warn(`herdr-core: restore_screen could not be written: ${error instanceof Error ? error.message : String(error)}`));
  });
  // what an agent typed in a terminal may do, where somebody let all of them go on unasked there too
  const keepTyped = typedAgentsKeeper(join(stateDir, "shell"), () => preferences.get().settings);
  try { keepTyped(); } catch (error) { console.warn(error instanceof Error ? error.message : String(error)); }
  preferences.subscribe(keepTyped);
  // pi asks before its shell commands until a browser turns the shared setting off
  const asks = (kind: string): boolean => kind !== "pi" || preferences.get().settings.piApprovals !== false;
  // a turn a hook tells of goes to the status of its pane, and a command it ran to the chat's send of it: no hook runs
  // before the core below starts an agent
  const approvals = new ApprovalHub(join(stateDir, "approval hooks"), driverApprovals, {
    onTurn: (paneId, kind, turn) => core.hookTurn(paneId, kind, turn),
    onCommand: (paneId, kind, command) => noteHookCommand(paneId, kind, command),
    onContext: (paneId, context) => core.hookContextChanged(paneId, context),
    onDelta: (paneId, _kind, delta) => publishConversationDelta(paneId, delta),
    wanted: asks,
  });
  const codexServers = new CodexServers(approvals);
  // on herdr-core an agent pinned here is pinned in the Herdr app and its other clients too
  const stopPinBridge = capabilities().pins ? bridgePins(coreConnection(), preferences, LOCAL_MACHINE, stateDir) : null;
  try {
    rmSync(join(stateDir, "claude-rewinds.json"), { force: true });
  } catch (error) {
    console.error(`cannot remove the unused claude-rewinds.json: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    // the Claude-only hook's folder before the approval hub: its socket and settings name keys no run answers any more
    rmSync(join(stateDir, "claude hooks"), { recursive: true, force: true });
  } catch (error) {
    console.error(`cannot remove the unused claude hooks folder: ${error instanceof Error ? error.message : String(error)}`);
  }
  const herdrSidebar = new HerdrSidebarConfig(options.herdrConfigPath ?? herdrConfigPath());
  const cliProxy = options.cliProxy ?? new CLIProxyService(stateDir);
  const cliProxyRoutes = new CLIProxyRoutes(cliProxy);
  // A sign-in immediately after "Check again" must use the PATH the catalog just refreshed.
  const agentDetector = options.agentDetector ?? new AgentDetector({ locate: catalogLocator({ probe: null }) });
  const usageLogin = options.usageLogin ?? new UsageLoginService(undefined, undefined, systemUsageContext(agentDetector));
  usageLogin.persistTo(stateDir);
  const usage = options.usage ?? new UsageService(undefined, undefined, (refresh, skipped) => cliProxy.report(refresh, skipped));
  const usageAccounts = new UsageAccountList(stateDir, usage, () => cliProxy.hiddenChanged());
  const hiddenAccounts = (hidden: unknown): Set<string> => new Set(Array.isArray(hidden) ? hidden.filter((key): key is string => typeof key === "string") : []);
  // an account hidden in Settings (the shared usageHidden) or removed from Ovis has its sign-in looked up no more (#3333)
  let removedReadable = true;
  const skippedAccounts = () => {
    let removed: string[] = [];
    try { removed = usageAccounts.removed(); removedReadable = true; } catch { removedReadable = false; }
    return new Set([...hiddenAccounts(preferences.get().settings.usageHidden), ...removed]);
  };
  const hasLegacyProviderCover = (keys: ReadonlySet<string>, provider: string): boolean => {
    const prefix = `${provider}:`;
    const hubPrefix = `${provider}:cliproxy:`;
    for (const key of keys) {
      if (key.startsWith(prefix) && !key.startsWith(hubPrefix)) return true;
    }
    return false;
  };
  const legacySkipExceptions = (): ReadonlySet<string> => {
    const hidden = hiddenAccounts(preferences.get().settings.usageHidden);
    let removed = new Set<string>();
    let restored = new Set<string>();
    try {
      removed = new Set(usageAccounts.removed());
      restored = new Set(usageAccounts.removedRestored());
    } catch { /* fail closed: no exceptions while removed list cannot be read */ }
    const shown = new Set(usageAccounts.legacyShown());
    const aliases = usageAccounts.legacyAliases();
    const exempt = new Set<string>();
    for (const placeKey of new Set([...restored, ...shown])) {
      const alias = aliases.get(placeKey);
      if (alias !== undefined) {
        if ((!removed.has(alias) || restored.has(placeKey)) && (!hidden.has(alias) || shown.has(placeKey))) {
          exempt.add(placeKey);
        }
        continue;
      }
      // On a cold server restart before first discovery populates `aliases`, check whether either list still holds
      // a legacy cover for this place's provider so restored/un-hidden places are polled on the very first report.
      const placeMatch = /^(codex|opencode)@[0-9a-f]{12}$/.exec(placeKey);
      if (placeMatch === null) continue;
      const provider = placeMatch[1]!;
      const clearedRemoved = !hasLegacyProviderCover(removed, provider) || restored.has(placeKey);
      const clearedHidden = !hasLegacyProviderCover(hidden, provider) || shown.has(placeKey);
      if (clearedRemoved && clearedHidden) exempt.add(placeKey);
    }
    return exempt;
  };
  usage.skipAccounts(skippedAccounts, legacySkipExceptions);
  cliProxy.skipAccounts(skippedAccounts, () => removedReadable);
  // an account shown again is looked up now, not at the browser's next poll; hiding one needs no read,
  // and with Plan limits off nothing is read at all (gh auth token included)
  let usageHidden = hiddenAccounts(preferences.get().settings.usageHidden);
  preferences.subscribe((next) => {
    const before = usageHidden;
    usageHidden = hiddenAccounts(next.settings.usageHidden);
    const aliases = usageAccounts.legacyAliases();
    for (const key of before) {
      if (!usageHidden.has(key)) {
        const alias = aliases.get(key);
        const placeMatch = alias === undefined ? /^(codex|opencode)@[0-9a-f]{12}$/.exec(key) : null;
        if ((alias !== undefined && usageHidden.has(alias)) || (placeMatch !== null && hasLegacyProviderCover(usageHidden, placeMatch[1]!))) {
          usageAccounts.markLegacyShown(key);
        }
      }
    }
    for (const key of usageHidden) {
      if (!before.has(key)) usageAccounts.clearLegacyShown(key);
    }
    if (before.size !== usageHidden.size || [...before].some((key) => !usageHidden.has(key)) || cliProxy.hiddenUnsaved()) cliProxy.hiddenChanged();
    if (!next.settings.showUsage || ![...before].some((key) => !usageHidden.has(key))) return;
    usage.report().catch((error: unknown) => console.warn("usage: could not be read after the hidden accounts changed", error instanceof Error ? error.message : String(error)));
  });
  const systemSampler = options.system === undefined ? (hcMachine() === null ? createSystemSampler() : null) : options.system;
  usageLogin.onLoginEnded((account, provider) => {
    usage.invalidate(provider);
    if (account !== null) {
      try { usageAccounts.restore(account); }
      catch (error) { console.warn("Could not restore the signed-in account to Ovis", error instanceof Error ? error.message : String(error)); }
    }
  });
  /** a login named here is taken as it is: a tagged node has none of its own to read (OVIS_TAILSCALE_OWNER) */
  const namedOwner = options.tailscaleOwner !== undefined ? options.tailscaleOwner : process.env["OVIS_TAILSCALE_OWNER"]?.trim() || undefined;
  const tailnet = options.tailnet ?? new TailnetIdentitySource();
  const identityOf = async (grantPath: boolean, host: string | null, loginPath = false) => {
    // the machine profile believes no Tailscale identity: a header there lets nobody in
    if (options.profile === "machine") return { owner: null, tagged: false, soleLogin: null, dnsName: null, tailnetIp: null };
    // a login is let in only at this PC's tailnet name or address (access.ts), so a named owner still reads them
    if (namedOwner !== undefined) return { ...(grantPath ? await tailnet.freshIdentity(host) : loginPath ? await tailnet.loginIdentity() : { soleLogin: null, dnsName: null, tailnetIp: null }), owner: namedOwner, tagged: false };
    return grantPath ? tailnet.freshIdentity(host) : loginPath ? tailnet.loginIdentity() : tailnet.identity();
  };
  const serveOnly = options.tailscaleServeOnly ?? process.env["OVIS_TAILSCALE_SERVE_ONLY"] === "1";

  const shellAgents = options.shellAgents ?? new ShellAgentLocator({ probe: null });
  // the side questions' copies a run before this one could not throw away, found with the CLI that made them (side-question.ts)
  void startSideQuestions(join(stateDir, "side-questions.json"), catalogLocate(agentDetector));
  const catalogPlatformHere = catalogPlatform(process.platform);
  // the agent's version as the catalog reads it (its version flag, kept per executable): none read is none supported
  readHeldApprovals(approvals);
  readToldModes((paneId) => approvals.toldMode(paneId));
  useApprovalHub(approvals, async (kind) => {
    const entry = AGENT_CATALOG.find((candidate) => candidate.id === kind);
    if (!entry) return null;
    const { state, executable } = await agentDetector.probe(entry, catalogPlatformHere);
    return { version: state.version, executable };
  }, codexServers);
  readAgentAliases(async (kind) => {
    const binary = AGENT_CATALOG.find((candidate) => candidate.id === kind)?.detect.binaries[0];
    return binary === undefined ? null : agentDetector.aliasTarget(binary);
  });
  const installFolder = (binary: string): { path: string; mark: string } | null => {
    const entry = AGENT_CATALOG.find((candidate) => candidate.detect.binaries.includes(binary));
    const dirs = entry !== undefined && catalogPlatformHere !== null ? entry.detect.install_dirs?.[catalogPlatformHere] ?? [] : [];
    const path = catalogPlatformHere === null ? null : agentDetector.inInstallFolder(binary, dirs, catalogPlatformHere);
    if (path === null) return null;
    try { return { path, mark: String(statSync(path).mtimeMs) }; } catch { return null; }
  };
  const herdrKinds = new InstalledLookup({ onPath: (binary, checkProfile) => agentDetector.onPath(binary, checkProfile), inInstallFolder: installFolder, refresh: (interactive) => agentDetector.refreshPath(interactive) });
  const shellKinds = new InstalledLookup({ onPath: (kind, checkProfile) => shellAgents.executable(kind, checkProfile), inInstallFolder: installFolder, refresh: (interactive) => shellAgents.refresh(interactive) });
  const agentOffered = async (kind: string, checkProfile = true): Promise<boolean> => {
    const entry = AGENT_CATALOG.find((candidate) => candidate.id === kind);
    for (const needed of entry?.detect.needs ?? []) if (!(await herdrKinds.has(needed, checkProfile))) return false;
    if (kind in SHELL_AGENTS) return shellKinds.has(kind, checkProfile);
    return herdrKinds.has(entry?.detect.binaries[0] ?? kind, checkProfile);
  };
  const agentInstaller = new AgentInstaller();
  const openCodeState = new OpenCodePromptState();
  const draftTimer = setInterval(() => openCodeState.prune(), 60_000);
  draftTimer.unref();
  // a snapshot as a browser is told it, wherever it goes: without the token values herdr's sidebar rows hide (#2160).
  // The server of one of the core's other machines (`bridgeOnly`, apps/host/machine-entry.ts) serves only the server that
  // started it, with the token it gave that server: that one applies its own rows, so it gets every snapshot whole.
  const shownSnapshot = <S extends SessionSnapshot>(snapshot: S): S => options.bridgeOnly ? snapshot : snapshotWithoutHiddenTokens(herdrSidebar.get(), snapshot);
  const browserSnapshot = options.profile === "machine" ? <S extends SessionSnapshot>(snapshot: S): S => machineSnapshot(shownSnapshot(snapshot)) : shownSnapshot;
  const carry = (pc: string, from: string, to: string): void => { try { carryPin(preferences, pc, from, to); } catch (error) { console.warn(`preferences: could not carry the pin of ${from} to ${to}:`, error); } };
  /** made below, once there are panels: the core asks it which agents wait for their person in a page */
  let browserControls: BrowserControls | null = null;
  const core = createCore({ shellAgents, options: { ...options, conceals: concealed, codexServers, stateDir, openCodeState, orderSequence, ...(options.profile === "machine" ? { herdrFailure: machineFailure } : {}), serverId: () => ovisRelay.serverId(), seenMoved: (from, to, renumber) => { carry(LOCAL_MACHINE, from, to); void seen.moved(LOCAL_MACHINE, from, to, renumber).catch((error) => console.warn("seen: could not carry local reads:", error)); },
    hookContextOf: (paneId, kind) => approvals.contextOf(paneId, kind),
    observeHookAgent: (paneId, kind) => approvals.observeContextAgent(paneId, kind),
    resetLocalPaneBindings: () => { approvals.forgetPanes(); codexServers.forgetPanes(); },
    paneVacated: (paneId) => { approvals.forget(paneId); codexServers.forget(paneId); },
    giveWay: (paneId) => next?.giveWay(paneId) ?? Promise.resolve(false),
    refusesEnd: (look) => next?.refusesEnd(look) ?? Promise.resolve(null),
    handedOver: (paneId) => browserControls?.askedBy(paneId)?.reason,
  }, devices, preferences, usage, usageLogin, browserSnapshot, TYPED_SETTLE_MS, KEY_SETTLE_MS, SUBMIT_DEADLINE_MS, SUBMIT_DELAY_MS, DRAFT_CLEAR_WAIT_MS, DRAFT_CLEAR_POLL_MS });
  const { machines, collector, queueFirstMessage, push } = core;
  const seen = new SeenStore(stateDir, (pc, epoch) => machines?.finishEnded(pc, epoch) ?? false);
  machines?.subscribe((event) => {
    if (event.type !== "machine-message" || event.machine_id === LOCAL_MACHINE || event.message.type !== "pane-moved") return;
    carry(event.machine_id, event.message.from, event.message.to);
    void seen.moved(event.machine_id, event.message.from, event.message.to).catch((error) => console.warn("seen: could not carry remote reads:", error));
  }, { internal: true });
  // before the core is told below, whose word that the finish is seen comes back as a status
  seen.subscribe((finish, presented) => { if (presented !== "new") core.finishRead(finish, false); });
  seen.onPresented((finish) => { core.finishRead(finish, true); });
  // on herdr-core a finish read here is read in the Herdr app and its other clients too: only the
  // pane's finish now, so a read told late never marks a turn that ended since as seen.
  const seenMarker = capabilities().seen === "label" ? coreSeenMarker() : null;
  // returned to the store, whose close() waits for it: a receipt saved during shutdown still reaches `herdr.seen`
  const markSeen = (finish: SeenFinish, again: boolean): Promise<void> | undefined => {
    if (!seenMarker || finish.pc !== LOCAL_MACHINE || machines?.finishEnded(finish.pc, finish.epoch) !== false) return;
    const pane = machines.list().find((machine) => machine.id === LOCAL_MACHINE)?.snapshot?.panes.find((candidate) => candidate.pane_id === finish.pane);
    if (pane?.agent_status !== "done" || pane.finish_id !== finish.id) return;
    return seenMarker.mark(finish.pane, again).catch((error: unknown) => console.warn(`herdr-core: could not mark ${finish.pane} seen:`, error));
  };
  if (seenMarker) {
    seen.subscribe((finish, presented) => presented !== "new" ? markSeen(finish, false) : undefined);
    seen.onPresented((finish) => markSeen(finish, true));
  }
  // started after createCore's PTY host check (apps/host/pty/host.ts probeRustHost), which can hold the thread up to 6 s: that wait
  // would count against the read's own 2.5 s limit, and a read cut short leaves the owner unknown for 5 minutes
  void identityOf(false, null);
  const piReader = new PiSessionReader({ deadlineMs: options.piSessionDeadlineMs });

  const envPort = process.env["PORT"];
  const clientConnectionLog = new ClientConnectionLog();
  const socketContext = (bunServer: Bun.Server<SocketData>): ServerContext => ({
    requestIP: (request) => bunServer.requestIP(request),
    timeout: (request, seconds) => { bunServer.timeout(request, seconds); },
    upgrade: (request, options) => bunServer.upgrade(request, options),
    get port() { return bunServer.port; },
    peer: { kind: "socket" },
    services,
  });
  const listeners: Bun.Server<SocketData>[] = [];
  // a listen that fails stops the host before there is one
  let next: ReturnType<typeof nextOvis> | undefined;
  async function stopHost(stopBridges?: () => void): Promise<void> {
    accountMove?.stop();
    accountMailbox.stop();
    accountRows?.stop();
    devices.stop();
    void ovisRelay.shutdown();
    const stoppingMachines = core.stop(() => {
      clearInterval(draftTimer);
      openCodeState.clear();
      stopBridges?.();
    });
    piReader.close();
    stopPinBridge?.stop();
    void usageLogin.stopAll();
    void shellAgents.stop();
    useApprovalHub(null);
    codexServers.stop();
    approvals.stop();
    agentDetector.close();
    for (const listener of listeners) void listener.stop(true);
    await Promise.all([seen.close(), stoppingMachines, next?.stop()]);
  }

  let server: Bun.Server<SocketData>;
  try {
    server = Bun.serve<SocketData>({
      port: options.port ?? (envPort ? Number(envPort) : DEFAULT_PORT),
      hostname,
      maxRequestBodySize: BUN_BODY_CEILING,
      fetch: (request, bunServer) => handleRequest(request, socketContext(bunServer)),
      websocket: core.websocket,
    });
    listeners.push(server);
    if (ipv6Loopback) {
      listeners.push(Bun.serve<SocketData>({
        hostname: "::1", port: server.port!, maxRequestBodySize: BUN_BODY_CEILING,
        fetch: (request, bunServer) => handleRequest(request, socketContext(bunServer)),
        websocket: core.websocket,
      }));
    }
    // the machine profile's local owner: the caller on <state folder>/serve.sock, which only this account (and
    // root) can connect to. Bun gives a socket the umask's mode: it is made under 077, the owner's umask comes
    // back for everything made afterwards, and the file is 0600 before anything is served
    if (options.profile === "machine") {
      const path = ownerSocketPath(options.stateFolderHold ? heldStateFolderPath(stateDir, options.stateFolderHold) : stateDir);
      const umask = process.umask(0o077);
      try {
        listeners.push(Bun.serve<SocketData>({
          unix: path, maxRequestBodySize: BUN_BODY_CEILING,
          // a request with no Host (HTTP/1.0) names no host at all: refused like any other that is not exactly localhost
          fetch: (request, bunServer) => request.headers.has("host")
            ? handleRequest(request, { ...socketContext(bunServer), get port() { return server.port; }, ownerSocket: true })
            : machineUnauthorized(new URL(request.url, "http://localhost").pathname),
          websocket: core.websocket,
        }));
        chmodSync(path, 0o600);
      } catch (error) {
        throw new Error(`The machine profile cannot serve its owner on ${path} (${(error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : String(error))})`, { cause: error });
      } finally {
        process.umask(umask);
      }
    }
  } catch (error) {
    void stopHost().catch((stopError: unknown) => console.warn("Host cleanup failed after a listen error:", stopError));
    throw error;
  }

  // listening: the runtime's default is read now, or once the launcher has taken this server (index.ts calls up again)
  options.runtimeService?.up?.();

  const requestLog = new RequestLog(stateDir);
  const auditLog = new AuditLog(stateDir);
  const stopRelayAccountWatch = pcAccount?.onBindingChange(() => ovisRelay.accountChanged());
  const recoverySocket = openPcAccountSocket({ stateDir, devices, relay: ovisRelay, accountMailbox });
  const readPorts = () => snapshotPorts({ devices, pc: pcAccount, serverId: serverIdNow,
    lastVersion: () => accountRows?.store()?.lastVersion(pcAccount.account()) ?? null,
    commitList: snapshot => {
      devices.reconcileSnapshotMembers(snapshot);
      accountRows?.store()?.commitList(snapshot);
      devices.recheckListedSessions();
    },
  });
  // a panel goes with its tab: each roster this server reads says which tabs are left (BrowserPanels.observe)
  const browserPanels = machines ? new BrowserPanels({
    stateDir, machines: () => machines.list(), localSnapshot: core.passiveSnapshot,
  }) : null;
  // an agent's control of a panel's page goes with its pane and the panel (BrowserControls.observe); its page is a tab
  // of the agent's browser, on the agent profile kept in this server's state folder, which the agent may also reach by
  // the DevTools Protocol on a loopback port of its own (agent-cdp-server.ts)
  const chromes = browserPanels && machines ? ownChromes(stateDir, machines, (...ends) => { browserControls?.endsOwn(...ends); }, process.env, process.platform, () => { const { phase, relay } = ovisRelay.status(); return phase === "online" ? relay : undefined; }, (chrome) => { browserControls?.haltsOwn(chrome); }) : undefined;
  browserControls = browserPanels && machines
    ? new BrowserControls({ stateDir, own: chromes, panels: browserPanels, machines: () => machines.list(), localSnapshot: core.passiveSnapshot,
      conversation: (roster, pane) => askTarget(roster, pane).then((target) => target?.conversation ?? null, () => null),
      openPage: new AgentBrowser(join(stateDir, AGENT_BROWSER_DIR), process.platform === "darwin", undefined, undefined,
        process.env["OVIS_CHROME_PATH"] || process.env["OVIS_MANAGED_CHROME"] === "0" ? null : () => ensureManagedChrome(stateDir),
        process.env["OVIS_BROWSER_WINDOW"] === "1" ? (profile) => virtualScreen(profile) : null).openPage, cdp: true,
      toolConnected: () => options.telemetry?.host.count("browser_agent_tool"),
      lastPress: () => lastPressOf(preferences.get().settings),
      // of a machine that this server stands for no file is on this PC
      ...hcMachine() === null ? { hands: handsOf([stateDir, ...Object.values(stateDirNames(process.env))]) } : {},
      asks: core.handedChanged }) : null;
  if (browserPanels) machines?.subscribe((event) => {
    if (event.type === "machines") {
      browserPanels.observe(event.machines);
      browserControls?.observe();
    // the end of an agent's turn is told at once by such a one, and the next roster may show it at work again
    } else if (event.type !== "machine-message" || event.machine_id !== LOCAL_MACHINE || event.message.type !== "pane-status") return;
    chromes?.observe();
  }, { internal: true });
  // every socket hears that its panels changed: an Ovis this PC is paired with hears it on its status socket and has
  // its own windows read this PC's panels again (packages/protocol/browser-panel.ts)
  browserPanels?.subscribe(() => core.broadcastAll({ type: "browser-panels" }));
  // what a restart of the runtime stops is recorded from the first roster on, so it can be offered after the next one
  const stoppedSessions = new StoppedSessions(serverPorts(stateDir, core));
  stoppedSessions.start();
  const awake = options.awake ? keepsAwake(options.awake, preferences, core) : null;
  const services: RequestServices = {
    chromes: chromes ?? null,
    next: next = nextOvis(stateDir, {
      proving, owner: omoIn, shows: herdrSidebar.shows,
      usage() {
        const { showUsage } = preferences.get().settings;
        return typeof showUsage === "boolean" ? showUsage : null;
      },
      pulls: () => preferences.get().settings.showPullRequests !== false,
      callsTrees: () => preferences.get().settings.autoWorktreeNames !== false,
      goesOn: () => goesOnWith(preferences.get().settings),
      git: hasGit,
      settings: () => nextSettings(preferences.get().settings),
      onlyMarks: () => !readHerdrUi(options.herdrConfigPath).copy_on_select,
      hidden() {
        const skipped = skippedAccounts();
        return removedReadable ? skipped : null;
      },
      hubLists: (hub, files) => cliProxy.listedElsewhere(hub, files),
      order: () => {
        const saved: unknown = preferences.get().settings.usageOrder;
        return Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : [];
      },
      access: alertAccess(devices),
      accessEnds: accessEnds(devices),
      // asked for once the runtime has answered, so the socket that is there now is that of the one which did
      run() { const identity = core.sessions.lifetime.observe(); return identity === null ? undefined : herdrLifetime(identity); },
      muted: (pane, pc = LOCAL_MACHINE) => paneAlertsMuted(preferences.get().muted_panes, pc, pane),
      mute(pane, on, pc = LOCAL_MACHINE) {
        const key = paneStorageId(pc, pane), others = (preferences.get().muted_panes ?? []).filter((one) => one !== key);
        const wanted = sharedPreferencesBody({ settings: {}, muted_panes: on ? [...others, key] : others });
        // what is not read back would leave no pane muted
        if (!wanted) throw new Error("No more panes can be muted");
        preferences.set(wanted);
      },
      here(until) { core.usedTill(until); awake?.used(until); },
      awake: awake?.status,
      lost: core.lostAt,
      onEnded: core.onEnded,
      ...options.telemetry ? { counts: nextCounts(options.telemetry, (visit) => core.countVisit(undefined, visit), () => preferences.get().settings) } : {},
      finish: (pane) => core.workers.alertOf(pane),
      starter: (pane) => core.started.starterOf(pane),
      tasks: nextTasks(core.delegations),
      context(pane) {
        const context = core.contextOf(pane);
        return context?.window ? { used: context.used, window: context.window } : undefined;
      },
      plan(pane) {
        const { done, total, current } = core.planOf(pane) ?? { done: 0, total: 0, current: null };
        return total > 0 ? { done, total, ...current && { current } } : undefined;
      },
      page: (pane) => browserControls?.drivenBy(pane) ?? browserPanels?.openedByAgent(pane),
      ...browserControls ? { chromes, pages: nextPages(browserControls), handed: (pane) => browserControls.askedBy(pane) } : {},
      typed(pane) { core.personTyped(pane); chromes?.typed(pane); },
      said: (pane) => { browserControls?.spoke(pane); },
      seen: (pane) => { core.workers.seen(pane); },
      asks,
      adds: (agent, folder) => agentDriver(agent).startWords?.(folder, join(stateDir, "start-words"), relayCommand()) ?? [],
      stopped: nextStopped(stoppedSessions),
      installedAgents: async () => {
        const platform = catalogPlatform(process.platform);
        const rows = await Promise.all(AGENT_CATALOG.map(async (entry) => {
          const { executable, reportedVersion, state } = await agentDetector.probe(entry, platform, false);
          return executable ? { id: entry.id, executable, version: reportedVersion ?? state.version, path: agentDetector.commandPath(executable) } : null;
        }));
        return rows.filter((row) => row !== null);
      },
      pins: nextPins(preferences),
      locked: () => lockedBefore(preferences),
      ...nextHost(machines),
      alerts: {
        subscribed(device, owner) { const known = push.parse({ endpoint: device.endpoint, keys: device.keys }); if (known) push.subscribe(known, choicesOf(device), deviceOf(owner)); },
        unsubscribed: (endpoint) => { push.unsubscribe(endpoint); },
        told: (endpoint, pane, pc) => push.told(endpoint, pc ?? LOCAL_MACHINE, pane),
        tell: (endpoint, pane, pc) => { push.tell(endpoint, pc ?? LOCAL_MACHINE, pane); },
        busy: core.inUse,
      },
    }),
    stoppedSessions,
    runtimeMove: options.runtimeService ? moveService({
      stateDir, port: server.port ?? DEFAULT_PORT, serving: runtime, facts: () => options.runtimeService?.facts(),
      lock: { path: moveLockPath(herdrSocketPath()) },
      herdrSocket: herdrSocketPath(),
      stores: { codexHome: options.codexHome, opencodeDb: options.opencodeDb, hermesHome: options.hermesHome, piReader },
      holdsPending: core.holdsPending,
      trackers: core.readPaneServices,
      inputEmpty: core.inputEmpty,
      lane: core.serialize,
      settleAfterTyping: core.settleAfterTyping,
      accepted: () => options.launchAccepted?.() ?? true,
      switching: () => options.runtimeService?.switching?.() ?? false,
      switchRuntime: () => { const answer = options.runtimeService!.request("herdr-core"); return answer.ok ? null : answer.message; },
      ...(options.herdrCoreInstaller ? { installer: options.herdrCoreInstaller } : {}),
    }) : null,
    options, stateDir, relay: ovisRelay, relayReceiptIds: new RelayReceiptIds(), dispatch: handleRequest, hostname, token, bootId, devices, joins, accountMailbox, accountHolds, accountRows, preferences, herdrSidebar, identityOf, serveOnly, tailnetNodes, whoisNode: (address: string) => tailnet.node(address), shellAgents, agentDetector, agentOffered, agentInstaller, openCodeState, approvals, cliProxyRoutes, usageLogin, usage, usageAccounts, systemSampler, fontsDir: join(stateDir, "fonts"), browserSnapshot, core, seen, piReader, orderSequence, clientConnectionLog, requestLog, auditLog,
    accountMove,
    browserPanels,
    browserControls,
    tailscaleBinary: options.tailscaleBinary,
  };
  preferences.subscribe(() => services.next.chosen());
  const { alerts: newAlerts } = services.next;
  push.besideNew({
    has: (endpoint) => newAlerts.has(endpoint),
    tells: (endpoint, machine, pane, asks) => newAlerts.tells(endpoint, machine === LOCAL_MACHINE ? null : machine, pane, asks),
    wish: (endpoint, alerts) => { newAlerts.wish(endpoint, wishesOf(alerts)); },
    drop: (endpoint) => { newAlerts.drop(endpoint); },
  });
  ovisRelay.resume(services, server.port ?? DEFAULT_PORT);
  accountMove?.resume();
  accountMailbox.start();

  // one listener per address on one port, all or none: a half-bound set would answer where nobody asked it to
  const lanListeners: Bun.Server<SocketData>[] = [];
  let lanHttps: ServerInstance["lanHttps"] = null;
  if (options.lanHttps) {
    const config = options.lanHttps;
    try {
      const addresses = config.host !== undefined ? [config.host] : privateLanAddresses();
      if (addresses.length === 0) throw new Error("this PC has no private IPv4 address to listen on; set OVIS_LAN_HTTPS_HOST");
      const certificate = lanHttpsCertificate(stateDir, config, config.host === "0.0.0.0" ? privateLanAddresses() : addresses);
      let port = config.port;
      for (const address of addresses) {
        const listener = Bun.serve<SocketData>({
          hostname: address, port, maxRequestBodySize: BUN_BODY_CEILING, tls: { cert: certificate.cert, key: certificate.key },
          fetch: (request, bunServer) => privateLanPeer(bunServer.requestIP(request)?.address)
            // the port is the main listener's: /api/access routes plain http to it, never to this TLS one
            ? handleRequest(request, { ...socketContext(bunServer), get port() { return server.port; }, lanHttps: true })
            : new Response("forbidden", { status: 403 }),
          websocket: core.websocket,
        });
        lanListeners.push(listener);
        port = listener.port ?? port;
      }
      lanHttps = { port, addresses, sha256: certificate.sha256 };
    } catch (error) {
      for (const listener of lanListeners.splice(0)) void listener.stop(true);
      console.error(`LAN HTTPS is off: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // the phone apps' SSH tunnel reaches this server on the PC's 127.0.0.1 only (#1960)
  const target = options.registerBridge ? relayTarget(hostname) : null;
  const relay = target ? loopbackRelay(target, server.port ?? 0) : null;
  const registration = options.registerBridge ? registerBridge(relay?.port ?? server.port ?? 0, {
    ...(options.stateFolderHold ? { stateHold: options.stateFolderHold } : {}),
  }) : null;

  const releaseOpenCodeNative = holdOpenCodeNative();
  const releaseFilePool = holdFilePool();
  const releaseCommandHistory = holdCommandHistory();
  core.start();

  // Safe single-line terminal command typing (e.g. Claude Code /model & /effort switches) on local herdr-core.
  if (capabilities().attach === "hc" && hcMachine() === null) {
    useTerminalCommandDeps({
      heldApprovals: (pane) => approvals.held(pane),
      freeInput: (pane, kind, sent, deadline, mayType) => core.freeAgentInput(pane, kind, sent, deadline, mayType),
      inputEmpty: (pane, kind) => core.inputEmpty(pane, kind),
    });
    // keepers an older Ovis started for agent-called agents outlive it in their terminals: end them once
    void endLeftoverAcpKeepers(stateDir).catch((error: unknown) => console.warn(`acp: an older Ovis's keepers were not ended: ${error instanceof Error ? error.message : String(error)}`));
  }
  // an agent an earlier run started keeps its hook for its whole life: once the core is here to
  // take what it tells, its launch is taken up again, so its turns still end and its cards still show (resume)
  approvals.resume();

  return {
    context: socketContext(server),
    port: server.port ?? 0,
    hostname,
    lanHttps,
    statusReady: Promise.all([collector.ready, collector.structureReady]).then(() => undefined),
    focusReady: collector.focusReady,
    queueFirstMessage,
    alertsSettled: () => push.settled(),
    warmAgentCatalog: () => {
      void agentCatalogFor(catalogPlatform(process.platform), agentDetector).catch((error: unknown) => {
        console.error(`agent catalog warm-up failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    },
    stop() {
      services.runtimeMove?.stop();
      stoppedSessions.stop();
      awake?.stop();
      // here, not in stopHost: a failed listen stops the host before the panels exist
      browserPanels?.stop();
      browserControls?.stop();
      const left = chromes?.stop(), stopped = stopHost(() => {
        registration?.close();
        relay?.stop();
        closeCodexDaemonSources();
        releaseOpenCodeNative();
      });
      useTerminalCommandDeps(null);
      stopRelayAccountWatch?.();
      recoverySocket?.stop();
      for (const listener of lanListeners) void listener.stop(true);
      releaseFilePool();
      releaseCommandHistory();
      requestLog.close();
      auditLog.close();
      return Promise.all([stopped, left]).then(() => undefined);
    },
  };
}

/**
 * The server, from any entry (this file run, or the compiled CLI's `serve`). Whatever fails once its herdr-core runtime
 * started, the runtime is ended in order first (its record cleared, the core's lock let go of last), and the start's own
 * failure is still what the caller is told.
 */
export async function serve(): Promise<void> {
  try { await startServing(); }
  catch (error) {
    await stopServedRuntime().catch((stopError: unknown) => console.error("The herdr-core runtime did not stop cleanly after a failed start:", stopError));
    if (error instanceof StateFolderRefusal) await refuseStart(error, CANNOT_START);
    throw error;
  }
}

const CANNOT_START = "Ovis cannot start: ";

async function startServing(): Promise<void> {
  const profile = process.env["OVIS_PROFILE"] === "machine";
  if (profile && !fleetPreview()) {
    console.error("The machine profile is a preview and was not started; set OVIS_PREVIEW=fleet beside OVIS_PROFILE=machine to start it.");
    process.exit(1);
  }
  // its owner's door is a unix socket in a folder only that account may enter
  if (profile && process.platform === "win32") {
    console.error("The machine profile does not run on Windows, so no server was started.");
    process.exit(1);
  }
  let ownership: ReturnType<typeof claimServerState> | null = null;
  if (profile) {
    try { ownership = claimServerState(process.env["OVIS_STATE_DIR"]); }
    catch (err) {
      console.error(`${err instanceof Error ? err.message : String(err)}.`);
      process.exit(1);
    }
    process.once("exit", ownership.release);
    console.log(machineHerdrBinary());
    if (process.env["OVIS_TOKEN"]) console.log(`OVIS_TOKEN is not used by the machine profile: this account's programs reach it on ${ownership.socket}, and its port tells anyone only that it is alive.`);
  } else {
    // the settings that name the state folder, checked before defaultStateDir's join drops what they hold
    try { refuseStateSettings(process.env); }
    catch (err) { return refuseStart(err, CANNOT_START); }
    // a folder a machine profile marked is its own, with or without the preview, before anything reads, moves or writes it
    const refusal = profileFolderRefusal(defaultStateDir());
    if (refusal !== null) return refuseStart(refusal);
  }
  // resolved once, for the same reason as in createServer, and spelled once (stateFolderEntry) as every check and writer
  // below names it: the runtime's start, the folder's claim, telemetry, recover/ and the account state
  let stateDir: string;
  try { stateDir = stateFolderEntry(ownership?.stateDir ?? defaultStateDir()); }
  catch (err) { return refuseStart(err, CANNOT_START); }
  if (!profile && fleetPreview() && process.platform !== "win32") {
    // the folder's own check first (stateFolderRefusal, as the launch plan and the supervisor run it): serve.own is
    // made in no folder this server will refuse
    const refused = stateFolderRefusal(stateDir, process.env);
    if (refused !== null) return refuseStart(refused);
    try {
      holdForLife(join(stateDir, "serve.own"), "shared");
    } catch (err) {
      if (err instanceof OwnerGuardBusy) return refuseStart(`A machine profile serves the Ovis state folder ${stateDir}, so no server was started; give this one another OVIS_STATE_DIR.`);
      console.error(`The state folder's hold could not be taken, so a machine profile could start on it beside this server: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  let launchAccepted = process.env["OVIS_MANAGED"] !== "1";
  let serverRuntime: RuntimeService | undefined;
  let waitForCore: (() => void) | undefined;
  process.on("message", (message: unknown) => {
    if (message !== null && typeof message === "object" && (message as { type?: unknown }).type === "bridge-accepted") {
      launchAccepted = true;
      serverRuntime?.up?.();
      waitForCore?.();
    }
  });
  const startEnv = { ...process.env };
  let herdrCore: Awaited<ReturnType<typeof startRuntime>>;
  let choice: RuntimeChoice;
  let fallback: RuntimeFallback | undefined;
  let machineRefusal: () => string | null | Promise<string | null> = () => null;
  try {
    if (profile) {
      const engine = machineEngine(stateDir, Number(startEnv["PORT"] ?? 0));
      const refusal = await machineSocket(stateDir, engine);
      machineRefusal = machineSocketRefusal;
      setRuntime("herdr");
      choice = { runtime: "herdr", source: "env", reason: "machine profile", detected: "herdr" };
      herdrCore = null;
      console.log(`Machine engine: ${engine}${refusal ? ` (${refusal})` : ""}`);
    } else {
      const started = await startChosenRuntime(await chooseRuntime({ stateDir, port: Number(startEnv["PORT"] || DEFAULT_PORT), env: startEnv }), () => startRuntime(stateDir, herdrCoreAgents));
      choice = started.choice;
      herdrCore = started.served;
      fallback = started.fallback;
    }
  } catch (err) {
    return refuseStart(err, CANNOT_START);
  }
  // a profile may have marked the folder while the runtime started: looked for again before this server says what it
  // serves or writes its first file there (telemetry.json); createServer looks once more
  const markedSince = profile ? null : profileFolderRefusal(stateDir);
  if (markedSince !== null) {
    await tellRefusal(markedSince);
    await herdrCore?.stop().catch((stopError: unknown) => console.error("The herdr-core runtime did not stop cleanly:", stopError));
    process.exit(1);
  }
  // the folder this server writes to from here on (telemetry.json first), checked as it is now, whichever runtime it
  // serves and after any fallback, and leased for this server's life (let go of as the process ends): a machine
  // profile's own folder was claimed above (claimServerState)
  let stateFolderHold: StateFolderHold | undefined = ownership?.stateFolderHold;
  if (!profile) {
    try {
      const lease = claimStateFolder(stateDir, { heldHere: herdrCore?.held ?? false });
      stateFolderHold = herdrCore?.held ?? lease;
    }
    catch (err) {
      await tellRefusal(err, CANNOT_START);
      await herdrCore?.stop().catch((stopError: unknown) => console.error("The herdr-core runtime did not stop cleanly:", stopError));
      process.exit(1);
    }
  }
  // named after any fallback above, so the line says what this server serves
  if (!profile) console.log(`Runtime: ${choice.runtime} (${choice.reason})`);
  // the skills an agent in this PC's terminals drives Ovis with, current with this version from every start, an update's
  // included, unless the person removed them; here, not in createServer, so tests never write to the home folder
  if (!profile) {
    try { installAgentSkills({ home: homedir(), env: process.env, version: appBuild.version() }, { automatic: true }); }
    catch (error) { console.error(`Agent skills: ${error instanceof Error ? error.message : String(error)}`); }
  }
  const updates = connectUpdater(LAUNCHED_BY_RUST ? launcherUpdates() : undefined);
  const telemetry = new Telemetry({ stateDir, stateFolderHold, version: appBuild.version(), env: process.env, fetch, previousVersion: () => updates.installed().previous_version, runtime: herdrCore === null ? "herdr" : "herdr-core" });
  // the direct carrier on this PC's private and Tailscale addresses, which the phone apps' OvisDirect plugin opens (docs/relay.md)
  const tailnet = new TailnetIdentitySource();
  let relay: RelayService | undefined;
  const createRelay = () => relay = new RelayService({ stateDir, ...(profile && !MACHINE_DIRECT_CARRIER_ENABLED ? {} : { direct: { tailnetIp: () => tailnet.identity().tailnetIp } }), accountService: passAccountService() });
  const lanConfig = profile ? null : lanHttpsConfig(process.env);
  if (lanConfig !== null && "error" in lanConfig) console.error(`LAN HTTPS is off: ${lanConfig.error}.`);
  const holdsAwake = awakeHold();
  let instance: ReturnType<typeof createServer>;
  serverRuntime = profile ? undefined : runtimeService({ stateDir, port: Number(startEnv["PORT"] || DEFAULT_PORT), serving: choice.runtime, source: choice.source, detected: choice.detected, ...(fallback ? { fallback } : {}), env: startEnv, core: herdrCoreFacts, accepted: () => launchAccepted, restart: (id) => process.send?.({ type: "runtime-restart", id }) });
  try {
    instance = createServer({ updates, ...(profile ? { profile: "machine", machineRefusal, port: Number(startEnv["PORT"] ?? 0) } : { herdrUpdate: new HerdrUpdater(), herdrCoreFacts, herdrCoreInstaller: herdrCoreInstaller(), ...(holdsAwake ? { awake: { take: holdsAwake, power: powerSource } } : {}),
      launchAccepted: () => launchAccepted,
      ...(serverRuntime ? { runtimeService: serverRuntime } : {}) }),
      relay: createRelay, tailnet, telemetry, registerBridge: true, shellAgents: new ShellAgentLocator(), agentDetector: new AgentDetector({ locate: catalogLocator({ probe: defaultLoginProbe() }) }), stateDir, stateFolderClaimed: true, ...(stateFolderHold ? { stateFolderHold } : {}), siblingStateDir: siblingStateDir(stateDir),
      ...(startEnv["OVIS_CODEX_THREAD_ID"] === "0" ? {} : {
        codexStatuslineHome: () => defaultCodexHome(capabilities().spawner === "core" ? answeredTerminalEnv(startEnv) : null),
      }),
      ...(lanConfig !== null && !("error" in lanConfig) ? { lanHttps: lanConfig } : {}) });
    ownership?.listening(instance.port, instance.hostname);
    if (profile) {
      // a device paired at the machine's own address holds a cookie, which opens nothing here: said, not silent
      const unreachable = instance.context.services.devices.list(null).filter((device) => !device.via_relay).map((device) => device.id);
      if (unreachable.length > 0) console.log(`Devices paired at this machine's own address cannot reach it, only devices through the relay can: ${unreachable.join(", ")}`);
    }
    instance.warmAgentCatalog();
  } catch (err) {
    if (err instanceof ProfileFolderError) {
      await tellRefusal(err);
      await herdrCore?.stop().catch((stopError: unknown) => console.error("The herdr-core runtime did not stop cleanly:", stopError));
      process.exit(1);
    }
    const { code, syscall } = err as { code?: string; syscall?: string };
    if (syscall !== "listen" || (code !== "EADDRINUSE" && code !== "EADDRNOTAVAIL" && code !== "EACCES")) {
      if (profile && err instanceof Error && err.message.startsWith("The machine profile cannot serve its owner")) {
        console.error(`${err.message}.`);
        process.exit(1);
      }
      throw err;
    }
    const host = process.env["HOST"] ?? "127.0.0.1";
    const port = process.env["PORT"] || DEFAULT_PORT;
    const reason = code === "EADDRINUSE"
      ? `the port is in use. Another app (or Ovis) may already use it; start with another PORT=, or open http://${host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host}:${port} if it is this app`
      : code === "EADDRNOTAVAIL"
        ? "this PC has no such address; try HOST=127.0.0.1"
        : "the port needs permission; try a PORT above 1024";
    await tellRefusal(`Ovis cannot listen on ${host}:${port}: ${reason}.`);
    await herdrCore?.stop().catch((stopError: unknown) => console.error("The herdr-core runtime did not stop cleanly:", stopError));
    process.exit(1);
  }
  telemetry.start();
  let stopping = false;
  let stopWaiting: (() => void) | undefined;
  // herdr-core failed to start and no herdr is here to serve instead: a PC still busy after its boot has it later
  const traces = fallback === "herdr_core_failed" ? runtimeTraces({ env: startEnv }) : null;
  if (traces !== null && !traces.tuiInstalled && !traces.tuiRunning) {
    waitForCore = () => {
      if (stopping || stopWaiting !== undefined) return;
      console.log("No herdr is on this PC either, so no terminal works yet: herdr-core is asked again until it answers.");
      stopWaiting = retryCore(() => coreComesUp(), () => {
        // only a launcher that restarts the server on a switch can start it again
        if (startEnv["OVIS_RUNTIME_SWITCH"] !== "1" || typeof process.send !== "function") { console.error("herdr-core answers now: restart Ovis to use it."); return; }
        console.log("herdr-core answers now: starting again on it.");
        process.send({ type: "runtime-restart", id: randomUUID() });
      });
    };
    if (launchAccepted) waitForCore();
  }
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    stopWaiting?.();
    telemetry.stop();
    // the supervisor kills a server 6 s after SIGTERM (apps/host/supervisor.ts): what the drain has not saved by
    // SHUTDOWN_DRAIN_MS the browser sends again, as its request then fails
    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    const seenDrained = Promise.race([instance.stop(), new Promise<void>((resolve) => { drainTimer = setTimeout(() => {
      console.warn(`Read receipts and machine bridges did not finish saving within ${SHUTDOWN_DRAIN_MS / 1000} s; stopping anyway`);
      resolve();
    }, SHUTDOWN_DRAIN_MS); })]).finally(() => clearTimeout(drainTimer));
    // Attach sidecars need ~1.2s to release herdr's exclusive client slot
    // herdr-core's adapter answers what the stopping server still asks meanwhile
    void Promise.all([seenDrained, Bun.sleep(2000), relay?.shutdown()]).then(async () => {
      await herdrCore?.stop({ drain: true });
      process.exit(0);
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  if (process.env["OVIS_MANAGED"] === "1") process.on("disconnect", shutdown);
  // where to open this server, named before it says it listens: a second server this core refuses names it
  await herdrCore?.listening(serverUrl(instance.hostname, instance.port));
  console.log(`Ovis listening on http://${instance.hostname}:${instance.port}`);
  if (instance.lanHttps) {
    const { port, addresses, sha256 } = instance.lanHttps;
    const shown = addresses.includes("0.0.0.0") ? privateLanAddresses() : addresses;
    console.log(`LAN HTTPS on ${shown.map((address) => `https://${address}:${port}`).join(", ")} (token or paired device only; certificate SHA-256 ${sha256})`);
  }
  const socket = herdrSocketPath();
  if (!profile) void ping(socket).catch(() => {
    console.error(herdrCore
      ? `herdr-core is not reachable through ${socket}: start it with \`${hcBin()} server start\`, or set OVIS_HC_BIN to hc's full path.`
      : `herdr is not reachable at ${socket}: start herdr, or set HERDR_SOCKET to its socket (named sessions: ~/.config/herdr/sessions/<name>/herdr.sock).`);
  });
  let probe = stateDir;
  while (true) {
    try {
      accessSync(probe, constants.F_OK);
      break;
    } catch {
      const parent = dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
  }
  try {
    accessSync(probe, constants.W_OK);
  } catch {
    console.error(`cannot write ${stateDir}: settings, devices and updates will not be saved; fix its permissions or set OVIS_STATE_DIR.`);
  }
  if (!isLoopbackBind(instance.hostname)) {
    if (lanExposed({ hostname: instance.hostname, tokenConfigured: (process.env["OVIS_TOKEN"] ?? "") !== "", gated: false })) {
      console.error(
        `WARNING: listening on ${instance.hostname} without OVIS_TOKEN - until a device is paired (Settings → Devices, on this PC) anyone who can reach this address can type into your terminals; pair your devices, set OVIS_TOKEN=<token>, or keep HOST=127.0.0.1 and reach it through Tailscale or an SSH tunnel.`,
      );
    }
    // The bind address says nothing about the transport: a token cookie and every keystroke
    // travel in the clear on plain http, so a listener on the same network gets them.
    if ((process.env["OVIS_TOKEN"] ?? "") !== "") {
      console.error(
        `WARNING: listening on http://${instance.hostname}:${instance.port} - OVIS_TOKEN is not confidential over cleartext http; on an untrusted network anyone who can read the traffic has the token and everything you type. Reach this PC over Tailscale, put it behind a TLS-terminating proxy, or keep HOST=127.0.0.1.`,
      );
    }
  }
}

if (import.meta.main) await serve();
