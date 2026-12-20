/**
 * What the terminal mount's effect (useTerminalMount.ts) shares with the input and output parts it makes: the terminal and
 * its host, the PC's connection, the state more than one part reads or writes, and each part's functions the others call.
 * The effect owns the one object of this type; a part is made where its code stood in the effect, and reaches a part made
 * after it through the forwarders here, as the effect's own closures reached a function declared further down.
 */
import type { RefObject } from "react";
import type { HerdrSocket } from "./ws.ts";
import type { PaneWaitList } from "./paneWaitList.ts";
import type { MachineSession } from "./machineSession.ts";
import type { createSecretScreen, throttledReads } from "./secretScreen.ts";
import type { createTerminalFold } from "./terminalFold.ts";
import type { GhosttyFit, GhosttyTerminal } from "./ghostty/terminal.ts";
import type { createOutputRecovery } from "./terminalOutput.ts";
import type { TerminalMountDeps } from "./useTerminalMount.ts";

/** `automatic`: xterm made the input itself (a query's answer), nobody typed it */
/** `typedAt`: when it was captured (markTyped): what waited goes only over a link up since then (HerdrSocket.takesKey) */
/** `plain`: typed as plain keys when it was entered (no chord, paste, composition or reply): it may be drawn ahead of its echo */
export type Typed = { input: string; keys: string[] | null; chord: boolean; stop: boolean; secret: boolean; typedAt: number; arrowModeEpoch?: number | null; automatic?: boolean; plain?: true; codexNewlineFor?: string };

export interface Cell { row: number; col: number }

export interface Disposable { dispose(): void }

/** A two-finger pinch on the terminal, from its first spread to the size it reached */
export interface Pinch { first: number; second: number; startSize: number; startDistance: number; size: number; startCols: number; startRows: number }

/** The output a frame belongs to: the pane, the attach's generation and the readiness lifetime it was written in */
export interface OutputMode { pane: string; generation: number; lifetime: number }

export interface TerminalMount {
  readonly deps: TerminalMountDeps;
  readonly host: HTMLDivElement;
  readonly term: GhosttyTerminal;
  readonly fit: GhosttyFit;
  readonly fold: ReturnType<typeof createTerminalFold>;
  readonly session: MachineSession;
  readonly socket: HerdrSocket;
  readonly waitList: PaneWaitList<Typed>;
  readonly secretScreen: ReturnType<typeof createSecretScreen>;
  readonly promptReads: ReturnType<typeof throttledReads>;
  /** Where this terminal is (useTerminalMount): an explicit copy waiting for herdr's text is cancelled when it changes */
  readonly viewRef: RefObject<{ key: string; changes: number }>;
  /** set while text composed before input was ready is committed: it goes to the draft, not the pane */
  readonly holdPendingTextRef: RefObject<boolean>;
  readonly isMac: boolean;

  // the effect's state that more than one part reads or writes
  /** the view was moved by hand: it no longer follows the cursor until typing or a refit */
  panned: boolean;
  /** the soft keyboard holds the grid at its size: the fit it held back runs once the keyboard goes */
  keyboardHeld: boolean;
  heldForce: boolean;
  /** the pane herdr fits to this window's size on a Windows PC */
  nativeFitPane: string | null;
  /** what Copy or Ctrl+C copies of the selection: herdr's text once it is read, else the visible part */
  copiedText: string | null;
  selectionGeneration: number;
  disposed: boolean;
  outputGeneration: number;
  /** which output the frames belong to: a pane switch or reconnect starts new output */
  outputOwner: number;
  arrowModeEpoch: number;
  arrowModeWitness: number | null;
  touchWheelDispatching: boolean;
  readonly recovery: ReturnType<typeof createOutputRecovery>;
  deferredAttach: boolean;
  viewBuffer: string[] | null;
  viewBytes: number;
  viewDropped: boolean;
  inputWasReady: boolean;
  promptUnknownFor: string | null;
  lastActivity: number;
  idleTimer: number | null;
  idleReleased: boolean;
  drainingWaitList: boolean;
  unreadyRetainStretch: string | null;
  unreadWatched: { pane: string; owner: number; frames: number } | null;
  typedChord: string | null;
  composedChord: { letter: string; chord: string } | null;
  hangulUnderModifier: boolean;
  beganMark: number | null;
  pinch: Pinch | null;
  pinchWatchPending: boolean;
  /** typing drawn ahead of its echo (terminalInput/predict.ts): output frames received for the pane, keys the typing sent
   *  (any other input this page sent ends a line), and where no typing lease is granted the times another client sized it */
  outputFramesReceived: number;
  ownInputs: number;
  foreignGrids: number;

  // the effect's own functions
  readonly settingFontSize: () => number;
  readonly syncInputViewport: () => void;
  readonly keepsCoreGrid: () => boolean;
  readonly adopted: () => boolean;
  readonly interactiveAdopted: () => boolean;
  readonly mirrorOnly: (pane: string | null) => boolean | null;
  readonly scrollableMirror: () => boolean;
  readonly usesNativeScroll: () => boolean;
  readonly syncNativeScroll: () => void;
  readonly followCursor: () => void;
  readonly followTypedCursor: () => void;
  readonly keyboardHolds: (force: boolean) => boolean;
  readonly fitted: () => void;
  readonly syncHistory: () => boolean;
  readonly invalidateArrowModes: () => void;
  readonly failResume: () => void;
  readonly flushResume: () => void;
  readonly startResume: (pane: string, since?: number) => void;
  readonly adoptTypeAhead: (pane: string) => void;
  readonly noteActivity: () => void;
  readonly armIdle: (delay?: number) => void;
  readonly noteInputReady: () => void;
  // the mouse selection's (terminalMouseSelection.ts)
  readonly saidNow: () => readonly string[];
  readonly visibleSelection: () => string;
  readonly copySelection: () => void;
  readonly cellAt: (event: { clientX: number; clientY: number }) => { cell: Cell; edge: -1 | 0 | 1 };
  readonly cellHeight: () => number;
  // the output's (terminalOutput.ts)
  readonly cancelCopy: () => void;
  readonly reserveCopy: (pane: string) => void;
  readonly mayReserveCopy: () => boolean;
  readonly onOutputGrid: (kind: "resize" | "stamp", apply: () => void) => void;
  readonly writeOutput: (data: string | Uint8Array, replay?: boolean, done?: () => void, view?: boolean, acknowledge?: () => void, mode?: OutputMode) => void;
  readonly watchedPrompt: (pane: string | null) => boolean;
  readonly showSecret: (pane: string, prompt: string | null) => void;
  readonly retireOutput: () => void;
  // the typing's (terminalTyping.ts)
  readonly sendTyped: (current: string, typed: Typed) => boolean;
  readonly retainTyped: (current: string, typed: Typed, secretNow: boolean) => void;
  // the touch's (terminalTouchSelection.ts)
  readonly clearTouchHandles: () => void;
  // the presence's (terminalPresence.ts)
  readonly refit: () => void;
  readonly release: (idle?: boolean) => void;
  readonly idleCheck: () => void;
  readonly resume: () => void;
}
