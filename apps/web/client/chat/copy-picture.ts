/** The clipboard takes a picture only as PNG, and only on a page that came by a safe way. */
export const COPIES = typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function";
async function png(image: HTMLImageElement): Promise<Blob> {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
  canvas.getContext("2d")!.drawImage(image, 0, 0);
  return await new Promise((made, failed) => { canvas.toBlob((blob) => { if (blob) made(blob); else failed(new Error("No picture came of it")); }, "image/png"); });
}
/** Whether it was copied. Safari takes it only if it is asked for in the press itself, and the picture may come after that. */
const copyPicture = (image: HTMLImageElement): Promise<boolean> => navigator.clipboard.write([new ClipboardItem({ "image/png": png(image) })]).then(() => true, () => false);
/** The same, and says over the page what became of it. */
export async function copyPictureTold(image: HTMLImageElement): Promise<void> {
  const done = await copyPicture(image);
  (await import("../copied.ts").catch(() => null))?.tell(done ? "picture" : "noPicture");
}
