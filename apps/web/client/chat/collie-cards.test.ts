import { expect, it } from "bun:test";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { notedBy } = await import("./collie-cards.tsx");

it("says of its memory what a call did to it, and never that something was kept which was not", () => {
  const by = (given: object, answer: string | null = null) => notedBy({ given: { ...given }, answer });
  expect(by({ file_path: "MEMORY.md", old_string: "# Home\n- Bori", new_string: "# Home\n- Bori\n- Vet on Thursday" })).toEqual({ is: "noted", lines: ["Vet on Thursday"] });
  expect(by({ file_path: "MEMORY.md", old_string: "- Bori\n- Vet", new_string: "- Bori" })).toEqual({ is: "taken", lines: ["Vet"] });
  expect(by({ file_path: "MEMORY.md", content: "- Bori\n" })).toEqual({ is: "anew", lines: ["Bori"] });
  // the same words everywhere are no lines that came or went
  expect([by({ file_path: "MEMORY.md", old_string: "Bori", new_string: "Bory", replace_all: true }), by({ path: "/c/MEMORY.md", old: "Bori", new: "Bory", all: true }, "Changed 3 times: /c/MEMORY.md")]).toEqual([{ is: "changed", lines: [] }, { is: "changed", lines: [] }]);
  // what Ovis did for an agent, by its own word alone
  const edit = { path: "/c/MEMORY.md", old: "- Bori", new: "- Bori\n- Vet" };
  expect([by(edit, "Changed once: /c/MEMORY.md"), by({ path: edit.path, content: "- Bori" }, "Written: /c/MEMORY.md")]).toEqual([{ is: "noted", lines: ["Vet"] }, { is: "anew", lines: ["Bori"] }]);
  for (const answer of ["The person said no to this.", "The old words are more than once in this file.", null]) expect(by(edit, answer)).toEqual({ is: "not", lines: [] });
});
