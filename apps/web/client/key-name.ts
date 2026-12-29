const SIGNS: Readonly<Record<string, string>> = { Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Backslash: "\\", IntlBackslash: "§", Minus: "-", Equal: "=", Backquote: "`" };
/** A Latin letter is the one that was typed, and so is a sign that lies on the key of one, as the comma of a French keyboard. Any other key is known by its place: so are Hangul, a shifted 1 or comma, and the signs a Mac types with ⌥. */
export function nameOf({ key, code, altKey }: KeyboardEvent): string {
  const place = /^(?:Key|Digit)(.)$/.exec(code)?.[1]!.toLowerCase() ?? SIGNS[code], typed = key.length === 1 ? key.toLowerCase() : key, letter = code.startsWith("Key");
  const latin = letter ? !altKey && /^(?:\p{Script=Latin}|[!-/:-@[-`{-~])$/u.test(typed) : /^[a-z]$/.test(typed);
  return latin ? typed : place ?? (typed === "Process" ? code : typed);
}
