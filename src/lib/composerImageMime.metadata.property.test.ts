import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { uploadableImage } from "./composerImageMime.ts";

const start = [0xff, 0xd8] as const;
const frame = [0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0] as const;
const scan = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x11, 0xff, 0xd9] as const;

test("JPEG upload strips variable camera metadata without altering the encoded image when redraw is unavailable (#4738)", async () => {
  const segment = fc.tuple(fc.constantFrom(0xe1, 0xec, 0xed, 0xfe), fc.uint8Array({ minLength: 1, maxLength: 60 }));
  await fc.assert(fc.asyncProperty(fc.array(segment, { minLength: 1, maxLength: 6 }), async (segments) => {
    const metadata = segments.flatMap(([marker, data]) => [0xff, marker, 0, data.length + 2, ...data]);
    const photo = new File([new Uint8Array([...start, ...metadata, ...frame, ...scan])], "camera.jpg", { type: "image/jpeg", lastModified: 0 });
    const uploaded = await uploadableImage(photo, async () => null);
    expect(new Uint8Array(await uploaded.arrayBuffer())).toEqual(new Uint8Array([...start, ...frame, ...scan]));
  }));
});
