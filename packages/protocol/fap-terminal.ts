/** Resolve a FAP thread on its own host. A caller can never supply a pane or a terminal address. */
export const FAP_TERMINAL_PATH = "/api/fap/terminal";
export const FAP_WHOLE_THREAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The provider discriminator in a thread's optional terminal_ref, independent of the active Ovis runtime. */
export const HC_REFERENCE_PROVIDER = "herdr-core";

export interface FapTerminalQuery {
  readonly bootId: string;
  readonly hostId: string;
  readonly thread: string;
}

/** Navigation only. The reference carries no permission to attach, send or stop a process. */
export interface FapTerminalTarget {
  readonly paneId: string;
  readonly terminalId: string;
  readonly instanceId: string;
  readonly lifetime: string;
}

export interface FapTerminalResult {
  readonly terminal: FapTerminalTarget | null;
  /** A terminal turn can start before the runtime publishes its terminal. */
  readonly starting?: true;
}
