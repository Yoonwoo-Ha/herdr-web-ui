/** The first letter or digit of a name, large. What only the font of a terminal draws is none, nor is half of a sign that takes two. One that is several once it is large, as "ß" is, stays small. */
export function firstLetter(name: string): string {
  const [first = "?"] = /[\p{L}\p{N}]\p{M}*/u.exec(name.normalize("NFC")) ?? [], large = first.toUpperCase();
  return Array.from(large).length > Array.from(first).length ? first : large;
}
