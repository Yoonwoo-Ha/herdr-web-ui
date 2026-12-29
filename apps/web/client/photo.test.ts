import { expect, it } from "bun:test";
import { bare } from "./bare.ts";
import { whole } from "./whole.ts";

const latin = (text: string): Buffer<ArrayBuffer> => Buffer.from(text, "latin1");
const part = (sign: number, body: string): Buffer<ArrayBuffer> => Buffer.concat([Buffer.from([0xff, sign, 0, body.length + 2]), latin(body)]);
/** What a camera writes, with the byte order that `order` names. */
const exif = (order: "II" | "MM", turn: number): string => {
  const two = (n: number): string => order === "II" ? String.fromCharCode(n, 0) : String.fromCharCode(0, n), four = (n: number): string => order === "II" ? two(n) + "\0\0" : "\0\0" + two(n);
  const tag = order === "II" ? "\x12\x01" : "\x01\x12";
  return `Exif\0\0${order}${two(42)}${four(8)}${two(2)}${order === "II" ? "\x0f\x01" : "\x01\x0f"}${two(2)}${four(4)}GPS ${tag}${two(3)}${four(1)}${two(turn)}\0\0${four(0)}GPS`;
};
// a sign that stands for itself and one that starts anew are of the picture, and a table comes between two of its parts
const picture = [part(0xdb, "table"), part(0xda, "one"), latin("\x01\xff\0\x02\xff\xd3\x03"), part(0xc4, "more"), part(0xda, "two"), latin("\x04\x05")];
const jpeg = (order: "II" | "MM", turn: number): File => new File([Buffer.concat([latin("\xff\xd8"), part(0xe0, "JFIF\0"), part(0xe1, exif(order, turn)), part(0xe1, "http GPS"), part(0xe2, "ICC_PROFILE"), part(0xe0, "HEAPJPGM GPS"), part(0xe2, "I GPS"), part(0xe2, "MPF GPS"), part(0xee, "GPS"), part(0xed, "GPS"), part(0xfe, "GPS"), ...picture, latin("\xff\xd9"), latin("a film, GPS")])], "a.jpg");
const read = async (file: File): Promise<Buffer<ArrayBuffer>> => Buffer.from(await file.arrayBuffer());

it("takes out of a JPEG all that its camera wrote beside the picture, but for which way up it is", async () => {
  for (const order of ["II", "MM"] as const) {
    const upright = Buffer.concat([latin("\xff\xe1\0\x22Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0")]), rest = [part(0xe0, "JFIF\0"), part(0xe2, "ICC_PROFILE"), ...picture, latin("\xff\xd9")];
    expect(await read(await bare(jpeg(order, 6)))).toEqual(Buffer.concat([latin("\xff\xd8"), upright, ...rest]));
    expect(await read(await bare(jpeg(order, 1)))).toEqual(Buffer.concat([latin("\xff\xd8"), ...rest]));
  }
  // cut off anywhere it still ends
  const all = await read(jpeg("MM", 6));
  for (let length = 0; length < all.length; length++) expect((await read(await bare(new File([all.subarray(0, length)], "a.jpg")))).length).toBeLessThanOrEqual(length + 40);
  // what stands between two parts, or is said to be shorter than it is, is passed over as whoever draws it does
  const stray = Buffer.concat([latin("\xff\xd8\0\xff\0"), part(0xe1, exif("II", 6)), latin("\xff\xe2\0\x04ICC_PROFILE\xff\xd3\xff\x01"), part(0xe1, exif("II", 6)), ...picture, latin("\xff\xd9")]), left = await read(await bare(new File([stray], "a.jpg")));
  expect([left.includes("GPS"), left.subarray(-Buffer.concat(picture).length - 2)]).toEqual([false, Buffer.concat([...picture, latin("\xff\xd9")])]);
  // a list that is said to stand outside of its own part tells nothing, or each of many such parts would look through all of it
  const far = (at: number): File => new File([Buffer.concat([latin("\xff\xd8"), part(0xe1, `Exif\0\0MM\0*\0\0\0${String.fromCharCode(at)}`), part(0xc4, "\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06"), ...picture, latin("\xff\xd9")])], "a.jpg");
  for (let at = 8; at < 30; at++) expect((await read(await bare(far(at)))).includes("Exif")).toBe(false);
  const other = new File(["words"], "a.txt");
  expect(await bare(other)).toBe(other);
});

it("tells a picture by how it begins, whatever it is called", async () => {
  const told = (begins: string, type = "", name = "image:1234"): Promise<File> => whole(new File([latin(begins)], name, { type })), typeOf = async (...of: Parameters<typeof told>): Promise<string> => (await told(...of)).type;
  expect(await Promise.all([typeOf("\xff\xd8\xff\xe1", "application/octet-stream"), typeOf("\xff\xd8\xff\xe1", "image/png"), typeOf("\0\0\0\x24ftypheic"), typeOf("\0\0\0\x24ftypmif1"), typeOf("\x89PNG\r\n"), typeOf("GIF89a"), typeOf("RIFF1234WEBP"), typeOf("words"), typeOf("", "video/mp4")]))
    .toEqual(["image/jpeg", "image/jpeg", "image/heic", "image/heic", "image/png", "image/gif", "image/webp", "", "video/mp4"]);
  expect((await Promise.all([told("\xff\xd8\xff\xe1"), told("\xff\xd8\xff\xe1", "", "a.JPG"), told("\xff\xd8\xff\xe1", "", "a.photo"), told("words")])).map(({ name }) => name)).toEqual(["image:1234.jpeg", "a.JPG", "a.photo.jpeg", "image:1234"]);
});
