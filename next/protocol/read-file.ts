/**
 * How the Ovis of a machine that herdr-core reaches is asked for a file: `ovis read-file <Asked as JSON>` is run there. It
 * asks the Ovis that runs there, which decides by its own rules, and prints a `Told` as one line of JSON, and then the bytes.
 */
export interface Asked {
  /** What stands behind `/v1/files?`. */
  query: string;
  /** Its `Range`, and as `If-None-Match` the tag of what is known already. */
  range?: string;
  known?: string;
  /** So many bytes of the answer are here already. */
  skip: number;
}

/** `off`: an Ovis is installed there, and none runs that is known to be this person's. `more`: the answer goes on behind these bytes. */
export type Told = { off: true } | { status: number; headers: Record<string, string>; more: boolean };

/** herdr-core carries 8 MB of what a program says: what stands before the bytes has room in the rest. */
export const MOST_AT_ONCE = 7_000_000;
