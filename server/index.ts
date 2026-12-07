import type { TailnetPcsOptions } from "./tailnet-pcs.ts";
import type { SshCandidatesOptions } from "./ssh-candidates.ts";
import "./adopt-legacy-env.ts";
import { LAUNCHED_BY_RUST } from "./launcher-channel.ts";
import { launcherUpdates } from "./launcher-updates.ts";
import { claimServerState, machineEngine, machineFailure, machineHerdrBinary, machineSnapshot, machineSocket, machineSocketRefusal, machineUnauthorized, MACHINE_DIRECT_CARRIER_ENABLED, ownerSocketPath } from "./machine-profile.ts";
import { ProfileFolderError, profileFolderRefusal } from "./profile-marker.ts";
import { holdForLife, OwnerGuardBusy } from "./owner-guard.ts";
import { fleetPreview } from "./preview.ts";
import type { RelaySocket } from "../shared/relay-channel.ts";
import { createCore, type SocketData } from "./core/index.ts";
import { ClientConnectionLog } from "./client-connection-log.ts";
import { RequestLog } from "./request-log.ts";
import { RelayReceiptIds } from "./machine-relay.ts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { OrderSequence } from "./order-sequence.ts";
import { readHerdrProfiles, type HerdrMachineProfile } from "./herdr-profiles.ts";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { recordDesktopListener } from "./desktop-listener.ts";
import { appBuild } from "./app-revision.ts";
import { dirname, join } from "node:path";
import type { PendingMessage, SessionSnapshot } from "../shared/protocol.ts";
import { DEFAULT_PORT } from "../shared/protocol.ts";
import { isLoopbackBind, lanExposed } from "./access.ts";
import { DeviceStore, readDeviceRegistry, markBeforeMove, type StoredDevice } from "./devices.ts";
import { PreferenceStore } from "./preferences.ts";
import { readOmpHeldFilesSetting } from "./omp.ts";
import { browserCallsRefusal, browserGrantForPane, builtInBrowserFor, dropBuiltInBrowserLaunch, readAgentAliases, readBrowserToolSetting, useApprovalHub } from "./agent-launch.ts";
import { BROWSER_TOKENS_DIR } from "../shared/browser-tools.ts";
import { addressPcEndpoints, browserBlockedSites, ownAddresses } from "../shared/browser-policy.ts";
import { chromeProgram } from "./browser-host/chrome.ts";
import { cftPlatform, ChromeDownload } from "./browser-host/download.ts";
import { ServerBrowser, type OwnAttach } from "./browser-host/host.ts";
import { ownBrowsers, ownBrowsersStatus } from "./browser-host/own.ts";
import { agentBrowserChoice, ownBrowser, OVIS_AGENT_BROWSER, type OwnBrowserId } from "../shared/browser-own.ts";
import { entryCommand } from "./entries.ts";
import { ApprovalHub } from "./approvals/hub.ts";
import { AgentToolHub } from "./agent-tools/hub.ts";
import { BrowserCalls } from "./agent-tools/browser-calls.ts";
import { useAgentToolHub } from "./agent-tools/launch.ts";
import { harnessToolSetting } from "../shared/harness-tool.ts";

import { APPROVAL_ADAPTERS } from "./approvals/adapters.ts";
import { terminalWire } from "../shared/agent-descriptions.ts";
import { CodexServers, servedStatus, servedTurn, servedTurnEnd } from "./approvals/codex.ts";
import { SeenStore } from "./seen.ts";
import type { SeenFinish } from "../shared/seen.ts";
import { TailnetIdentitySource } from "./tailscale.ts";
import { SHELL_AGENTS, ShellAgentLocator } from "./shell-agent.ts";
import { AgentDetector, catalogLocator, defaultLoginProbe } from "./agent-catalog-detect.ts";
import { InstalledLookup } from "./installed-lookup.ts";
import { agentCatalogFor } from "./agent-catalog-routes.ts";
import { AGENT_CATALOG, catalogPlatform } from "../shared/agent-catalog.ts";
import { AgentInstaller } from "./agent-catalog-install.ts";
import { type BackgroundAgentDeps } from "./background-agent.ts";
import { herdrSocketPath, ping, sessionSnapshot } from "./herdr/client.ts";
import { coreAcp, coreConnection, coreEnvironmentSettled, coreRestoreScreen, coreSeenMarker, hcBin, hcMachine, NoAltRuntimeError, NoHerdrCoreError, runtime, setRuntime, startRuntime } from "./herdr-core/runtime.ts";
import { capabilities } from "./runtime/capabilities.ts";
import { chooseRuntime, runtimeService, type RuntimeChoice, type RuntimeService } from "./herdr-core/runtime-choice.ts";
import { moveService, type HcInstaller } from "./runtime-move-service.ts";
import { moveLockPath } from "./runtime-move-lock.ts";
import { bridgePins } from "./herdr-core/pin-label.ts";
import { herdrCoreFacts, rediscoverHc } from "./herdr-core/discovery.ts";
import { HC_RELEASE, hcInstallTarget, installHc } from "./herdr-core/install.ts";
import { userHome } from "./user-home.ts";
import { type HerdrCoreFacts, LOCAL_MACHINE, WINDOW_SECRET_ENV } from "../shared/machines.ts";
import { type AlertTiming, defaultStateDir } from "./push.ts";
import { mergeSiblingState, recordedLegacyCredential, siblingStateDir } from "./state-merge.ts";
import { mergeTailnetNodes, TailnetNodes } from "./tailnet-nodes.ts";
import { moveLegacyStateDir } from "./update-state.ts";
import { sweepSshDirs } from "./ssh.ts";
import { noteHookCommand, onChatSubmitted, OpenCodePromptState, readHeldApprovals } from "./prompt.ts";
import { readToldModes, readToldSessions } from "./conversation.ts";
import { publishConversationDelta } from "./conversation-delta.ts";
import { connectUpdater, type UpdateService } from "./update-api.ts";
import { HerdrUpdater } from "./herdr-update.ts";
import { PortalService } from "./portal.ts";
import { RelayService } from "./relay/service.ts";
import { AccountMailbox, accountServiceUrl, passAccountService } from "./account/mailbox.ts";
import { PcAccountState } from "./account/pc-binding.ts";
import { savedServerId } from "./relay/identity.ts";
import { snapshotPorts } from "./account/snapshot-ports.ts";
import { mergeLocalRevokes, migrateAccountState, realStateDirectory } from "./account/legacy-state.ts";
import { deviceStoreRows } from "./account/device-store-rows.ts";
import { mergeAccountState } from "./account/account-merge.ts";
import { AccountMove } from "./account/account-move.ts";
import { AccountIntroductions } from "./account/introductions.ts";
import { openPcAccountSocket } from "./account/recovery-server.ts";
import { PendingRedemptions, type PendingRedemption } from "./account/pending.ts";
import { JoinNotices } from "./join-notices.ts";
import { askScreenForKey, KeyProofPairings } from "./account/key-proof.ts";
import { desktopOwnerChannel, desktopOwnerFdChannel, LOCAL_CONFIRM_FILE, LocalConfirms, openConfirmListener, openOnDesktop, takeDesktopOwnerFd } from "./account/local-confirm.ts";
import { Telemetry } from "./telemetry.ts";
import { UsageService } from "./usage.ts";
import { createSystemSampler, type SystemSampler } from "./system-stats.ts";
import { CLIProxyService } from "./cliproxy.ts";
import { CLIProxyRoutes } from "./cliproxy-routes.ts";
import { UsageLoginService } from "./usage-login.ts";
import { UsageAccountList } from "./usage-account-list.ts";
import { PeerUsageSync } from "./usage-peer.ts";
import { VoiceService } from "./voice.ts";
import { hostname as hostName, networkInterfaces } from "node:os";
import { projectKeyOf } from "./memory/project-key.ts";
import { knownSecrets } from "./memory/secrets.ts";
import { MemoryStore } from "./memory/store.ts";
import { loopbackRelay, registerBridge, relayTarget } from "./bridge.ts";
import { PiSessionReader } from "./pi-session-metadata.ts";
import { HerdrSidebarConfig, herdrConfigPath, snapshotWithoutHiddenTokens } from "./herdr-sidebar.ts";
import { closeCodexDaemonSources } from "./codex-daemon.ts";
import { holdOpenCodeNative , openCodeNativeState } from "./opencode-native.ts";
import { holdCommandHistory } from "./claude-command-history.ts";
import { holdFilePool } from "./file-pool.ts";
import type { MachineHc } from "./herdr-core/machine-files.ts";
import { handleRequest, type RequestServices, type ServerContext } from "./dispatch.ts";
import { catalogLocate, startSideQuestions } from "./side-question.ts";
import { lanHttpsCertificate, lanHttpsConfig, privateLanAddresses, privateLanPeer, type LanHttpsConfig } from "./lan-https.ts";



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
 * stops waiting (SUBMIT_TIMEOUT_MS in src/lib/ws.ts), so a message it gave up on never
 * reaches the pane later.
 */
