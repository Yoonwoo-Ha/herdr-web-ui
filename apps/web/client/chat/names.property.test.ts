import { expect, it } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { isFound, Names } from "./names.ts";

const name = fc.constantFrom("utils.py", "docs.rs", "README.md", "bun.sh", "a.ts", "b.ts", "c.ts");
/** What goes on in a chat: a name comes into sight, its agent writes a file, a turn ends, a chat of its helper opens beside it, the PC answers one of those that ask, or it cannot tell. */
const step = fc.oneof(fc.record({ sees: name }), fc.record({ writes: name }), fc.constant({ ends: true }), fc.constant({ opens: true }), fc.record({ answers: fc.nat(), lost: fc.boolean() }));
const settled = async (): Promise<void> => { for (let i = 0; i < 4; i++) await Promise.resolve(); };

it("takes a name in a chat for no file only once its PC has said so, and for one again when its agent has written it, whenever the answers come (#2873)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(step, { maxLength: 40 }), async (steps) => {
    const there = new Set<string>(), inSight = new Set<string>(), denied = new Set<string>(), untold = new Set<string>(), open: { name: string; found: boolean; tell: (found: boolean | undefined) => void }[] = [];
    // the PC looks as it is asked, and may answer much later
    const names = new Names((name) => new Promise((tell) => { open.push({ name, found: there.has(name), tell }); }));
    let turn = 1;
    const answer = async (at: number, lost: boolean): Promise<void> => { const [one] = open.splice(at % open.length, 1); if (!one) return; if (lost) untold.add(one.name); else { untold.delete(one.name); if (!one.found) denied.add(one.name); } one.tell(lost ? undefined : one.found); await settled(); };
    const ends = (): void => { turn += 1; for (const one of inSight) names.look(one, turn); };
    for (const one of steps) {
      if ("sees" in one) { inSight.add(one.sees); names.look(one.sees, turn); } else if ("writes" in one) there.add(one.writes); else if ("ends" in one) ends(); else if ("opens" in one) turn += 1; else await answer(one.answers, one.lost);
      expect(open.length).toBeLessThanOrEqual(4);
      for (const name of inSight) if (names.isNone(name)) expect(denied).toContain(name);
    }
    // what is not there is known by itself, but for what the PC could not tell
    while (open.length > 0) await answer(0, false);
    expect([...inSight].filter((name) => !there.has(name) && !untold.has(name) && !names.isNone(name))).toEqual([]);
    ends();
    while (open.length > 0) await answer(0, false);
    expect([...inSight].filter((name) => names.isNone(name))).toEqual([...inSight].filter((name) => !there.has(name)));
  }), { examples: [[[{ sees: "utils.py" }, { answers: 0, lost: false }]], [[{ sees: "a.ts" }, { writes: "a.ts" }, { ends: true }, { answers: 1, lost: false }, { answers: 0, lost: false }]], [[...(["utils.py", "docs.rs", "bun.sh", "a.ts", "b.ts", "c.ts"] as const).map((sees) => ({ sees })), { opens: true }, { sees: "README.md" }]]] });
});

it("reads out of what a PC answers that a name is the name of no file only where it says that it has none (#2873)", () => {
  const error = fc.record({ code: fc.constantFrom("not_found", "secret", "not_allowed", "elsewhere", "machine_unavailable", "failed"), files: fc.array(name, { maxLength: 3 }), more: fc.boolean() }, { requiredKeys: [] });
  fc.assert(fc.property(fc.constantFrom(200, 206, 304, 400, 401, 403, 404, 409, 416, 424, 500, 502, 503, 504), error, (status, said) => {
    const isNone = status === 404 && said.code === "not_found" && !said.files?.length;
    expect(isFound(status, said) === false).toBe(isNone);
    if (status < 300) expect(isFound(status, said)).toBe(true);
  }), { examples: [[404, { code: "not_found", files: [] }], [404, { code: "not_found" }], [404, {}], [404, { code: "not_found", files: ["a.ts"] }]] });
});
