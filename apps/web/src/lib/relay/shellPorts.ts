import type { Root } from "react-dom/client";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import type { TelemetryOpenWay } from "../../../../../packages/protocol/telemetry.ts";
import type { createAccountController, PairingConsent } from "./accountController.ts";
import type { nativeDirectSocket, nativeDirectTailnet } from "../../../../../next/bridge/lib/relay/directSocket.ts";
import type { RelayDevice, SavedDevice, ShellDeviceStore } from "../../../../../next/bridge/lib/relay/device.ts";
import type { createPcSweep } from "./pcSweepOpen.ts";
import type { PcFinding, ProbeTarget } from "../../../../../next/bridge/lib/relay/pcStatus.ts";
import type { AccountView, Attempt, RelayShellMount, RelayShellState, ShellEntry } from "../../../../../next/bridge/lib/relay/shellState.ts";
import type { openRelayTransport, RelayTransport } from "../../../../../next/bridge/lib/relay/transport.ts";
import type { createUpdateFlow } from "./updateFlow.ts";

export type LaunchTarget =
  | { readonly server_id: string; readonly target: SavedDevice; readonly source: "saved" }
  | { readonly server_id: string; readonly target: ProbeTarget; readonly source: "directory"; readonly owner: string; readonly openable?: true };

type Confirm = Extract<RelayShellState, { kind: "confirm" }>;

/**
 * What the parts cut out of mountRelayShell (shellFront.ts, shellFailure.ts, shellConnect.ts) read and write of the shell.
 * The shell owns every value here: a plain field is one of its constants, a getter reads one of its variables as it is
 * now, and a setter writes that variable, so each part sees and changes the one state the shell keeps.
 */
export interface ShellPorts {
  // the shell's constants
  readonly mount: RelayShellMount;
  readonly account: ReturnType<typeof createAccountController>;
  readonly decisions: NonNullable<RelayShellMount["accountStore"]>;
  readonly store: ShellDeviceStore;
  readonly sweep: ReturnType<typeof createPcSweep>;
  readonly label: string;
  /** this copy of the client's own version */
  readonly shellVersion: string;
  readonly open: typeof openRelayTransport;
  readonly countOpen: (way: TelemetryOpenWay) => void;
  readonly navigate: (path: string) => void;
  readonly replace: (path: string) => void;
  readonly directSocket: ReturnType<typeof nativeDirectSocket>;
  readonly directTailnet: ReturnType<typeof nativeDirectTailnet> | undefined;
  readonly lastRead: Promise<unknown>;
  readonly launchedHere: boolean;
  readonly enrolling: Set<RelayTransport>;
  readonly linking: Map<string, Promise<void>>;
  readonly markedPairings: Map<string, { older?: RelayDevice }>;
  readonly refusedLinks: Map<string, unknown>;
  readonly updates: ReturnType<typeof createUpdateFlow>;
  // the shell's functions
  readonly show: (screen: RelayShellState, attempt?: Attempt | null) => void;
  readonly frontUp: () => boolean;
  readonly launchStays: () => boolean;
  readonly keepSaved: () => void;
  /** the account as a page draws it, a read that did not answer in time said (shell.tsx) */
  readonly accountDrawn: () => AccountView | null;
  /** this PC's page with no way in left: the sign-in, or what the account lists */
  readonly noWayIn: () => void;
  /** an attempt begins (NetworkRetry) */
  readonly began: () => void;
  readonly accountProbeTargets: () => readonly ProbeTarget[];
  readonly registerPending: (serverId: string) => void;
  readonly codeLapsed: (offer: RelayOffer) => boolean;
  readonly askNewScan: (offer: RelayOffer) => void;
  readonly readAgain: (offer: RelayOffer, after: (now: Confirm) => void, asked?: Confirm) => void;
  readonly consentOf: (attempt: Attempt) => PairingConsent;
  readonly cancelAttempt: () => void;
  readonly waitForPcRead: (attempt: Attempt, key: NonNullable<Attempt["accountOpen"]>) => Promise<void>;
  // what one part answers for another, which the shell hands on
  readonly connect: (attempt: Attempt) => Promise<void>;
  readonly failed: (error: unknown, attempt: Attempt) => Promise<void>;
  readonly forgetRow: (attempt: Attempt) => Promise<boolean>;
  readonly endpointOf: (offer: RelayOffer) => string;
  readonly moveAway: (from: RelayTransport) => Promise<void>;
  // the shell's variables a part reads only
  readonly accountRead: boolean;
  readonly launchResumed: boolean;
  readonly launching: boolean;
  readonly signedInNow: boolean;
  readonly entries: number;
  /** whether the person went on (Cancel, a link) since the front page came up: it opens no PC by itself then */
  readonly frontMoved: boolean;
  readonly shown: RelayShellState | null;
  // the shell's variables a part writes
  /** the account did not answer the last wait for it: pages go on with what they have until a read lands */
  accountUnanswered: boolean;
  entry: ShellEntry;
  left: boolean;
  last: Attempt | null;
  app: Root | null;
  shell: Root | null;
  transport: RelayTransport | null;
  opening: AbortController | null;
  frontSteps: AbortController | null;
  holdTimer: ReturnType<typeof setTimeout> | undefined;
  ownOffline: { readonly id: string; readonly finding: PcFinding } | null;
  openedBy: TelemetryOpenWay | null;
  lastPc: string | null;
  launched: boolean;
  accountLaunch: boolean;
  accountTried: boolean;
  launchCard: RelayShellState | null;
  /** the PCs the launch asked, saved here or the account's: what `noneOnline` speaks of (saidOff) */
  launchAsked: readonly string[];
  noneOnline: boolean;
  waitingPc: boolean;
  waitingPcName: string | null;
  checked: boolean;
  awayCheckAt: number;
}
