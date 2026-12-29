const LETTERS = "\\p{Script=Hangul}\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー", STOPS = "、。，；", OPENS = "「『（《〈【", SHUTS = "」』）》〉】";
/** A sign of a sentence behind a letter of the address; brackets with more of the address right behind them are its own. */
const SENTENCE = new RegExp(`^([^${OPENS}]*?(?:[!-~](?=[${STOPS}])|[!-.0-~](?=[${OPENS}${SHUTS}](?![^${OPENS}${SHUTS}]*[${SHUTS}]/))))[${STOPS}${OPENS}${SHUTS}].*$`, "su");
/** No server's name goes on in such letters behind its last dot or its port. */
const HOST = new RegExp(`^((?:https?://)?[a-z\\d.-]*[a-z\\d](?::\\d+)?)[${LETTERS}][^/.]*\\.?$`, "iu");
/** What stands behind a word in Korean, never by itself. A name that has Korean in it may end so, and one that is all of a page's. */
const PARTICLE = "(?:입니다|이에요|예요|이라고|라고|이고|이며|에서는|에서도|에서|에는|에도|에|으로|로|까지|부터|처럼|와|과|의|이|가|은|는|을|를|도|만)[.,:;!?\"')\\]}*~]*$";
const WORD = new RegExp(`([/=][!-.0-<>-~]*[a-z\\d)\\]}"'*~])${PARTICLE}`, "i"), ROOT = new RegExp(`^(https?://[^/]+/)${PARTICLE}`, "i");

/**
 * What of `text`, which has no space, is the address it begins with. A sentence may go on right behind one: in Korean
 * with a particle (`…/pull/7907에서`, `localhost:3000/에서`), in Japanese and Chinese with a sign (`…/guide。`). Only what
 * is surely none of the address is left out: `/2024년`, `/C언어` and `?q=React한글` are.
 */
export function addressIn(text: string): string {
  let own = text.replace(SENTENCE, "$1");
  const shuts = new RegExp(`[${OPENS}]`, "u").test(own) ? "" : SHUTS;
  while (`${STOPS}！？：…“”‘’${shuts}`.includes(own.at(-1) ?? "x")) own = own.slice(0, -1);
  return own.replace(HOST, "$1").replace(ROOT, "$1").replace(WORD, "$1");
}
