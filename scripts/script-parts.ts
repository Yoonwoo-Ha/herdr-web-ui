/**
 * A browser script too long for one entry of the lane runs as parts. Each part is an entry file of its own in
 * scripts/ci-browser.sh that names its number and imports the script, so the lane runs the parts side by side and no
 * entry outlasts the rest. The script asks which of its independent units a run takes: `own` for a list of them, `next`
 * before each when they are written one after another. A part takes every nth unit from its own first, so the parts
 * together run each unit once. Whatever the script does outside its units (its fixture, its teardown) runs in every
 * part. Run itself, the script is whole.
 */
const VARIABLE = "OVIS_SCRIPT_PART";

export interface ScriptPart { readonly index: number; readonly total: number }

/** The part an entry file named, from 0; null for a script run whole. Throws on anything but "k/n" with 1 <= k <= n. */
export function scriptPart(env: Record<string, string | undefined> = process.env): ScriptPart | null {
  const value = env[VARIABLE];
  if (value === undefined || value === "") return null;
  const match = /^(\d+)\/(\d+)$/.exec(value);
  const index = Number(match?.[1]) - 1;
  const total = Number(match?.[2]);
  if (!match || !(total >= 2 && index >= 0 && index < total)) throw new Error(`${VARIABLE} must be "k/n" with 1 <= k <= n and n >= 2, not "${value}"`);
  return { index, total };
}

export interface PartUnits {
  /** This run's share of `units`: all of them for a whole script. */
  own<T>(units: readonly T[]): T[];
  /** Whether the unit that follows is this run's; asked once before each unit, in the order they are written. */
  next(): boolean;
}

/** What one run asked and took: how many places asked for units, and how many units were this run's. */
export interface PartRun { asked: number; taken: number }
const thisRun: PartRun = { asked: 0, taken: 0 };

/**
 * Where a script splits, once per run: a second place would give each part the nth units of both, and what a part runs
 * would then depend on how many units the first place has.
 */
export function partUnits(env: Record<string, string | undefined> = process.env, run: PartRun = thisRun): PartUnits {
  const part = scriptPart(env);
  if (part !== null && ++run.asked > 1) throw new Error(`a script splits into parts in one place: ${VARIABLE} was asked for a second`);
  let unit = 0;
  const mine = (): boolean => {
    const own = part === null || unit % part.total === part.index;
    unit++;
    if (own) run.taken++;
    return own;
  };
  return { own: (units) => units.filter(() => mine()), next: mine };
}

/**
 * Runs part `part` of `total` of the script `load` imports. Throws when the script never asked for its units (every
 * part would then run all of it) or when the part got none (the script has fewer units than parts).
 */
export async function runScriptPart(part: number, total: number, load: () => Promise<unknown>): Promise<void> {
  process.env[VARIABLE] = `${part}/${total}`;
  scriptPart();
  thisRun.asked = 0;
  thisRun.taken = 0;
  // a script that ends itself (process.exit) skips what follows the import: its exit still fails
  const unasked = (): void => {
    if (thisRun.asked > 0 || process.exitCode) return;
    console.error(`part ${part}/${total}: the script never asked which units are this part's (scripts/script-parts.ts)`);
    process.exitCode = 1;
  };
  process.on("exit", unasked);
  await load();
  process.off("exit", unasked);
  if (thisRun.asked === 0) throw new Error(`part ${part}/${total}: the script never asked which units are this part's (scripts/script-parts.ts)`);
  if (thisRun.taken === 0) throw new Error(`part ${part}/${total}: the script has no unit for this part`);
}
