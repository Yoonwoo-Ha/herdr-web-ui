import { afterEach, beforeEach, expect, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), localStorage: globalThis.localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} }, location: globalThis.location ?? new URL("http://localhost/"), innerWidth: 1280 });
const { later, partsNeed } = await import("./later.ts"), { bring } = await import("./bring.ts"), { document } = globalThis;
// a page whose style is whole
beforeEach(() => { Object.assign(globalThis, { document: { querySelector: () => null } }); });
afterEach(() => { partsNeed(async () => {}); Object.assign(globalThis, { document }); });

/** So many turns until it has come or failed to, and so often it fails first. */
const file = fc.record({ turns: fc.integer({ min: 0, max: 6 }), fails: fc.integer({ min: 0, max: 3 }) });
const comes = ({ turns, fails }: { turns: number; fails: number }, run: () => void): (() => Promise<void>) => {
  let tried = 0;
  return async () => {
    const isLost = (tried += 1) <= fails;
    for (let i = 0; i < turns; i += 1) await Promise.resolve();
    if (isLost) throw new Error("not here");
    run();
  };
};

test("a part is run once, and not before what every part needs is here, in whatever order they come and however often one did not, and that comes once for all (#8890)", async () => {
  await fc.assert(fc.asyncProperty(file, fc.array(file, { minLength: 1, maxLength: 5 }), async (need, parts) => {
    let came = 0;
    const ran: [part: number, isHere: boolean][] = [];
    partsNeed(comes(need, () => { came += 1; }));
    await Promise.all(parts.map(async (one, i) => {
      // as the build has an import (vite.config.ts)
      const load = comes(one, () => { ran.push([i, came > 0]); }), part = later(() => bring(load, []));
      for (let tries = 0; !await part.get().then(() => true, () => false); tries += 1) if (tries > 20) throw new Error(`Part ${i} never comes`);
    }));
    expect([came, ran.sort(([a], [b]) => a - b)]).toEqual([1, parts.map((_, i) => [i, true])]);
  }), { examples: [[{ turns: 6, fails: 0 }, [{ turns: 0, fails: 0 }]]] });
});
