/** What somebody types for an answer of a question: its name, or its place on the card. */

/** What an option is called, without the "(Recommended)" that Claude Code writes into its own pick: that is shown beside it. */
export const nameOf = (label: string): { name: string; pick: boolean } => { const name = label.replace(/^\(recommended\)\s+|\s*\(recommended\)$/i, ""); return { name: name || label, pick: name !== "" && name !== label }; };

interface Option { id: string; /** As the card shows it. */ name: string }

/** What no page draws, or nobody sees. */
const UNSEEN = /[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** In small letters, and "Straße" as "STRASSE" has them. */
const small = (text: string): string => text.toUpperCase().toLowerCase();
/** As two names are compared. */
const plainly = (name: string): string => small(name.normalize("NFKC").replace(/\s+/g, " ").replace(UNSEEN, "").trim());

/**
 * Letters and signs that are drawn like the one before them: out of Unicode's list of these (confusables.txt), those of scripts in use that
 * NFKC does not make plain already. An i, an l, a 1 and a bar are one here, as are an o and a 0.
 */
const LIKE = new Map(`2ƧϨꙄꝚ 3ƷȜЗӠⲜⳄⳌꝪꞫ 4Ꮞ 5Ƽ 6ϬбᏮⳒⳓⳜ 8Ȣȣ 9ⳊⳋꝮ aɑΑαАаᎪꓮ bƄΒВЬᏏᏴⲂꓐꞴ cСсᏟᴄⲤⲥꓚꮯ dԁᎠᏧꓒꓓ eΕЕеҽᎬꓰꬲ fƒϜքẝꓝꞘꞙꬵ gƍɡԌցᏀᏳᶃꓖ hΗНһհᎻᏂⲎꓧ jͿϳЈјᎫꓙꞲ kΚКᏦⲔꓗ liI1|ıƖǀɩɪΙιІіӀӏւ\u05d5\u05df\u0627ᎥᏞⲒⲓⳐꓡꓲꙇꭵ mΜϺМᎷⲘꓟ nΝոռⲚꓠ o0ΟοσϭОоՕօ\u05e1\u0647\u06be\u06c1\u06d5ჿᴏᴑⲞⲟꓳꬽ pþƿΡρϸРрᏢⲢⲣⳎⳏꓑ qԛգզ rƦгᎡᏒᴦⲅꓣꭇꭈꮁ sƽЅѕՏᏕᏚꓢꜱꮪ tΤТᎢⲦꓔ uʋυՍսᴜꓴꞟꭎꭒ vνѴѵ\u05d8Ꮩᴠꓦꮩ wɯшѡԜԝաᎳᏔᴡⲽꓪꮃ xΧХхⲬꓫꞳ yɣʏΥγУуҮүყᎩᎽᶌỿⲨⲩꓬꭚ zΖᏃᴢꓜꮓ -‐‑‒–—―−ー一 '’‘ʼ′\`´ "“”„ 口ロ 力カ 二ニ 八ハ 夕タ 工エ 卜ト`.split(" ").flatMap(([like = "", ...signs]) => signs.map((sign) => [sign, like] as const)));
const drawn = (name: string): string => { const all = small(Array.from(name.normalize("NFKC").replace(/\s+/g, "").replace(UNSEEN, ""), (sign) => LIKE.get(sign) ?? sign).join("")); return all.replace(/^[.,;:'"]+|[.,;:'"]+$/g, "") || all; };
/** Whether somebody may read the one as the other: by letters of another script, a blank more, or a full stop. */
const looksLike = (one: string, other: string): boolean => drawn(one) === drawn(other) || drawn(plainly(one)) === drawn(plainly(other));

/** The place that a word is, where it is a number. */
const placeIn = (word: string): number | null => { const plain = word.normalize("NFKC"); return /^\d+$/.test(plain) ? Number(plain) : null; };

/** The answer that is called so: "unclear" where another one reads the same, null where none is. */
function called(options: readonly Option[], words: string): string | null {
  const ways: ((name: string) => boolean)[] = [(name) => plainly(name) === plainly(words)];
  // numbers name nothing that only looks like them: they are places. Of "(Recommended)" one may be shown with it and another typed
  if (!/^[\d\s,]+$/.test(words.normalize("NFKC"))) ways.push((name) => looksLike(name, words), (name) => looksLike(nameOf(name).name, nameOf(words).name));
  const found = ways.map((is) => options.filter(({ name }) => is(name))).find(({ length }) => length > 0) ?? [], [one] = found;
  // a capital may be drawn like the letter of another script though its small one is not: "Н" names an answer "н", and is drawn as "H"
  return !one ? null : found.length > 1 || options.some((other) => other !== one && [one.name, words].some((name) => looksLike(other.name, name))) ? "unclear" : one.id;
}

/** The answers whose names these words are, one behind the other: "unclear" where they can be read so in two ways, as `iOS Safari` where that is one and each of its words is too. */
function listed(options: readonly Option[], words: readonly string[]): string[] | "unclear" | null {
  const most = Math.max(...options.map(({ name }) => name.trim().split(/\s+/).length)), /** What so many of the words are. */ read: (string[] | "unclear" | null)[] = [[]];
  for (let to = 1; to <= words.length; to++) {
    const ways = Array.from({ length: Math.min(most, to) }, (_, i) => to - 1 - i).flatMap((from) => {
      const before = read[from], one = before ? called(options, words.slice(from, to).join(" ")) : null;
      return !before || one === null ? [] : [before === "unclear" || one === "unclear" ? "unclear" as const : [...before, one]];
    });
    read.push(ways.length > 1 ? "unclear" : ways[0] ?? null);
  }
  return read.at(-1)!;
}

/**
 * The answers that `text` names, by their ids; of `many` it may name several. A name goes before a place, as an answer may be called "2".
 * "unclear" where it may be one or another, and null where it is none of them.
 */
export function pickedIn(options: readonly Option[], many: boolean, text: string): string[] | "unclear" | null {
  const said = text.trim(), wordsIn = (part: string): string[] => part.split(/[\s,]+/).filter(Boolean), words = many ? wordsIn(said) : [said];
  for (const parts of many ? [[said], said.split(/\s*,\s*/)] : [words]) {
    const names = parts.map((part) => called(options, part));
    if (!names.includes(null)) return names.includes("unclear") ? "unclear" : [...new Set(names as string[])];
  }
  const lists = many && words.length > 0 ? said.split(",").map((part) => listed(options, wordsIn(part))) : [null];
  if (!lists.includes(null)) return lists.includes("unclear") ? "unclear" : [...new Set((lists as string[][]).flat())];
  const places = words.map((word) => options[(placeIn(word) ?? 0) - 1]?.id);
  if (places.length === 0 || places.includes(undefined)) return null;
  return words.every((word, i) => [null, places[i]].includes(called(options, word))) ? [...new Set(places as string[])] : "unclear";
}
