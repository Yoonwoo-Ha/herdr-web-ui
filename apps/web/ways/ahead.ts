/**
 * What of the built client is not on a device whose PC is away, though somebody there may need it. The worker (apps/web/client/sw.js)
 * keeps the page's own files, and ahead of time each later part that their code names, but for the large ones, which it knows by
 * how their names begin. So a part may be missing by its name alone: `picture-name.ts` was taken for the pictures, and a chat
 * that was opened without its PC did not come.
 */
export interface Built { /** The page. */ html: string; /** Its worker, as it is written. */ worker: string; /** Of each file in assets/, by its name, the text; only of code. */ files: ReadonlyMap<string, string> }

/** The parts that are large, by all that stands before the mark of their content. Those of the diagrams have one of their maker's behind it. */
const LARGE_ONES = /^(?:maths|katex|picture|far|transport|diagram(?:-[A-Z0-9]{8})?)$/;
/** A picture that is shown large, and the way to a PC through the relay, are asked for once somebody has the PC. */
const KNOWN: ReadonlySet<string> = new Set(["shots needs picture", "alerts needs transport", "app needs transport"]);

const nameOf = (file: string): string => file.replace(/-[\w-]{8}\.\w+$/, "");
function written(worker: string, what: RegExp): RegExp {
  const [, source, flags] = what.exec(worker) ?? [];
  if (source === undefined) throw new Error(`The worker does not say any more what it keeps ahead: ${what.source}`);
  return new RegExp(source, flags);
}

/** Each fault in words; none where all is there. */
export function lacksAway({ html, worker, files }: Built): string[] {
  const large = written(worker, /^const LARGE = \/(.+)\/(\w*);$/m), names = written(worker, /code\.join\(\)\.matchAll\(\/(.+)\/(g)\)\]\.map/);
  const own = [...html.matchAll(/"\/next\/assets\/([^"]+)"/g)].map(([, name]) => name!), code = own.map((name) => files.get(name) ?? "").join();
  if (own.length === 0) throw new Error("The page names no file of its own");
  const isLarge = (name: string): boolean => large.test(`/next/assets/${name}`);
  const kept = new Set([...own, ...[...code.matchAll(names)].map(([, name]) => name!).filter((name) => !isLarge(name))]);
  const faults = [...files.keys()].filter((name) => !kept.has(name) && isLarge(name) && !LARGE_ONES.test(nameOf(name)))
    .map((name) => `${name} is taken for a large part by its name, and not kept: call its file something else`);
  const needs = (name: string, all = new Set<string>()): Set<string> => {
    for (const [, next] of files.get(name)?.matchAll(/(?:from|import)\s*["'`]\.\/([\w.-]+\.js)["'`]/g) ?? []) if (!all.has(next!)) { all.add(next!); needs(next!, all); }
    return all;
  };
  for (const name of kept) for (const next of needs(name)) if (!kept.has(next) && !KNOWN.has(`${nameOf(name)} needs ${nameOf(next)}`)) faults.push(`${name} is kept, and needs ${next}, which is not`);
  return faults.sort();
}
