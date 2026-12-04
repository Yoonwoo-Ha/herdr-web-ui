import { expect, spyOn, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { uploadPaneImage } from "./api.ts";

test("the upload encodes still HEIF as JPEG regardless of brand order, leaving sequences untouched (#4611)", async () => {
  const encoder = new TextEncoder();
  const ftyp = (brands: readonly string[]): Uint8Array<ArrayBuffer> => {
    const bytes = new Uint8Array(16 + 4 * brands.length);
    new DataView(bytes.buffer).setUint32(0, bytes.length);
    bytes.set(encoder.encode("ftypisom"), 4);
    brands.forEach((brand, i) => bytes.set(encoder.encode(brand), 16 + 4 * i));
    return bytes;
  };

  const saved = { Image: globalThis.Image, document: globalThis.document };
  Object.assign(globalThis, {
    Image: class { naturalWidth = 16; naturalHeight = 16; async decode() {} },
    document: { createElement: () => ({
      getContext: () => ({ drawImage() {} }),
      toBlob: (done: (encoded: Blob) => void) => done(new Blob(["encoded image"], { type: "image/jpeg" })),
    }) },
  });
  const bodies: unknown[] = [];
  const receive = async (_url: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, path: "/work/upload" });
  };
  const transport = spyOn(globalThis, "fetch").mockImplementation(Object.assign(receive, {
    preconnect: () => { throw new Error("unexpected network preconnect"); },
  }));
  try {
    await fc.assert(fc.asyncProperty(
      fc.constantFrom("heic", "heix", "mif1", "heif"), fc.array(fc.constantFrom("miaf", "iso8", "isom")), fc.constantFrom("msf1", "avis", "hevc", "hevx"),
      async (still, neutral, sequence) => {
        const compatible = [...neutral, still];
        const heicType = "image/heic";
        bodies.length = 0;
        for (const brands of [compatible, [...compatible].reverse(), [sequence, ...compatible]]) {
          await uploadPaneImage("p1", new File([ftyp(brands)], "camera.heic", { type: heicType, lastModified: 0 }));
        }
        expect(bodies).toMatchObject([
          { name: "camera.jpg", content_type: "image/jpeg" },
          { name: "camera.jpg", content_type: "image/jpeg" },
          { name: "camera.heic", content_type: heicType },
        ]);
      },
    ));
  } finally {
    transport.mockRestore();
    Object.assign(globalThis, saved);
  }
});
