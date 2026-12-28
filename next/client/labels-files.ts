import { freeIn, labelOf, NO_PICTURES, type Pictures, type Words } from "./labels.ts";
import type { Attached } from "./outbox.ts";
import { PICTURE } from "./image-name.ts";

// How the files of a message come into it and go out: labels.ts comes with the first picture of the page, and this with the chat.

/** Files that were chosen, as they stand in a message: each picture with its label. */
export function labelled(files: readonly File[], free = freeIn("")): Words & { pictures: Pictures } {
  const pictures = new Map(files.filter(({ name }) => PICTURE.test(name)).map((file) => [free(), file] as const));
  return { text: [...pictures.keys()].map(labelOf).join(" "), files: files.filter(({ name }) => !PICTURE.test(name)), pictures };
}
/** The files of a message as they go out: its pictures in the order of its words, and then the others. */
export const outgoing = ({ files, pictures }: Omit<Words, "text">): Attached[] => [...Array.from(pictures ?? NO_PICTURES, ([n, file]) => ({ name: file.name, file, n })), ...files.map((file) => ({ name: file.name, file }))];
/** A message that was sent, as it was written. */
export const asDraft = ({ text, files }: { text: string; files: readonly Attached[] }): Words & { pictures: Pictures } =>
  ({ text, files: files.flatMap(({ n, file }) => n === undefined ? [file] : []), pictures: new Map(files.flatMap(({ n, file }) => n === undefined ? [] : [[n, file] as const])) });
