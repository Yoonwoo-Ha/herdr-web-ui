/**
 * Two PCs that go by one name (two cloud VMs both called "cursor") are told apart by a short tail of their relay ID,
 * drawn after the name: "cursor · 0105". Nothing is renamed or hidden. The tail is the ID's first four characters,
 * longer only where four do not tell two apart; a PC with no ID to show (an SSH PC whose Ovis never said one) has none.
 */

const SHORTEST = 4;
const LONGEST = 12;

export interface NamedPc {
  readonly key: string;
  readonly name: string;
  readonly serverId: string | null | undefined;
}

/** A PC's name with its tail as one line of text, for a confirm that names it: "cursor · 0105", or the name alone. */
export function tailedName(name: string, tail: string | undefined): string {
  return tail === undefined ? name : `${name} · ${tail}`;
}

/** Each row's tail by its key, for the rows whose name another row also has; none for the rest. */
export function nameTails(pcs: readonly NamedPc[]): ReadonlyMap<string, string> {
  const byName = new Map<string, NamedPc[]>();
  for (const pc of pcs) {
    const name = pc.name.trim().toLowerCase();
    byName.set(name, [...(byName.get(name) ?? []), pc]);
  }
  const tails = new Map<string, string>();
  for (const same of byName.values()) {
    const ids = same.filter((pc): pc is NamedPc & { readonly serverId: string } => typeof pc.serverId === "string" && pc.serverId !== "");
    // one PC drawn twice (a PC this PC watches, also this device's own row) is one PC, not two of one name
    const distinct = new Set(ids.map((pc) => pc.serverId)).size + same.filter((pc) => !pc.serverId).length;
    if (distinct < 2 || ids.length === 0) continue;
    let length = SHORTEST;
    while (length < LONGEST && new Set(ids.map((pc) => pc.serverId.slice(0, length))).size < new Set(ids.map((pc) => pc.serverId)).size) length += 1;
    for (const pc of ids) tails.set(pc.key, pc.serverId.slice(0, length));
  }
  return tails;
}

/**
 * The name a PC goes by. A PC this device holds a pairing for (`pairingName` given, null when the pairing has none) by
 * the name it was paired under, which the PC itself sent, never the account's label: the account's directory is not
 * trusted to rename a PC this device verified (myPcs.ts). Any other PC of the account by its label, which a name
 * another PC of the account has is never given at add (PcNameTaken). Then its own roster name, if known, then the id.
 */
export interface PcNameSources { readonly serverId: string; readonly pairingName?: string | null | undefined; readonly accountLabel?: string | null | undefined; readonly ownName?: string | undefined }
export function pcName(pc: PcNameSources): string {
  const name = pc.pairingName === undefined ? pc.accountLabel : pc.pairingName;
  return typeof name === "string" && name.trim() !== "" ? name : pc.ownName?.trim() ? pc.ownName : pc.serverId.slice(0, 8);
}
