/** So many are kept of what somebody opened, the ones they came to last. */
const MOST = 300;
/** Keeps the last ones of these. */
export function keepLast<T>(all: Map<string, T>, name: string, one: T, most = MOST): void {
  all.delete(name);
  all.set(name, one);
  if (all.size > most) all.delete(all.keys().next().value!);
}

/** A text by its length and 53 bits made of all of it: whole files are not kept to know them again. */
export function shortOf(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const sign = text.charCodeAt(i);
    a = Math.imul(a ^ sign, 2_654_435_761);
    b = Math.imul(b ^ sign, 1_597_334_677);
  }
  a = Math.imul(a ^ (a >>> 16), 2_246_822_507) ^ Math.imul(b ^ (b >>> 13), 3_266_489_909);
  b = Math.imul(b ^ (b >>> 16), 2_246_822_507) ^ Math.imul(a ^ (a >>> 13), 3_266_489_909);
  return `${text.length}:${(b & 0x1fffff) * 2 ** 32 + (a >>> 0)}`;
}
