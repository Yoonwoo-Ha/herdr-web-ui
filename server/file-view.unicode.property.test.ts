import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { pathsByName } from "./file-view.ts";

const name = fc.string({ unit: fc.constantFrom("é", "Å", "ñ", "ö", "한"), minLength: 1, maxLength: 8 });

test("an absolute file lookup matches a canonically equivalent spelling in every component (#1219)", async () => {
  const tmp = process.env["TMPDIR"] || tmpdir();
  const root = mkdtempSync(join(tmp, "ovis-normalized-name-"));
  try {
    await fc.assert(fc.asyncProperty(name, name, fc.boolean(), async (folder, stem, composed) => {
      // Use an initial accented letter so every sample exercises two different spellings.
      const stored = composed ? "NFC" : "NFD";
      const searched = composed ? "NFD" : "NFC";
      const directory = join(root, `é${folder}`.normalize(stored));
      const path = join(directory, `ö${stem}.md`.normalize(stored));
      mkdirSync(directory, { recursive: true });
      writeFileSync(path, "fixture");
      try {
        expect((pathsByName(path.normalize(searched))).map((match) => match.normalize("NFC"))).toEqual([path.normalize("NFC")]);
      } finally {
        rmSync(directory, { recursive: true });
      }
    }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
