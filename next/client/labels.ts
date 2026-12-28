import { PICTURE } from "./chat/attached.ts";
import type { Attached } from "./outbox.ts";

/** What stands for a picture in the words of a message, in every language: the agent reads it too, and finds its number again before the path. */
export const labelOf = (n: number): string => `[Image #${n}]`;
/** The pictures of a message that is being written, by their numbers. Each goes along exactly while its label stands in the words. */
export type Pictures = ReadonlyMap<number, File>;
export const NO_PICTURES: Pictures = new Map();
export interface Label { n: number; from: number; to: number }
export const labelsIn = (text: string): Label[] => Array.from(text.matchAll(/\[Image #(\d{1,6})\]/g), ({ 0: all, 1: n, index }) => ({ n: Number(n), from: index, to: index + all.length }));

/** `text` for where no picture can go along: each stands there by its name. */
export const withNames = (text: string, pictures: Pictures = NO_PICTURES): string => text.replace(/\[Image #(\d{1,6})\]/g, (label, n: string) => { const file = pictures.get(Number(n)); return file ? `[${file.name}]` : label; });

/** Of `pictures`, those whose labels stand in `text`, in the order in which they stand there. */
export function standing(text: string, pictures: Pictures | undefined): Pictures {
  if (!pictures?.size) return NO_PICTURES;
  const all = new Map(labelsIn(text).flatMap(({ n }) => { const file = pictures.get(n); return file ? [[n, file] as const] : []; }));
  return all.size > 0 ? all : NO_PICTURES;
}
export const samePictures = (one: Pictures = NO_PICTURES, other: Pictures = NO_PICTURES): boolean => one.size === other.size && [...one].every(([n, file]) => other.get(n) === file);
/** What the next pictures are called, one after the other: numbers that nothing in `text` has, though it may be only a word there. One that no box ever came to is somebody's joke. */
export function freeIn(text: string): () => number {
  const taken = new Set(labelsIn(text).map(({ n }) => n));
  let n = Math.max(0, ...[...taken].filter((n) => n < 10_000));
  return () => { do n++; while (taken.has(n)); return n; };
}

/** What somebody wrote, with what goes along. */
export interface Words { text: string; files: readonly File[]; pictures?: Pictures | undefined }
/** `next` as it can stand beside `one`: its pictures have numbers that nothing else there has. */
export function numberedBeside({ text, pictures: there }: Pick<Words, "text" | "pictures">, next: Words, /** Has numbers that no new one may be, either. */ also = ""): Words & { pictures: Pictures } {
  const pictures = standing(next.text, next.pictures), taken = new Set(labelsIn(text).map(({ n }) => n));
  if (![...pictures].some(([n, file]) => taken.has(n) && there?.get(n) !== file)) return { ...next, pictures };
  const free = freeIn(`${text}${next.text}${also}`), anew = new Map([...pictures.keys()].map((old) => [old, free()]));
  return { ...next, text: next.text.replace(/\[Image #(\d{1,6})\]/g, (whole, old: string) => anew.has(Number(old)) ? labelOf(anew.get(Number(old))!) : whole), pictures: new Map([...pictures].map(([old, file]) => [anew.get(old)!, file])) };
}
/** `one`, whose pictures give way to what `next` only names, as in a quote: that is no picture of it. */
export const beside = (one: Words, next: Words): Words & { pictures: Pictures } => numberedBeside({ text: labelsIn(next.text).filter(({ n }) => !next.pictures?.has(n)).map(({ n }) => labelOf(n)).join("") }, one, next.text);
/** One behind the other, with `gap` where both have words. */
export function joined(first: Words, next: Words, gap = "\n"): Words & { pictures: Pictures } {
  const one = beside(first, next), { text, files, pictures } = numberedBeside(one, next);
  return { text: [one.text, text].filter(Boolean).join(gap), files: [...one.files, ...files], pictures: new Map([...one.pictures, ...pictures]) };
}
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
