/**
 * What pdf.js has the browser decode pictures with. Safari's own says that a picture is there before it is, so that pages
 * came out white on a busy device. Without any, pdf.js reads a JPEG itself, which takes twice the time and three times the memory.
 */
const { userAgent } = navigator, isSafari = /AppleWebKit\//.test(userAgent) && !/Chrom(?:e|ium)\//.test(userAgent);
if ("createImageBitmap" in globalThis && (isSafari || !("ImageDecoder" in globalThis))) Object.assign(globalThis, {
  ImageDecoder: class {
    static readonly isTypeSupported = (type: string): Promise<boolean> => Promise.resolve(type === "image/jpeg" || type === "image/bmp");
    readonly #picture: { data: BufferSource; type: string; desiredWidth?: number; desiredHeight?: number };
    constructor(picture: { data: BufferSource; type: string; desiredWidth?: number; desiredHeight?: number }) { this.#picture = picture; }
    async decode(): Promise<{ image: ImageBitmap }> {
      const { data, type, desiredWidth, desiredHeight } = this.#picture, image = await createImageBitmap(new Blob([data], { type }), desiredWidth && desiredHeight ? { resizeWidth: desiredWidth, resizeHeight: desiredHeight, resizeQuality: "high" } : {});
      return { image: Object.assign(image, { displayWidth: image.width, displayHeight: image.height }) };
    }
    close(): void {}
  },
});
