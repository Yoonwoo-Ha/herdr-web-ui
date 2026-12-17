import type { TailnetPcsOptions } from "../services/machines/tailnet-pcs.ts";
import type { SshCandidatesOptions } from "../services/machines/ssh-candidates.ts";
import type { RelaySocket } from "../../../packages/mux/relay-channel.ts";
import type { HerdrMachineProfile } from "../services/machines/herdr-profiles.ts";
import type { LanHttpsConfig } from "../services/access/lan-https.ts";
import type { TailnetIdentitySource } from "../services/access/tailscale.ts";
import type { UpdateService } from "../services/updates/update-api.ts";
import type { HerdrUpdater } from "../services/updates/herdr-update.ts";
import type { HerdrCoreFacts } from "../../../packages/protocol/machines.ts";
import type { RuntimeService } from "../herdr-core/runtime-choice.ts";
import type { HcInstaller, ImportFrom } from "../services/machines/runtime-move-service.ts";
import type { PortalService } from "../services/access/portal.ts";
import type { RelayService } from "../relay/service.ts";
import type { Telemetry } from "../services/telemetry.ts";
import type { UsageService } from "../services/usage/usage.ts";
import type { PeerUsageSync } from "../services/usage/usage-peer.ts";
import type { SystemSampler } from "../services/system-stats.ts";
import type { CLIProxyService } from "../services/usage/cliproxy.ts";
import type { UsageLoginService } from "../services/usage/usage-login.ts";
import type { VoiceService } from "../services/voice.ts";
import type { MachineHc } from "../services/files/machine-files.ts";
import type { AlertTiming } from "../services/notify/push-payload.ts";
import type { BackgroundAgentDeps } from "../panes/background-agent.ts";
import type { ShellAgentLocator } from "../agents/shell-agents.ts";
import type { AgentDetector } from "../panes/agent-catalog-detect.ts";
import type { KeyPair } from "../../../packages/crypto/vendor/paseo-e2ee/e2ee.ts";
import type { StateFolderHold } from "../platform/state-folder.ts";

