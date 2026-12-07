import type { MyPc } from "../account/myPcs.ts";
import { pcOpenability, type PcOpenability, type PcOpenHere } from "./pcOpenability.ts";
import { pcReachability, type PcReachability } from "./pcReachability.ts";
import type { PcFinding, PcStatus } from "./pcStatus.ts";

type AccountFacts = Partial<Pick<MyPc, "paired" | "offline" | "outdated" | "listed" | "last_seen_at">>;

interface DisplayFacts {
  readonly pc?: AccountFacts | undefined;
  readonly probe?: PcStatus | undefined;
  /** A pairing's current version observation. A definitive check also outranks an older directory read of that pairing. */
  readonly savedOutdated?: boolean;
  readonly removed?: boolean;
  /** A failed directory read keeps the names, not the directory's word about presence. */
  readonly unread?: boolean;
}

type GateFacts = DisplayFacts & { readonly pc: MyPc; readonly here: PcOpenHere };
type DisplayOnly = DisplayFacts & { readonly here?: never };
export type PcRowWord = "on" | "off" | "seen" | "checking" | "unknown" | "update" | "removed";

export interface PcRow extends PcReachability {
  readonly word: PcRowWord;
  /** For the offline fold and candidate list: an update or removal label never changes the reach finding. */
  readonly off: boolean;
  readonly dot: "ready" | "offline" | "checking" | "needs-you" | undefined;
  /** Evidence forwarded to a candidate: retain the last finding while rechecking, or the first pending check. */
  readonly check: PcStatus | undefined;
  readonly answer: Extract<PcFinding, { kind: "answered" }> | undefined;
  readonly checkedAt: number | undefined;
  readonly firstCheck: boolean;
}

const DOT: Readonly<Record<PcRowWord, PcRow["dot"]>> = {
  on: "ready", off: "offline", checking: "checking", update: "needs-you", seen: undefined, unknown: undefined, removed: undefined,
};

/** The directory sort, independent of a check changing while someone is reading the list. */
export function pcRowRank(pc: AccountFacts): number {
  return pc.outdated ? 1 : pc.offline ? 3 : pc.paired ? 0 : 2;
}

function rowWord(facts: DisplayFacts, reach: PcReachability["reach"], firstCheck: boolean): PcRowWord {
  if (facts.removed) return "removed";
  if (facts.savedOutdated) return "update";
  // `pc.outdated` is this device's own record of a version it saw too old (shell.tsx), not the directory's word: it
  // gives way only to a newer observation on the pairing itself (`savedOutdated` false) that the check confirms
  if (facts.pc?.outdated && (facts.savedOutdated === undefined || reach.kind === "unknown" || (reach.kind === "off" && reach.reason === "account"))) return "update";
  switch (reach.kind) {
    case "on": return "on";
    case "off": return "off";
    case "unknown":
      if (!facts.unread && facts.pc?.listed && facts.pc.last_seen_at != null) return "seen";
      return firstCheck ? "checking" : "unknown";
    default: return reach satisfies never;
  }
}

/** A row's presence comes only from pcReachability. Asking for admission requires a complete MyPc and local key facts. */
export function pcRow(facts: GateFacts): PcRow & { readonly open: PcOpenability };
export function pcRow(facts: DisplayOnly): PcRow;
export function pcRow(facts: GateFacts | DisplayOnly): PcRow | (PcRow & { readonly open: PcOpenability }) {
  const status = pcReachability({ probe: facts.probe, accountOff: !facts.unread && facts.pc?.offline === true });
  const found = facts.probe?.kind === "checking" ? facts.probe.previous : facts.probe;
  const firstCheck = status.checking && status.reach.kind === "unknown" && status.reach.reason === "unchecked";
  const word = rowWord(facts, status.reach, firstCheck);
  const row: PcRow = {
    ...status, off: status.reach.kind === "off", firstCheck, word, dot: DOT[word], check: found ?? facts.probe,
    answer: found?.kind === "answered" ? found : undefined,
    checkedAt: found?.kind === "offline" ? found.at : undefined,
  };
  return facts.here === undefined ? row : { ...row, open: pcOpenability(facts.pc, facts.here) };
}
