import { describe, expect, it } from "bun:test";
import { relayResourcePath, relayResourceTarget } from "../../../../../packages/mux/relay-mux.ts";
import { host } from "../../../../../next/bridge/lib/host.ts";
import { toolGalleryImage, userMessageImages } from "../chatImages.ts";
import { readerHref } from "../fileReader.ts";

const id = "ab".repeat(16);
const scope = `/s/${id}/`;

describe("resource builders round trip through the per-PC scope", () => {
  for (const machine of ["local", "pc /한%?#"]) it(`preserves every builder's bytes for ${machine}`, () => {
    const t = (text: string) => text;
    const paths = [
      host.files.fileUrl("/a &+#/image.png", "p:1", machine),
      host.files.fileUrl("/a &+#/image.png", null, machine, true),
      host.files.projectFaviconUrl("/a &+#", machine),
      toolGalleryImage(machine, "p:1", { part: { kind: "tool", name: "Read", summary: "", input: "", output: "" },
        ref: "a:0&+#%", mediaType: "image/png", ordinal: 0 }, t).src,
      ...userMessageImages(machine, "p:1", [{ kind: "image", ref: "b:0&+#%", media_type: "image/png" }], "@/a/image.png", t).images.map((image) => image.src),
    ];
    expect(paths).toHaveLength(6);
    for (const path of paths) {
      const scoped = relayResourcePath(id, path);
      expect(scoped).toBe(`${scope}~${path}`);
      expect(relayResourceTarget(scope, scoped)).toBe(path);
    }
    const query = "/api/fs/file?path=%2fA%2bB+%20&path=x&&revision=%ff";
    expect(relayResourceTarget(scope, relayResourcePath(id, query))).toBe(query);
  });

  it("makes a stable reader link rather than an active-content blob link", () => {
    expect(readerHref("remote pc", "/a/evil.svg", scope, "relay")).toBe(`${scope}#read=%2Fa%2Fevil.svg&machine=remote+pc`);
  });
});