export type ServerOptions = {
  profile?: "machine";
  machineEngine?: string;
  machineRefusal?: () => string | null | Promise<string | null>;
  port?: number | undefined;
  hostname?: string;
  ipv6Loopback?: boolean;
  lanHttps?: LanHttpsConfig | undefined;
  token?: string;
  /** where VAPID keys and push subscriptions persist; tests pass a temp dir */
  stateDir?: string | undefined;
  /**
   * serve() claimed `stateDir`. Where it passes the hold, createServer checks the folder against it again.
   * Unset (a bridge, a test), createServer checks the folder itself before it writes there.
   */
  stateFolderClaimed?: boolean | undefined;
  /** the lease serve() holds on `stateDir` for this server's life (its own, or herdr-core's hold); none from a check let go of */
  stateFolderHold?: StateFolderHold | undefined;
  siblingStateDir?: string | null;
  /** the built web client this server serves; unset, dist/ under OVIS_ASSETS or the checkout (static.ts). Tests pass a synthetic build. */
  distDir?: string;
  /** the PC's own Tailscale login, for the identity check; tests set it, otherwise `tailscale status` says */
  tailscaleOwner?: string | null;
  /** the operator declares `tailscale serve` as this install's only ingress; OVIS_TAILSCALE_SERVE_ONLY=1 says the same */
  tailscaleServeOnly?: boolean;
  /** the tailnet identity behind the access check; unset, the tailscale CLI says. Tests pass one with their own status reader. */
  tailnet?: TailnetIdentitySource;
  /** the tailscale CLI the own window's Tailscale controls run; unset, the one this PC has (tailscaleBinary). Tests pass a fake. */
  tailscaleBinary?: string | null;
  codexHome?: string;
  /** Only the local host opts into editing this home. A transcript store alone is read-only. */
  codexStatuslineHome?: () => string;
  grokHome?: string;
  /** Muse Code's data directory; defaults to XDG_DATA_HOME/muse or ~/.local/share/muse. Tests use an isolated store. */
  museData?: string;
  /** OpenCode's database; defaults to where OpenCode finds it (OPENCODE_DB, XDG_DATA_HOME). Tests use an isolated store. */
  opencodeDb?: string;
  openCodeStateDir?: string;
  devinDbPath?: string;
  hermesHome?: string;
  /** whose agent skill folders Settings → Agents shows and changes (agent-skills.ts); unset, this account's home and environment. Tests pass a throwaway one. */
  agentSkillsUser?: { home: string; env: Readonly<Record<string, string | undefined>> };
  updates?: UpdateService | undefined;
  herdrUpdate?: HerdrUpdater | undefined;
  herdrCoreFacts?: (() => HerdrCoreFacts | undefined) | undefined;
  runtimeService?: RuntimeService | undefined;
  herdrCoreInstaller?: HcInstaller | undefined;
  /** the desktop app's server: herdr's own socket on this PC and the core this server holds, for the import (runtime-move-service.ts ImportFrom) */
  herdrImport?: ImportFrom | undefined;
  launchAccepted?: () => boolean;
  portal?: PortalService | undefined;
  relay?: RelayService | (() => RelayService);
  accountService?: { url: string; fetch?: (request: Request) => Promise<Response> };
  /** the desktop app's per-launch secret for its own window; unset, OVIS_WINDOW_SECRET (packages/protocol/machines.ts) */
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
  /** a bridge this app starts on a PC (apps/host/remote-entry.ts): its token is the credential its connection server holds, and no browser reaches it, so its snapshots go whole (#2160) */
  bridgeOnly?: boolean;
  /** false: the panes' files are on another machine (apps/host/machine-entry.ts), so no route reads or makes files on this disk for them */
  localFiles?: boolean;
  /** true: this server is an hc-only machine proxy (apps/host/machine-entry.ts) and does not expose `/ws/fap` */
  fapDisabled?: boolean;
  /** with `localFiles: false`, the core that reads that machine's files there (herdr-core/machine-files.ts); without it they are all refused */
  machineFiles?: () => MachineHc;
  herdrProfiles?: () => Promise<HerdrMachineProfile[]>;
  herdrConfigPath?: string;
  registerBridge?: boolean;
  /**
   * The key of the protected channel a bridge this app starts answers on (apps/host/remote-entry.ts, bridge-channel.ts);
   * with `registerBridge` the channel uses this PC's relay identity instead
   */
  bridgeChannel?: KeyPair;
  /** the token a connection server presents as this PC's bridge; random unless a test names it */
  bridgeToken?: string;
  pluginActionWaitMs?: number;
  submitDeadlineMs?: number;
  submitDelayMs?: number;
  /** how a chat send waits out `submitDelayMs` between its paste and its own Enter (core/composer.ts); Bun.sleep unless a test holds it */
  submitWait?: (ms: number) => Promise<void>;
  pendingStartTimeoutMs?: number;
  piReceiptLimit?: number;
  alertTiming?: Partial<AlertTiming>;
  /** accept plain-http loopback push endpoints (apps/host/services/notify/push-payload.ts); only tests delivering to push.fake.ts set it */
  pushLoopbackHttp?: boolean;
  desktopActivity?: boolean;
  /** Step 2 defaults to on unless OVIS_ACCOUNT_OPENS_ALL=0; screen proof (apps/host/account/local-confirm.ts) exists only with it. */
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
  attachHoldMs?: number | undefined;
  piSessionDeadlineMs?: number | undefined;
  terminalAttach?: boolean | (() => Promise<boolean>);
  backgroundAgentRead?: BackgroundAgentDeps["read"];
  sidecar?: boolean | (() => boolean);
  shellAgents?: ShellAgentLocator;
  agentDetector?: AgentDetector;
};
