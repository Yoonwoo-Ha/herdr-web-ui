import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { userMessageImages } from "./chatImages.ts";
import { setPasteFolder } from "./pasteFolders.ts";

const machine = "property-test-image-paths";
const word = fc.string({ unit: fc.constantFrom("a", "n", "Z", "é", "한", "1"), minLength: 1, maxLength: 10 });
const stamp = "20261104-101500-0a1b2c3d";
const extension = fc.constantFrom("png", "webp", "gif");
const t = (text: string) => text;

function paths(text: string): readonly string[] {
  return userMessageImages(machine, "w1:p1", [], text, t).images.map((image) => image.name);
}

test("spaced upload paths remain complete and separate in gallery order (#2640)", () => {
  fc.assert(fc.property(word, word, extension, (folder, stem, ext) => {
    const first = `/docs/${folder} images/.ovis/${stem}-${stamp}.${ext}`;
    const second = `D:\\${folder} images\\.ovis\\other-${stamp}.${ext}`;
    expect(paths(`See @${first} and @${second} please`)).toEqual([first, second]);
  }));
});

test("an image-shaped component of the configured upload folder does not end the mention (#3134)", () => {
  fc.assert(fc.property(word, word, extension, (folder, stem, ext) => {
    const location = `/docs/${folder}.${ext} backup`;
    const path = `${location}/${stem}-${stamp}.${ext}`;
    setPasteFolder(machine, location);
    try {
      expect(paths(`@preview.gif @${path} @after.png`)).toEqual(["preview.gif", path, "after.png"]);
    } finally {
      setPasteFolder(machine, undefined);
    }
  }));
});