export const SUBMIT_DEADLINE_MS = 45_000;
const DRAFT_CLEAR_WAIT_MS = 1_500;
const DRAFT_CLEAR_POLL_MS = 50;
const SHUTDOWN_DRAIN_MS = 4_000;


/**
 * What Bun.serve admits before a route runs (64 MiB). The ~55.9 MB body of a 40 MiB file is under it,
 * so the attachment route answers it with its JSON reason. The browser refuses a file over
 * MAX_ATTACHMENT_BYTES before it uploads (src/lib/api.ts), so only a non-browser client that sends
 * more than this can still see Bun's own empty 413.
 */
const BUN_BODY_CEILING = 64 * 1024 * 1024;

export function herdrCoreInstaller(): HcInstaller {
  return {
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

export function createServer(
  provided: {
    profile?: "machine";
    machineEngine?: string;
    machineRefusal?: () => string | null | Promise<string | null>;
    port?: number;
    hostname?: string;
    ipv6Loopback?: boolean;
    lanHttps?: LanHttpsConfig;
    token?: string;
    /** where VAPID keys and push subscriptions persist; tests pass a temp dir */
    stateDir?: string;
    siblingStateDir?: string | null;
    /** the PC's own Tailscale login, for the identity check; tests set it, otherwise `tailscale status` says */
    tailscaleOwner?: string | null;
    /** the operator declares `tailscale serve` as this install's only ingress; OVIS_TAILSCALE_SERVE_ONLY=1 says the same */
    tailscaleServeOnly?: boolean;
    /** the tailnet identity behind the access check; unset, the tailscale CLI says. Tests pass one with their own status reader. */
    tailnet?: TailnetIdentitySource;
    /** the tailscale CLI the own window's Tailscale controls run; unset, the one this PC has (tailscaleBinary). Tests pass a fake. */
    tailscaleBinary?: string | null;
    codexHome?: string;
    grokHome?: string;
    /** Muse Code's data directory; defaults to XDG_DATA_HOME/muse or ~/.local/share/muse. Tests use an isolated store. */
    museData?: string;
    /** OpenCode's database; defaults to where OpenCode finds it (OPENCODE_DB, XDG_DATA_HOME). Tests use an isolated store. */
    opencodeDb?: string;
    openCodeStateDir?: string;
    devinDbPath?: string;
    hermesHome?: string;
    updates?: UpdateService;
    herdrUpdate?: HerdrUpdater;
    herdrCoreFacts?: () => HerdrCoreFacts | undefined;
    runtimeService?: RuntimeService;
    herdrCoreInstaller?: HcInstaller;
    launchAccepted?: () => boolean;
    portal?: PortalService;
    relay?: RelayService | (() => RelayService);
    accountService?: { url: string; fetch?: (request: Request) => Promise<Response> };
    /** the desktop app's per-launch secret for its own window; unset, OVIS_WINDOW_SECRET (shared/machines.ts) */
    windowSecret?: string;
    telemetry?: Telemetry;
    usage?: UsageService;
    peerUsageSync?: PeerUsageSync;
    system?: SystemSampler | null;
    /** Tests supply an isolated proxy service, never a user's configured instance. */
    cliProxy?: CLIProxyService;
    /** Tests use a disposable credential home and stand-in CLI binaries. */
    usageLogin?: UsageLoginService;
    voice?: VoiceService;
    machines?: boolean;
    relayPcSocket?: (url: string) => RelaySocket;
    relayPcDirectSocket?: (url: string) => RelaySocket;
    pcUpdateTimings?: { pollMs?: number; startMs?: number; checkMs?: number; offerMs?: number };
    /** how long this PC, added to an account over SSH, waits for its relay to come online before it answers (30 s) */
    accountAddRelayMs?: number;
    tailnetPcs?: TailnetPcsOptions;
    sshCandidates?: SshCandidatesOptions;
    /** a bridge this app starts on a PC (server/remote-entry.ts): its token is the credential its connection server holds, and no browser reaches it, so its snapshots go whole (#2160) */
    bridgeOnly?: boolean;
    /** false: the panes' files are on another machine (server/herdr-core/machine-entry.ts), so no route reads or makes files on this disk for them */
    localFiles?: boolean;
    /** with `localFiles: false`, the core that reads that machine's files there (herdr-core/machine-files.ts); without it they are all refused */
    machineFiles?: () => MachineHc;
    herdrProfiles?: () => Promise<HerdrMachineProfile[]>;
    herdrConfigPath?: string;
    registerBridge?: boolean;
    /** the token a connection server presents as this PC's bridge; random unless a test names it */
    bridgeToken?: string;
    pluginActionWaitMs?: number;
    submitDeadlineMs?: number;
    submitDelayMs?: number;
    pendingStartTimeoutMs?: number;
    piReceiptLimit?: number;
    alertTiming?: Partial<AlertTiming>;
    /** accept plain-http loopback push endpoints (server/push.ts); only tests delivering to push.fake.ts set it */
    pushLoopbackHttp?: boolean;
    desktopActivity?: boolean;
    /** Step 2 defaults to on unless OVIS_ACCOUNT_OPENS_ALL=0; screen proof (server/account/local-confirm.ts) exists only with it. */
    accountOpensAll?: boolean;
    /** the platform the key confirm is decided by; tests name another than this machine's */
    platform?: NodeJS.Platform;
    /** the desktop app's end of the desktop-owner channel (`takeDesktopOwnerFd`); used only with `accountOpensAll` */
    desktopOwner?: { input: ReadableStream<Uint8Array>; write(line: string): void };
    /** opens the local confirm page on this PC's desktop (openOnDesktop); tests name another */
    openBrowser?: (url: string) => boolean | Promise<boolean>;
    backgroundWait?: { grace: number; limit: number };
    statusNow?: () => number;
    herdrIdentity?: () => string | null;
    attachRetryForMs?: number;
    attachHeldRetryMs?: number;
    attachRelookupForMs?: number;
    attachHoldMs?: number;
    piSessionDeadlineMs?: number;
    terminalAttach?: boolean | (() => Promise<boolean>);
    backgroundAgentRead?: BackgroundAgentDeps["read"];
    sidecar?: boolean | (() => boolean);
    shellAgents?: ShellAgentLocator;
    agentDetector?: AgentDetector;
  } = {},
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
    token: "", hostname: "127.0.0.1", ipv6Loopback: false, lanHttps: undefined, portal: undefined,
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
  const windowSecret = options.windowSecret ?? process.env[WINDOW_SECRET_ENV] ?? "";
  // nothing this server starts (a shell, an agent, an SSH session) is handed the window's secret
  delete process.env[WINDOW_SECRET_ENV];
  // A folder of another relay identity is another PC, not a source of rows, account state or pairings, Step 2 on or
  // off (P12, T48): asked before its pin counts for anything, so another PC's folder changes nothing for a PC that
  // follows no list
  // The local pairing registry and owner socket both need the private folder even on a first, accountless run.
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const sameIdentity = (other: string) => { const [mine, theirs] = [savedServerId(stateDir), savedServerId(other)]; return mine === undefined || theirs === undefined || mine === theirs; };
  const candidate = options.siblingStateDir;
  if (!realStateDirectory(stateDir)) throw new Error(`Not a real state directory: ${stateDir}`);
  const sibling = candidate && realStateDirectory(candidate) && sameIdentity(candidate) ? candidate : null;
  const opensAll = true;
  /** paired devices (server/devices.ts) and the PC's Tailscale login: the two ways in besides the token and this PC itself */
  const ovisRelay = (typeof options.relay === "function" ? options.relay() : options.relay)
    ?? new RelayService({ stateDir, accountService: passAccountService(options.accountService?.url), ...(options.accountService?.fetch ? { accountFetch: options.accountService.fetch } : {}) });
  const serverIdNow = () => ovisRelay.currentIdentity()?.server_id ?? null;
  const activeMigration = migrateAccountState(stateDir);
  const siblingMigration = sibling ? migrateAccountState(sibling) : null;
  const sharedRevokes = sibling && !activeMigration ? mergeLocalRevokes(stateDir, sibling) : null;
  const migrationError = activeMigration ?? sharedRevokes ?? siblingMigration;
  const pcAccount = PcAccountState.open(stateDir);
  // A locally numbered account member proves this is not a first installation. A missing PC binding must not be replaced by a sibling's.
  if (!existsSync(join(stateDir, "account-pc.json"))) {
    const registry = readDeviceRegistry(join(stateDir, "devices.json"), false);
    if (registry.kind === "ok" && registry.devices.some(row => row.account && !row.imported && (row.origin?.admit_no ?? 0) > 0)) {
      pcAccount.unwritten(new Error("The PC's account binding is missing beside its account members"));
    }
  }
  if (sibling && migrationError === null && pcAccount.strict === null) pcAccount.takeSibling(sibling);
  const blocked = migrationError ?? pcAccount.strict;
  const untouched = blocked !== null;
  if (blocked) console.error(blocked);
  const accountMerge = sibling && !untouched ? mergeAccountState(stateDir, sibling) : null;
  // A browser-only folder never saved a relay identity: the twin rows and the merge record are the evidence, scoped to
  // the one identity this PC has; two different identities are two PCs and witness nothing.
  const ownIdentity = opensAll && sibling ? savedServerId(stateDir) : undefined;
  const otherIdentity = opensAll && sibling ? savedServerId(sibling) : undefined;
  const ownBinding = pcAccount?.binding()?.bind_id;
  const otherBinding = opensAll && sibling ? PcAccountState.open(sibling).binding()?.bind_id : undefined;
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
  const accountBlocked = migrationError ?? accountMerge;
  // the tailnet nodes the owner removed stay removed in both folders, as their tombstones do (tailnet-nodes.ts)
  let tailnetMerge: string | null = null;
  if (sibling && !untouched) {
    try { tailnetMerge = mergeTailnetNodes(stateDir, sibling); }
    catch (error) { tailnetMerge = `cannot merge the tailnet nodes of ${sibling}: ${error instanceof Error ? error.message : String(error)}`; }
  }
  const tailnetNodes = new TailnetNodes(stateDir, tailnetMerge, Date.now, sibling && !untouched ? sibling : null);
  const opened: { rows: ReturnType<typeof deviceStoreRows> | null } = { rows: null };
  const rowsForDevices = (devices: DeviceStore) => opened.rows = deviceStoreRows({ stateDir, serverId: serverIdNow, pc: pcAccount }, devices,
    key => accountMailbox.listHeld(key));
  const devices: DeviceStore = new DeviceStore(stateDir, merge?.devicesBlocked ?? pcAccount.strict, accountBlocked, {
    pc: pcAccount, joinedRows: rowsForDevices, siblingLegacyCredential,
    foreignSibling: !!candidate && realStateDirectory(candidate) && !sibling,
  });
  devices.attachTailnetNodes(tailnetNodes);
  // a join is told to every window of this PC that opens until one of them sees it (server/join-notices.ts)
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
  const accountMove = pcAccount === null ? null : AccountMove.open({ stateDir, sibling: sibling ?? null, devices, relay: ovisRelay,
    mailbox: accountMailbox });
  // the machine profile has no open install: from its first answer only the caller on its owner's socket and a device through the relay with its proof get in
  if (options.profile === "machine") devices.closeGate();
  const preferences = new PreferenceStore(stateDir);
  readOmpHeldFilesSetting(() => preferences.get().settings.ompHeldFiles === true);
  // the desktop app names the file its built-in browser's endpoint is in (app/electron/src/children.ts serverEnv); the
  // agent's browser tool starts through this same program's browser-cdp entry (server/browser-cdp.ts). Without the app,
  // the server runs a browser of its own where the PC has one (server/browser-host/host.ts), its endpoint open while
  // the setting is on. A PC without Chrome or Edge gets Chrome for Testing once its owner asks for it in Settings
  // (server/browser-host/download.ts). Or the person's own browser, when they chose it for their agents (Settings →
  // Browser, the shared `agentBrowser` setting): driven by this server on every PC, the desktop app's too
  // (server/browser-host/own.ts)
  const desktopApp = process.env["OVIS_DESKTOP_APP"] === "1";
  const browserDir = join(stateDir, "browser");
  const installedBrowser = desktopApp ? null : chromeProgram(process.platform, process.env);
  const testingPlatform = desktopApp || installedBrowser !== null ? null : cftPlatform(process.platform, process.arch);
  const chromeDownload = testingPlatform === null ? null : new ChromeDownload(browserDir, testingPlatform);
  const browserProgram = (): string | null => installedBrowser ?? chromeDownload?.installed() ?? null;
  // whether this PC's server runs the Ovis browser itself (no desktop app lends its built-in one)
  const runsOvisBrowser = installedBrowser !== null || chromeDownload !== null;
  const ownChoice = (): OwnBrowserId | null => {
    const chosen = agentBrowserChoice(preferences.get().settings.agentBrowser);
    return chosen === OVIS_AGENT_BROWSER ? null : chosen;
  };
  const ownAttach = (): OwnAttach | null => {
    const id = ownChoice();
    if (id === null) return null;
    // one not installed (any more) has no file: its agents are told to open it, never given another browser
    const found = ownBrowsers(process.platform, process.env).find((browser) => browser.id === id);
    return { id, name: ownBrowser(id)!.name, portFile: found?.portFile ?? "" };
  };
  const serverBrowser = new ServerBrowser({
    dir: browserDir, tokensDir: join(stateDir, BROWSER_TOKENS_DIR), program: browserProgram, attach: ownAttach,
    enabled: () => ownChoice() !== null || (runsOvisBrowser && preferences.get().settings.builtInBrowser === true),
    rules: {
      policy: () => ({
        blocked: browserBlockedSites(preferences.get().settings.browserBlockedSites),
        ovis: [
          ...[server.port, lanHttps?.port].flatMap((port) => typeof port === "number" && port > 0 ? [{ host: "localhost", port }] : []),
          ...addressPcEndpoints((() => { try { return JSON.parse(readFileSync(join(stateDir, "address-pcs.json"), "utf8")); } catch { return null; } })()),
        ],
      }),
      ownAddresses: () => ownAddresses(networkInterfaces()),
    },
  });
  let serverBrowserOn = false;
  // set once the server stops: a download that ends after that opens nothing
  let browserStopped = false;
  const followBrowserSetting = (): void => {
    const on = serverBrowser.enabled && (ownChoice() !== null || browserProgram() !== null);
    if (browserStopped || on === serverBrowserOn) return;
    serverBrowserOn = on;
    if (on) serverBrowser.start().catch((error: unknown) => console.error(`The server's browser endpoint did not open: ${error instanceof Error ? error.message : String(error)}`));
    // turned off: the endpoint closes, and every launch's token with it, but where the desktop app's built-in browser
    // answers the same tokens (its door, while the person's own browser is no longer chosen)
    else void serverBrowser.stop(!runsOvisBrowser);
  };
  followBrowserSetting();
  const stopFollowingBrowserSetting = preferences.subscribe(followBrowserSetting);
  // hc's settings file is the person's own too: it takes only the choice they made here, never a default
  let restoreLostScreen = preferences.get().settings.restoreLostScreen;
  const writeRestoreScreen = (on: unknown): void => {
    if (typeof on === "boolean") coreRestoreScreen(on).catch((error: unknown) => console.warn(`herdr-core: restore_screen could not be written: ${error instanceof Error ? error.message : String(error)}`));
  };
  // a choice made once is kept in hc's file: written again at each start (nothing when it says so already), so a write
  // that failed, or an hc updated to take the key since, ends up as the switch shows
  writeRestoreScreen(restoreLostScreen);
  preferences.subscribe((next) => {
    const on = next.settings.restoreLostScreen;
    if (on === restoreLostScreen) return;
    restoreLostScreen = on;
    writeRestoreScreen(on);
  });
  // the Ovis browser's endpoint, or this server's own, which drives the person's browser when they chose it
  const ovisBrowserDoor = desktopApp ? process.env["OVIS_BROWSER_CDP"] || null : runsOvisBrowser ? serverBrowser.portFile : null;
  readBrowserToolSetting(() => preferences.get().settings.agentBrowserTools, join(stateDir, "browser tools"), {
    door: () => ownChoice() !== null ? serverBrowser.portFile : ovisBrowserDoor,
    enabled: () => ownChoice() !== null || preferences.get().settings.builtInBrowser === true,
    tokensDir: join(stateDir, BROWSER_TOKENS_DIR),
    command: entryCommand("browser-cdp"),
  });
  // a turn a hook tells of goes to the status of its pane, and a command it ran to the chat's send of it: no hook runs
  // before the core below starts an agent
  const approvals = new ApprovalHub(join(stateDir, "approval hooks"), APPROVAL_ADAPTERS, {
    chatConnected: (paneId): boolean => core.chatConnected(paneId),
    onTurn: (paneId, kind, turn) => { core.hookTurn(paneId, kind, turn); agentTools?.hookTurn(paneId, turn); },
    onCommand: (paneId, kind, command) => noteHookCommand(paneId, kind, command),
    onContext: (paneId, context) => core.hookContextChanged(paneId, context),
    onDelta: (paneId, _kind, delta) => publishConversationDelta(paneId, delta),
    // pi's approvals stay on until a browser turns the shared setting off
    wanted: (kind) => kind !== "pi" || preferences.get().settings.piApprovals !== false,
  });
  const codexServers = new CodexServers(approvals);
  // the agents this server drives over ACP run under keepers in this PC's own herdr-core; the ones an earlier run
  // started are taken up again, as their keepers outlive the server
  const acp = coreAcp();
  const acpReady = acp ? coreEnvironmentSettled().then(() => acp.restore()).then(() => true, (error: unknown) => {
    console.warn(`acp: could not take up the earlier run's children: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }) : undefined;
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
  const usageLogin = options.usageLogin ?? new UsageLoginService();
  usageLogin.persistTo(stateDir);
  const usage = options.usage ?? new UsageService(undefined, undefined, (refresh, skipped) => cliProxy.report(refresh, skipped));
  const usageAccounts = new UsageAccountList(stateDir, usage, () => cliProxy.hiddenChanged());
  const peerUsageSync = options.peerUsageSync ?? new PeerUsageSync({
    peers: () => (machines?.list() ?? []).flatMap((machine) => {
      if (machine.id === LOCAL_MACHINE || !machine.enabled || machine.state !== "connected") return [];
      const endpoint = machines!.endpoint(machine.id);
      if (!endpoint) return [];
      return [{ id: machine.id, name: machine.name, endpoint, windowOnly: machines!.ownWindowDrives(machine.id) }];
    }),
    knownPeerIds: () => new Set((machines?.list() ?? []).filter((machine) => machine.id !== LOCAL_MACHINE && machine.enabled).map((machine) => machine.id)),
    localName: () => machines?.list().find((machine) => machine.id === LOCAL_MACHINE)?.name ?? hostName(),
    clientId: () => serverIdNow() ?? createHash("sha256").update(stateDir).digest("hex").slice(0, 32),
    bootId,
  });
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
  const voice = options.voice ?? new VoiceService({ stateDir, env: process.env, fetch });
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
  /** what lets Portal open an address: this server's own values, never a request's */
  const portalGuards = () => ({ tokenSet: token !== "", serveOnly });

  const shellAgents = options.shellAgents ?? new ShellAgentLocator({ probe: null });
  const agentDetector = options.agentDetector ?? new AgentDetector({ locate: catalogLocator({ probe: null }) });
  // the side questions' copies a run before this one could not throw away, found with the CLI that made them (side-question.ts)
  void startSideQuestions(join(stateDir, "side-questions.json"), catalogLocate(agentDetector));
  const catalogPlatformHere = catalogPlatform(process.platform);
  // the agent's version as the catalog reads it (its version flag, kept per executable): none read is none supported
  readHeldApprovals(approvals);
  readToldModes((paneId) => approvals.toldMode(paneId));
  readToldSessions((paneId, kind) => approvals.toldSession(paneId, kind));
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
  const agentInstaller = new AgentInstaller(agentDetector);
  const openCodeState = new OpenCodePromptState();
  const draftTimer = setInterval(() => openCodeState.prune(), 60_000);
  draftTimer.unref();
  // a snapshot as a browser is told it, wherever it goes: without the token values herdr's sidebar rows hide (#2160).
  // A bridge this app starts on a PC (`bridgeOnly`, server/remote-entry.ts) serves only its connection server, with
  // the credential it registered as its token: that server applies its own rows, so it gets every snapshot whole.
  const shownSnapshot = <S extends SessionSnapshot>(snapshot: S): S => options.bridgeOnly ? snapshot : snapshotWithoutHiddenTokens(herdrSidebar.get(), snapshot);
  const browserSnapshot = options.profile === "machine" ? <S extends SessionSnapshot>(snapshot: S): S => machineSnapshot(shownSnapshot(snapshot)) : shownSnapshot;
  let agentTools: AgentToolHub | null = null;
  /** the agent tools' browser calls, whose steps the right panel tells (GET /api/browser/steps) */
  let browserCalls: BrowserCalls | null = null;
  const core = createCore({ options: { ...options, acp, codexServers, stateDir, serverBrowser, serverBrowserFeature: () => ownChoice() !== null ? "server-browser" : !runsOvisBrowser ? null : browserProgram() === null ? "server-browser-download" : "server-browser", serverBrowserOff: () => !serverBrowser.enabled, openCodeState, orderSequence, ...(options.profile === "machine" ? { herdrFailure: machineFailure } : {}), serverId: () => ovisRelay.serverId(), seenMoved: (from, to, renumber) => { void seen.moved(LOCAL_MACHINE, from, to, renumber).catch((error) => console.warn("seen: could not carry local reads:", error)); },
    hookContextOf: (paneId, kind) => approvals.contextOf(paneId, kind),
    chatLeft: () => approvals.releaseUnwatched(),
    observeHookAgent: (paneId, kind) => approvals.observeContextAgent(paneId, kind),
    paneVacated: (paneId) => { approvals.forget(paneId); codexServers.forget(paneId); agentTools?.runs.forgetTerminal(paneId); },
  }, devices, preferences, usage, usageLogin, browserSnapshot, TYPED_SETTLE_MS, KEY_SETTLE_MS, SUBMIT_DEADLINE_MS, SUBMIT_DELAY_MS, DRAFT_CLEAR_WAIT_MS, DRAFT_CLEAR_POLL_MS });
  const { machines, collector, queueFirstMessage, push } = core;
  // the person's own browser chosen or let go, or this PC's browser turned on or off: every device hears whether this
  // PC now shows agents' tabs (one turned off is asked for none)
  let ownChosen = ownChoice(), browserOn = serverBrowser.enabled;
  preferences.subscribe(() => {
    const chosen = ownChoice(), on = serverBrowser.enabled;
    if (chosen === ownChosen && on === browserOn) return;
    ownChosen = chosen;
    browserOn = on;
    core.featuresChanged();
  });
  const seen = new SeenStore(stateDir, (pc, epoch) => machines?.finishEnded(pc, epoch) ?? false);
  machines?.subscribe((event) => {
    if (event.type !== "machine-message" || event.machine_id === LOCAL_MACHINE || event.message.type !== "pane-moved") return;
    void seen.moved(event.machine_id, event.message.from, event.message.to).catch((error) => console.warn("seen: could not carry remote reads:", error));
  }, { internal: true });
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
  // started after createCore's Node probe (server/pty/sidecar.ts), which can hold the thread up to 10 s: that wait
  // would count against the read's own 2.5 s limit, and a read cut short leaves the owner unknown for 5 minutes
  identityOf(false, null);
  const bridgeToken = options.bridgeToken ?? randomBytes(32).toString("hex");
  const memory = new MemoryStore({ dir: join(stateDir, "memory"), now: Date.now, hostName: hostName(), knownSecrets: () => knownSecrets(process.env, [token, bridgeToken]), projectKeyOf });
  const piReader = new PiSessionReader({ deadlineMs: options.piSessionDeadlineMs });

  type PortalStartup = { ok: true } | { ok: false; error: unknown };
  let settlePortalStartup!: (result: PortalStartup) => void;
  let portalStartupResult: PortalStartup | undefined;
  const portalStartup = new Promise<PortalStartup>((resolve) => {
    settlePortalStartup = (result) => {
      if (portalStartupResult !== undefined) return;
      portalStartupResult = result;
      resolve(result);
    };
  });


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
  const server = Bun.serve<SocketData>({
    port: options.port ?? (envPort ? Number(envPort) : DEFAULT_PORT),
    hostname,
    maxRequestBodySize: BUN_BODY_CEILING,

    fetch: (request, bunServer) => handleRequest(request, socketContext(bunServer)),

    websocket: core.websocket,
  });
  let ipv6: Bun.Server<SocketData> | null = null;
  if (ipv6Loopback) {
    try {
      ipv6 = Bun.serve<SocketData>({
        hostname: "::1", port: server.port, maxRequestBodySize: BUN_BODY_CEILING,
        fetch: (request, bunServer) => handleRequest(request, socketContext(bunServer)),
        websocket: core.websocket,
      });
    } catch (error) {
      server.stop(true);
      core.stop(() => clearInterval(draftTimer));
      piReader.close();
      throw error;
    }
  }
  // the machine profile's local owner: the caller on <state folder>/serve.sock, which only this account (and
  // root) can connect to. Bun gives a socket the umask's mode: it is made under 077, the owner's umask comes
  // back for everything made afterwards, and the file is 0600 before anything is served
  let ownerListener: Bun.Server<SocketData> | null = null;
  if (options.profile === "machine") {
    const path = ownerSocketPath(stateDir);
    const umask = process.umask(0o077);
    try {
      ownerListener = Bun.serve<SocketData>({
        unix: path, maxRequestBodySize: BUN_BODY_CEILING,
        // a request with no Host (HTTP/1.0) names no host at all: refused like any other that is not exactly localhost
        fetch: (request, bunServer) => request.headers.has("host")
          ? handleRequest(request, { ...socketContext(bunServer), get port() { return server.port; }, ownerSocket: true })
          : machineUnauthorized(new URL(request.url, "http://localhost").pathname),
        websocket: core.websocket,
      });
      chmodSync(path, 0o600);
    } catch (error) {
      ownerListener?.stop(true);
      server.stop(true);
      core.stop(() => clearInterval(draftTimer));
      piReader.close();
      throw new Error(`The machine profile cannot serve its owner on ${path} (${(error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : String(error))})`, { cause: error });
    } finally {
      process.umask(umask);
    }
  }

  const requestLog = new RequestLog(stateDir);
  // a port file an earlier run left names a port anyone may have taken since
  try { rmSync(join(stateDir, LOCAL_CONFIRM_FILE), { force: true }); }
  catch (error) { console.error(`${LOCAL_CONFIRM_FILE} could not be removed: ${error instanceof Error ? error.message : String(error)}`); }
  const localConfirms = opensAll ? new LocalConfirms() : undefined;
  // a page that cannot open leaves acts waiting for the desktop app's channel; it never fails the start
  const openConfirms = () => {
    if (!localConfirms) return null;
    try { return openConfirmListener(localConfirms, { stateDir }); }
    catch (error) { console.error(`The local confirm page did not open: ${error instanceof Error ? error.message : String(error)}`); return null; }
  };
  // While this PC is in an account, or cannot tell whether it is, its screen approves exact keys.
  let confirmListener = devices.accountPolicyActive() ? openConfirms() : null;
  const syncConfirmListener = () => {
    if (devices.accountPolicyActive()) confirmListener ??= openConfirms();
    else { confirmListener?.stop(); confirmListener = null; }
  };
  const desktopOwner = localConfirms && options.desktopOwner ? desktopOwnerChannel(localConfirms, options.desktopOwner) : null;
  // devices that redeemed a code and proved their key, waiting for this PC's screen (server/account/pending.ts)
  const pendingRedemptions = localConfirms ? new PendingRedemptions({
    serverId: () => ovisRelay.currentIdentity()?.server_id ?? null,
    // every drop is journalled (P24), with the key and the name it gave, so the device history names it
    journalDrop: () => {},
    release: (codeId, key) => devices.releaseRedemption(codeId, key),
  }) : undefined;
  // a code that ends takes what waits on it, however it ends
  if (pendingRedemptions) devices.onPairingEnded((codeId) => pendingRedemptions.dropCode(codeId));
  // a key confirm needs a screen this PC can prove: Linux in this release; elsewhere pairing is as before
  const keyProofPairings = localConfirms && pendingRedemptions && (options.platform ?? process.platform) === "linux"
    ? new KeyProofPairings({ pending: pendingRedemptions, seams: devices }) : undefined;
  devices.onKeyRemoved((key, cause) => pendingRedemptions?.dropKey(key, cause));
  const askScreen = localConfirms && keyProofPairings ? (entry: PendingRedemption) => askScreenForKey(localConfirms, keyProofPairings, entry) : undefined;
  const stopBindingWatch = pcAccount?.onBindingChange(() => {
    for (const entry of localConfirms?.pending() ?? []) {
      if (entry.action.kind !== "unlock") localConfirms?.withdraw(entry.id);
    }
    for (const entry of pendingRedemptions?.list() ?? []) pendingRedemptions?.decline(entry.id);
    syncConfirmListener();
  });
  const stopRelayAccountWatch = pcAccount?.onBindingChange(() => ovisRelay.accountChanged());
  const recoverySocket = openPcAccountSocket({ stateDir, devices, relay: ovisRelay, accountMailbox, addedRelayOnlineMs: options.accountAddRelayMs });
  const readPorts = () => snapshotPorts({ devices, pc: pcAccount, serverId: serverIdNow,
    lastVersion: () => accountRows?.store()?.lastVersion(pcAccount.account()) ?? null,
    commitList: snapshot => {
      devices.reconcileSnapshotMembers(snapshot);
      accountRows?.store()?.commitList(snapshot);
    },
  });
  const services: RequestServices = {
    runtimeMove: options.runtimeService ? moveService({
      stateDir, port: server.port ?? DEFAULT_PORT, serving: runtime, facts: () => options.runtimeService?.facts(),
      lock: { path: moveLockPath(herdrSocketPath()) },
      stores: { codexHome: options.codexHome, opencodeDb: options.opencodeDb, hermesHome: options.hermesHome, piReader },
      holdsPending: core.holdsPending,
      inputEmpty: core.inputEmpty,
      lane: core.serialize,
      settleAfterTyping: core.settleAfterTyping,
      accepted: () => options.launchAccepted?.() ?? true,
      switching: () => options.runtimeService?.switching?.() ?? false,
      switchRuntime: () => { const answer = options.runtimeService!.request("herdr-core"); return answer.ok ? null : answer.message; },
      ...(options.herdrCoreInstaller ? { installer: options.herdrCoreInstaller } : {}),
    }) : null,
    options, relay: ovisRelay, relayReceiptIds: new RelayReceiptIds(), hostname, token, windowSecret, bridgeToken, bootId, devices, joins, accountMailbox, accountIntroductions: new AccountIntroductions(Date.now, join(stateDir, "account-introductions.json")), accountHolds, accountRows, preferences, herdrSidebar, identityOf, serveOnly, tailnetNodes, whoisNode: (address: string) => tailnet.node(address), portalGuards, shellAgents, agentDetector, agentOffered, agentInstaller, openCodeState, approvals, acp, cliProxyRoutes, usageLogin, usage, usageAccounts, peerUsageSync, systemSampler, fontsDir: join(stateDir, "fonts"), voice, memory, browserSnapshot, core, seen, piReader, orderSequence, clientConnectionLog, requestLog, portalStartup,
    accountMove,
    serverBrowser,
    ownBrowsers: () => ownBrowsersStatus(ownBrowsers(process.platform, process.env), agentBrowserChoice(preferences.get().settings.agentBrowser), serverBrowser.attached?.id ?? null),
    browserSteps: () => browserCalls?.steps() ?? [],
    chromeDownload: chromeDownload === null ? null : {
      get state() { return chromeDownload.state; },
      // once it is in, the endpoint opens where the setting is on, and every device hears this PC now runs a browser
      start: () => chromeDownload.start().then(() => { followBrowserSetting(); core.featuresChanged(); }),
    },
    get localConfirms() { return devices.accountPolicyActive() ? localConfirms : undefined; },
    get pendingRedemptions() { return devices.accountPolicyActive() ? pendingRedemptions : undefined; },
    get keyProofPairings() { return devices.accountPolicyActive() ? keyProofPairings : undefined; },
    get askScreenForKey() { return devices.accountPolicyActive() ? askScreen : undefined; },
    tailscaleBinary: options.tailscaleBinary,
    get openConfirmPage() {
      if (!devices.accountPolicyActive()) return undefined;
      return async () => confirmListener !== null && await (options.openBrowser ?? openOnDesktop)(`http://127.0.0.1:${confirmListener.port}/`);
    },
    get portalStartupResult() { return portalStartupResult; },
  };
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
            // the port is the main listener's: Portal and /api/access route plain http to it, never to this TLS one
            ? handleRequest(request, { ...socketContext(bunServer), get port() { return server.port; }, lanHttps: true })
            : new Response("forbidden", { status: 403 }),
          websocket: core.websocket,
        });
        lanListeners.push(listener);
        port = listener.port ?? port;
      }
      lanHttps = { port, addresses, sha256: certificate.sha256 };
    } catch (error) {
      for (const listener of lanListeners.splice(0)) listener.stop(true);
      console.error(`LAN HTTPS is off: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (options.portal) {
    // a Portal that ends on its own is started again only while this server's own token and serve-only allow it
    options.portal.authorize(portalGuards);
    let resume: Promise<void>;
    try {
      resume = options.portal.resume({ port: server.port ?? DEFAULT_PORT, ...portalGuards() });
    } catch (error) {
      resume = Promise.reject(error);
    }
    void resume.then(
      () => settlePortalStartup({ ok: true }),
      (error: unknown) => settlePortalStartup({ ok: false, error }),
    );
  } else {
    settlePortalStartup({ ok: true });
  }

  // the app's SSH tunnel reaches a bridge on the PC's 127.0.0.1 only (#1960)
  const target = options.registerBridge ? relayTarget(hostname) : null;
  const relay = target ? loopbackRelay(target, server.port ?? 0) : null;
  const registration = options.registerBridge ? registerBridge(relay?.port ?? server.port ?? 0, bridgeToken, recoverySocket ? { recoverSocket: recoverySocket.path } : {}) : null;

  const releaseOpenCodeNative = holdOpenCodeNative();
  const releaseFilePool = holdFilePool();
  const releaseCommandHistory = holdCommandHistory();
  core.start();

  // No deferred listener from a failed HTTP/LAN bind may replace a running server's hub.
  if (acp && process.platform !== "win32" && hcMachine() === null) {
    try {
      agentTools = new AgentToolHub({ dir: join(stateDir, "agent-tools"), acp, sidebar: core.sidebarTurns, detector: agentDetector,
        // the account PCs the desktop window opened are that window's alone: no agent lists or reaches them
        machines: () => machines?.list().filter((pc) => !machines.ownWindowDrives(pc.id)) ?? [], reach: id => machines?.ownWindowDrives(id) ? undefined : machines?.endpoint(id), hasHook: kind => approvals.answers(kind), approvals, freeInput: (pane, kind, sent, deadline, mayType) => core.freeAgentInput(pane, kind, sent, deadline, mayType), inputEmpty: (pane, kind) => core.inputEmpty(pane, kind),
        servedBy: (pane, kind) => {
          const sdk = terminalWire(kind)?.sdk;
          return sdk === "codex-server" ? servedStatus(pane) !== null : sdk === "opencode-service" ? openCodeNativeState().panes.includes(pane) : false;
        },
        servers: { codex: {
          launch: (pane, args, version) => codexServers.launch(pane, args, version), rebind: (from, to) => codexServers.rebind(from, to), forget: pane => codexServers.forget(pane),
          serving: pane => servedStatus(pane) !== null,
          lastEnd: pane => { const end = servedTurnEnd(pane); return end === "answered" || end === "failed" ? end : null; },
          startTurn: async (pane, input, clientId, mayWrite, outputSchema) => { const thread = servedStatus(pane)?.threadId; return thread ? servedTurn(pane, thread, input, clientId, mayWrite, outputSchema) : "unsent"; },
        } }, setting: () => harnessToolSetting(preferences.get().settings.agentHarnessTool), paneRunEpoch: () => preferences.paneRunEpoch,
        browser: { issue: kind => builtInBrowserFor(kind, null), drop: dropBuiltInBrowserLaunch },
        browserCalls: browserCalls = new BrowserCalls({ grant: caller => browserGrantForPane(caller.kind, caller.pane, { ...(caller.born !== undefined && { born: caller.born }), ...(caller.agent && { agent: caller.agent }) }), refusal: browserCallsRefusal, shots: join(stateDir, "agent-tools", "browser-shots") }),
        paneAgent: async pane => (await sessionSnapshot()).panes.find(each => each.pane_id === pane)?.agent ?? null });
      const hub = agentTools;
      void acpReady?.then(async restored => {
        if (!restored) throw new Error("ACP restore incomplete.");
        const terminals = await hub.reconcileLaunches();
        if (agentTools !== hub) return;
        hub.runs.reconcile(terminals, pane => acp.forPane(pane)?.id, run => hub.ownsNativeRun(run));
        await hub.reconcilePanes().catch(() => undefined);
        if (agentTools !== hub) return;
        hub.listen();
        useAgentToolHub(hub);
        // a message a person sends from the chat is their input too: a FAP terminal child there becomes theirs (G9)
        onChatSubmitted(pane => agentTools?.personTyped(pane));
      }).catch((error: unknown) => {
        console.warn(`Agent tools are off: ${error instanceof Error ? error.message : String(error)}`);
        hub.close(); if (agentTools === hub) { agentTools = null; browserCalls = null; }
      });
      preferences.subscribe(() => agentTools?.settingsChanged());
    } catch { console.warn("Agent tools unavailable for this state directory."); }
  }
  // an agent an earlier run started keeps its hook for its whole life: once the core and the agent tools are here to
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
      accountMove?.stop();
      accountMailbox.stop();
      accountRows?.stop();
      devices.stop();
      void ovisRelay.shutdown();
      settlePortalStartup({ ok: false, error: new Error("Server stopped before Portal startup cleanup completed") });
      const stoppingMachines = core.stop(() => {
        clearInterval(draftTimer);
        openCodeState.clear();
        void options.portal?.shutdown();
        registration?.close();
        relay?.stop();
        closeCodexDaemonSources();
        releaseOpenCodeNative();
      });
      piReader.close();
      stopPinBridge?.stop();
      void usageLogin.stopAll();
      void shellAgents.stop();
      useApprovalHub(null);
      codexServers.stop();
      approvals.stop();
      acp?.close();
      useAgentToolHub(null); agentTools?.close(); agentTools = null;
      agentDetector.close();
      stopFollowingBrowserSetting();
      // its agents keep running in the core: their tokens and the endpoint's port serve again once the server is back
      browserStopped = true;
      void serverBrowser.stop(true);
      server.stop(true);
      ipv6?.stop(true);
      ownerListener?.stop(true);
      stopBindingWatch?.();
      stopRelayAccountWatch?.();
      confirmListener?.stop();
      recoverySocket?.stop();
      desktopOwner?.stop();
      for (const listener of lanListeners) listener.stop(true);
      releaseFilePool();
      releaseCommandHistory();
      requestLog.close();
      return Promise.all([seen.close(), stoppingMachines]).then(() => undefined);
    },
  };
}

export async function serve(): Promise<void> {
  // before anything is spawned, so no child holds the desktop app's channel
  const desktopOwnerFd = takeDesktopOwnerFd(process.argv);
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
    // a folder a machine profile marked is its own, with or without the preview, before anything reads, moves or writes it
    const refusal = profileFolderRefusal(defaultStateDir());
    if (refusal !== null) {
      console.error(refusal);
      process.exit(1);
    }
  }
  moveLegacyStateDir();
  // SSH connection folders an earlier server left in /tmp; here, not in createServer, so tests never touch them
  if (!profile) void sweepSshDirs();
  // resolved once, for the same reason as in createServer
  const stateDir = ownership?.stateDir ?? defaultStateDir();
  if (!profile && fleetPreview() && process.platform !== "win32") {
    try {
      mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      holdForLife(join(stateDir, "serve.own"), "shared");
    } catch (err) {
      if (err instanceof OwnerGuardBusy) {
        console.error(`A machine profile serves the Ovis state folder ${stateDir}, so no server was started; give this one another OVIS_STATE_DIR.`);
        process.exit(1);
      }
      console.error(`The state folder's hold could not be taken, so a machine profile could start on it beside this server: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  let launchAccepted = process.env["OVIS_MANAGED"] !== "1";
  process.on("message", (message: unknown) => {
    if (message !== null && typeof message === "object" && (message as { type?: unknown }).type === "bridge-accepted") launchAccepted = true;
  });
  const startEnv = { ...process.env };
  let herdrCore: Awaited<ReturnType<typeof startRuntime>>;
  let choice: RuntimeChoice;
  let fallback: "no_herdr_core" | "no_alt_runtime" | undefined;
  let machineRefusal: () => string | null | Promise<string | null> = () => null;
  try {
    if (profile) {
      const engine = machineEngine(stateDir, Number(startEnv["PORT"] ?? 0));
      const refusal = await machineSocket(stateDir, engine);
      machineRefusal = machineSocketRefusal;
      setRuntime("herdr");
      choice = { runtime: "herdr", source: "env", reason: "machine profile" };
      herdrCore = null;
      console.log(`Machine engine: ${engine}${refusal ? ` (${refusal})` : ""}`);
    } else {
      choice = await chooseRuntime({ stateDir, port: Number(startEnv["PORT"] || DEFAULT_PORT), env: startEnv });
      setRuntime(choice.runtime);
      try {
        herdrCore = await startRuntime(stateDir);
      } catch (err) {
        const missing = choice.runtime === "herdr-core" && err instanceof NoHerdrCoreError ? "no_herdr_core"
          : choice.runtime === "alt-runtime" && err instanceof NoAltRuntimeError ? "no_alt_runtime" : null;
        if (choice.source !== "saved" || missing === null) throw err;
        console.error(`The ${choice.runtime} chosen in Settings cannot start (${err instanceof Error ? err.message : String(err)}); serving herdr.`);
        choice = { ...choice, runtime: "herdr" };
        fallback = missing;
        setRuntime("herdr");
        herdrCore = null;
      }
    }
  } catch (err) {
    console.error(`Ovis cannot start: ${err instanceof Error ? err.message : String(err)}.`);
    process.exit(1);
  }
  // a profile may have marked the folder while the runtime started: looked for again before this server says what it
  // serves or writes its first file there (telemetry.json); createServer looks once more
  const markedSince = profile ? null : profileFolderRefusal(stateDir);
  if (markedSince !== null) {
    console.error(markedSince);
    herdrCore?.stop();
    process.exit(1);
  }
  // named after any fallback above, so the line says what this server serves
  if (!profile) console.log(`Runtime: ${choice.runtime} (${choice.reason})`);
  const updates = connectUpdater(LAUNCHED_BY_RUST ? launcherUpdates() : undefined);
  const telemetry = new Telemetry({ stateDir, version: appBuild.version(), env: process.env, fetch, previousVersion: () => updates.installed().previous_version, runtime: herdrCore === null ? "herdr" : "herdr-core" });
  const portal = profile ? undefined : new PortalService({ stateDir });
  // the direct carrier on this PC's private and Tailscale addresses, which the phone apps' OvisDirect plugin opens (docs/relay.md)
  const tailnet = new TailnetIdentitySource();
  let relay: RelayService | undefined;
  const createRelay = () => relay = new RelayService({ stateDir, ...(profile && !MACHINE_DIRECT_CARRIER_ENABLED ? {} : { direct: { tailnetIp: () => tailnet.identity().tailnetIp } }), accountService: passAccountService() });
  const lanConfig = profile ? null : lanHttpsConfig(process.env);
  if (lanConfig !== null && "error" in lanConfig) console.error(`LAN HTTPS is off: ${lanConfig.error}.`);
  let instance: ReturnType<typeof createServer>;
  try {
    instance = createServer({ updates, ...(profile ? { profile: "machine", machineRefusal, port: Number(startEnv["PORT"] ?? 0) } : { herdrUpdate: new HerdrUpdater(), herdrCoreFacts, herdrCoreInstaller: herdrCoreInstaller(),
      launchAccepted: () => launchAccepted,
      runtimeService: runtimeService({ stateDir, port: Number(startEnv["PORT"] || DEFAULT_PORT), serving: choice.runtime, source: choice.source, ...(fallback ? { fallback } : {}), env: startEnv, core: herdrCoreFacts, accepted: () => launchAccepted, restart: (id) => process.send?.({ type: "runtime-restart", id }) }) }),
      portal, relay: createRelay, tailnet, telemetry, registerBridge: true, herdrProfiles: readHerdrProfiles, shellAgents: new ShellAgentLocator(), agentDetector: new AgentDetector({ locate: catalogLocator({ probe: defaultLoginProbe() }) }), stateDir, siblingStateDir: siblingStateDir(stateDir),
      desktopActivity: process.env["OVIS_DESKTOP_APP"] === "1",
      ...(desktopOwnerFd !== null ? { desktopOwner: desktopOwnerFdChannel(desktopOwnerFd) } : {}),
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
      console.error(err.message);
      herdrCore?.stop();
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
    console.error(`Ovis cannot listen on ${host}:${port}: ${reason}.`);
    herdrCore?.stop();
    process.exit(1);
  }
  let clearDesktopListener: (() => void) | undefined;
  const desktopRecord = process.env["OVIS_DESKTOP_APP"] === "1" ? process.env["OVIS_DESKTOP_COMMAND_RECORD"] : undefined;
  if (desktopRecord !== undefined) {
    try { clearDesktopListener = recordDesktopListener(desktopRecord, process.pid); }
    catch (error) { console.error("Cannot record the desktop listener:", error); }
  }
  telemetry.start();
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    try { clearDesktopListener?.(); }
    catch (error) { console.error("Cannot clear the desktop listener record:", error); }
    telemetry.stop();
    // the supervisor kills a server 6 s after SIGTERM (server/supervisor.ts): what the drain has not saved by
    // SHUTDOWN_DRAIN_MS the browser sends again, as its request then fails
    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    const seenDrained = Promise.race([instance.stop(), new Promise<void>((resolve) => { drainTimer = setTimeout(() => {
      console.warn(`Read receipts and machine bridges did not finish saving within ${SHUTDOWN_DRAIN_MS / 1000} s; stopping anyway`);
      resolve();
    }, SHUTDOWN_DRAIN_MS); })]).finally(() => clearTimeout(drainTimer));
    // Attach sidecars need ~1.2s to release herdr's exclusive client slot; Portal unregisters from
    // its relay, and the pipes it logs to must outlive it
    // herdr-core's adapter answers what the stopping server still asks meanwhile
    void Promise.all([seenDrained, Bun.sleep(2000), portal?.shutdown(), relay?.shutdown()]).then(async () => {
      await herdrCore?.stop({ drain: true });
      process.exit(0);
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  if (process.env["OVIS_MANAGED"] === "1") process.on("disconnect", shutdown);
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
