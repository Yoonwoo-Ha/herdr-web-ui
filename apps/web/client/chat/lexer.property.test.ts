import { expect, it } from "bun:test";
import type { Token, Tokens } from "marked";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { numbersOf } from "./footnotes.ts";
import { reader, takenOf, tokensOf } from "./lexer.ts";
import { pathsIn } from "./paths.ts";

/** What means something in Markdown, in an address or in a path, and what stands between two of them. */
const SIGNS = ["*", "**", "_", "__", "~", "~~", "`", "``", "```", "[", "]", "](", "(", ")", "![", "<", ">", "\\", "&amp;", "$", "$$", "\\(", "\\)", "\\[", "\\]", "[^", "[^1]", "[^1]: ", "|", "|---|", "| a |", "#", "# ", "+", "- ", "* ", "1. ", "===", "---", "> ", "~~~", "```text\n", "<a ", "<a>", "</a>", "<div>", "<pre>", "<?", "<!--", "-->", "[a]: b\n", "[a](b)", "https://", "http://a.b", "www.", "a@b.c", "@", "/", ".", ":", "{", "}", "\"", "'", "\uE200visualize\uE202", ":codex-file-citation{", ":codex-file-citation{path=\"/a.b\" purpose=\"output\"}", "a", "b ", "1", "한", "。", "é", "😀", " ", "  ", "    ", "\t", "\n", "\n", "\n\n", "\u3000"];
const few = (least: number, most: number) => fc.array(fc.constantFrom(...SIGNS), { minLength: least, maxLength: most }).map((all) => all.join(""));
/** Lines with what may stand before each of them, as somebody quotes a list. */
const lines = fc.array(fc.tuple(fc.array(fc.constantFrom("> ", "> ", "- ", "1. ", "  ", "# "), { maxLength: 4 }), fc.constantFrom("a", "b", "---", "```", "| a |", "")).map(([before, word]) => `${before.join("")}${word}\n`), { minLength: 1, maxLength: 4 }).map((all) => all.join(""));

/** The words of a line, with the look that each of them has. */
const shown = (tokens: readonly Tokens.Generic[]): string => tokens.map((token) => token.type in { em: 1, strong: 1, del: 1 } ? `<${token.type}>${shown(token.tokens!)}</>` : token.tokens ? shown(token.tokens) : token["text"] ?? token.raw).join("");

it("reads a text in the time that its length says, whatever few signs it has over and over (#547, #574)", () => {
  /** About so many signs: a beginning, `body` as often as it goes, `more` as often behind it, and an end. */
  const made = ([start, body, more, end]: readonly [string, string, string, string], length: number): string => { const half = more ? length / 2 : length; return start + body.repeat(half / body.length) + (more && more.repeat(half / more.length)) + end; };
  const took = (text: string): number => {
    const from = performance.now(), tokens = tokensOf(text);
    numbersOf((each) => { void reader.walkTokens(tokens, each); });
    takenOf(tokens);
    void reader.walkTokens(tokens, (token: Token) => { if (token.type === "text") pathsIn(token["text"]); });
    return performance.now() - from;
  };
  fc.assert(fc.property(fc.oneof({ weight: 2, arbitrary: fc.constant("") }, few(1, 2)), fc.oneof(few(1, 4), lines), fc.oneof({ weight: 2, arbitrary: fc.constant("") }, few(1, 3)), fc.oneof(fc.constant(""), few(1, 4)), (...shape) => {
    const [short, long] = [made(shape, 2_000), made(shape, 24_000)], most = 12 * 4 * Math.max(1, Math.min(took(short), took(short), took(short)));
    // 12 times as long is 12 times as much, and 144 times where each sign looks through all that is behind it. A machine that has other work gets some more tries
    let ms = Infinity;
    for (let tries = 0; tries < 5 && ms > most; tries++) ms = took(long);
    expect(ms).toBeLessThan(most);
  }), {
    numRuns: 40, endOnFailure: true,
    examples: [["", "\\[\n", "", ""], ["", "- a\n", "  x\n", ""], ["", "~~a ", "", ""], ["", "__a b_ ", "", ""], ["", "**a ", "", "b**"], ["", "*a ", "b* ", ""], ["", "_", "", " x"], ["", "$", "", ""], ["", "- ", "", "a\nb"], ["", ">", "", "\na"], ["", "{\n>```\n", "", ""], ["", "\\```\n", "", ""], ["", "[a](b", "", ")"], ["", "https://a.b", "", ""], ["", "http://a.b/", "&amp;]", ""], ["", "===http://a.b。", "a@b.c~~~", ""], ["", "\\[", "", "]"], ["", "\\``", "", ""], ["", "@/a.b", "", ""], ["", "  ", "", "a"], ["", "```text\n```bash\n```\n", "", ""], ["", "[^1]: ", "", ""], ["", "a\n\n", "", ""], ["", "> - a\nb\n> # a\n", "", ""], ["", "> > 1. a\nb\n> > ---\n", "", ""], ["", "> - a\nb\n> ```\n> ```\n", "", ""], ["", `${">".repeat(50)} a\n`, "", ""], ["- a\n", "<a>\n", "", ""]],
  });
}, 60_000);

it("reads a long quote as it reads each part of it by itself, also where a line goes on without its sign (#547, #574)", () => {
  const PARTS = ["> a\n> b\n", "> a\nb\n", "> - a\nb\n", "> - a\n> - b\n>   c\n", "> 1. a\n> 2. b\nc\n", "> # a\n", "> **a** `b`\n", "> - [ ] a\nb\n", "> > a\nb\n", "> > - a\n> b\n", "> | a |\n> |---|\n> | b |\n", "> a\n> ===\n", "> <div>\n>\n> a\n", "> $$\n> a\n> $$\n", "> [a]\n>\n> [a]: b\n", "> [a\\]c]\n>\n> [a\\]c]: b\n", "> ```ts\n> - a\n> ```\n", "> ```text\n> a\n> ```bash\n> b\n> ```\n> c\n> ```\n"];
  // few kinds of them: some make the reader take all of a quote at once
  const quote = fc.uniqueArray(fc.constantFrom(...PARTS), { minLength: 1, maxLength: 4 }).chain((some) => fc.array(fc.constantFrom(...some), { minLength: 2, maxLength: 200, size: "max" }));
  const meant = (tokens: readonly Token[]): unknown => JSON.parse(JSON.stringify(tokens.filter(({ type }) => type !== "space"), (name, value: unknown) => name === "raw" ? undefined : value));
  const inside = (text: string): Token[] => { const all = tokensOf(text); expect(all).toHaveLength(1); return (all[0] as Tokens.Blockquote).tokens; };
  fc.assert(fc.property(quote, (parts) => {
    expect(meant(inside(parts.join("> ***\n")))).toEqual(parts.flatMap((one, i) => [...i ? [{ type: "hr" }] : [], ...meant(inside(one)) as unknown[]]));
  }), { numRuns: 60, examples: [["```text", "> - a"], ["**a**", "> - a"], ["\\]c", "> # a"], ["$$", "> - a"]].map(([one, other]) => [Array.from({ length: 200 }, (_, i) => PARTS.find((part) => part.includes(i === 3 || i % 40 === 0 ? one! : other!))!)]) });
});

it("reads what a line ends with as it does by itself, however many signs stand before it (#547, #574)", () => {
  const rest = fc.array(fc.constantFrom("*em*", "**strong**", "~~gone~~", "`code`", "``a ` b``", "`a\\`", "\\`", "\\*", "word", "단어", "(so)", "`", "``", "*", "_", "*from", "to*", "[so much*][b c]", `[${"so ".repeat(60)}much*][b c]`, "[*b* c][b c]", "[b c]"), { minLength: 1, maxLength: 6 }).map((all) => all.join(" "));
  const code = fc.oneof(fc.constant(""), fc.tuple(fc.integer({ min: 1, max: 1_500 }), fc.constantFrom("", "\\", " ")).map(([many, end]) => `\`${"x".repeat(many)}${end}\` `));
  // the reader has other rules for a line with thousands of these
  fc.assert(fc.property(fc.constantFrom("[ ", "![ ", "] ", "[] ", "[a] "), fc.integer({ min: 0, max: 5_000 }), code, rest, (sign, many, code, rest) => {
    const before = sign.repeat(many), read = (text: string): string => shown((tokensOf(`${text}\n\n[b c]: https://a.dev`)[0] as Tokens.Paragraph).tokens);
    expect(read(`${before}so ${code}${rest}`)).toBe(before + read(`so ${code}${rest}`));
  }), { numRuns: 60, examples: [["[ ", 100, `\`${"x".repeat(1_001)}\\\` `, "*em* `code`"], ["[ ", 100, "", `*from [${"so ".repeat(60)}much*][b c] to*`]] });
  // a bracket behind a `\` opens no link, and hides no look of its words
  expect(shown((tokensOf("\\[*so* much][b c]\n\n[b c]: https://a.dev")[0] as Tokens.Paragraph).tokens)).toBe("[<em>so</> much]b c");
});

it("finds code in a line as the reader's own rule does, though each sign of it looks for its end only once (#547, #574)", () => {
  const sign = fc.constantFrom("`", "`", "``", "```", "\\`", "\\\\", "\\", "\\*", "*", "a", " ", "한", "😀", "\\😀");
  fc.assert(fc.property(fc.array(sign, { maxLength: 24 }).map((all) => all.join("")), (line) => {
    // before a hundred brackets the reader takes its own rule, and behind them the other one
    const read = (text: string): string => shown((tokensOf(text)[0] as Tokens.Paragraph).tokens);
    expect(read(`${"[ ".repeat(100)}x ${line} *a* _b_ x`)).toBe(`${"[ ".repeat(100)}${read(`x ${line} *a* _b_ x`)}`);
  }), { numRuns: 1_000, examples: [["\\```a``"], ["``a`b``"]] });
});

it("leaves out the place where a link leads only if a link of the text takes it (#7938)", () => {
  // a name, and how a link may write it
  const name = fc.constantFrom<[string, string][]>(["x", "x"], ["a b", "A\n  b"], ["X y", "x\tY"], ["a\\]b", "a\\]b"], ["docs/a", "docs/A"], ["Größe", "GRÖSSE"], ["Größe", "größe"], ["kapı", "KAPı"], ["ΟΔΟΣ", "οδος"], ["a\u00a0b", "a\u00a0b"]);
  const linked = fc.constantFrom("[N]", "[words][N]", "[*so*][N]", "[a [b] c][N]", "[N][]", "![N]", "![a picture][N]", "[![a picture][N]](https://b.dev)", "[ N ][]", "- see [N] there", "| a |\n|---|\n| [so][N] |", "> # [N]", "so[^1]\n\n[^1]: see [N]"), named = fc.constantFrom("`[N]`", "`` [ N ] ``", "\\[N]", "N", "[N](https://b.dev)", "https://b.dev/[N]", "```\n[N]\n```");
  fc.assert(fc.property(name, fc.array(fc.oneof(linked, named), { maxLength: 4 }), ([name, again], uses) => {
    const tokens = tokensOf(`${uses.map((use) => use.replace("N", /^[|>]/.test(use) ? again.replace(/[ \t\n]+/, " ") : again)).join("\n\n")}\n\n[${name}]: https://a.dev`), taken = takenOf(tokens);
    expect(tokens.filter(({ type }) => type === "def").map((token) => taken.has((token as Tokens.Def).tag))).toEqual([uses.some((use) => !/^[`\\Nh]|N\]\(/.test(use))]);
  }), { examples: [[["x", "x"], ["`[ N ]`"]], [["x", "x"], ["`[N]`"]], [["Größe", "GRÖSSE"], ["[words][N]"]]] });
});

it("takes a line separator for a sign like any other, wherever it stands in the words of a text (#547)", () => {
  const word = fc.string({ unit: fc.constantFrom("a", "Z", "7", "한", "é"), minLength: 1, maxLength: 6 });
  const block = fc.constantFrom(...["#", "\n===", "- ", "1. ", "> ", "**", "~~", "[", "|", "||", "```", "[^1]: ", "`", "$$"] as const);
  const written = (kind: string, words: string): string => ({
    "#": `# ${words}`, "\n===": `${words}\n===`, "**": `See **${words}** there`, "~~": `~~${words}~~`, "[": `[${words}](https://a.dev)`, "|": `| ${words} | b |\n|---|---|\n| 1 | 2 |`, "||": `| a | b |\n|---|---|\n| ${words} | 2 |\n| 3 | 4 |`,
    "```": `\`\`\`\n${words}\n\`\`\``, "`": `Run \`${words}\` now`, "$$": `$$\n${words}\n$$`,
  } as Record<string, string>)[kind] ?? `${kind}${words}\n${kind}${words}`;
  fc.assert(fc.property(fc.array(fc.tuple(block, word, word), { minLength: 1, maxLength: 5 }), fc.constantFrom("\u2028", "\u2029"), (blocks, separator) => {
    const text = (sign: string): string => blocks.map(([kind, one, other]) => written(kind, one + sign + other)).join("\n\n");
    expect(JSON.stringify(tokensOf(text(separator))).replaceAll(separator, "x")).toBe(JSON.stringify(tokensOf(text("x"))));
  }), { examples: [[[["**", "Here it is", "and more"], ["- ", "o", "ne"]], "\u2028"]] });
});

it("shows words as they are marked, however deep they stand in each other, and right at a word of Korean or Japanese (#7783, #8124, #8180)", () => {
  interface Marked { sign: string; words: (string | Marked)[]; behind: string }
  const plain = fc.constantFrom("word", "두", "가(나)", "(곁)", "“q”", "「말」", "x_y", "3~6", "*", "a.ts", "src/__tests__/a.ts", "`*`", "[a_b](https://a.dev/_c)", "😀");
  const { any } = fc.letrec<{ any: string | Marked; marked: Marked }>((tie) => ({
    any: fc.oneof({ maxDepth: 5, depthSize: "small" }, { weight: 2, arbitrary: plain }, { weight: 1, arbitrary: tie("marked") }),
    marked: fc.record({ sign: fc.constantFrom("*", "**", "~~", "_", "__"), first: plain.filter((one) => one !== "*"), words: fc.array(tie("any"), { maxLength: 3 }), last: plain.filter((one) => one !== "*"), behind: fc.constantFrom("", "", "는", "を", ".") })
      // a line within a word is a letter of it
      .map(({ sign, first, words, last, behind }) => ({ sign, words: [first, ...words, last], behind: sign.startsWith("_") ? "" : behind })),
  }));
  const written = (one: string | Marked): string => typeof one === "string" ? one : `${one.sign}${one.words.map(written).join(" ")}${one.sign}${one.behind}`;
  const LOOKS: Record<string, string> = { "*": "em", _: "em", "**": "strong", __: "strong", "~~": "del" };
  const meant = (one: string | Marked): string => typeof one === "string" ? one.replace(/`/g, "").replace(/\[(.*)\]\(.*\)/, "$1") : `<${LOOKS[one.sign]}>${one.words.map(meant).join(" ")}</>${one.behind}`;
  fc.assert(fc.property(fc.array(any, { minLength: 1, maxLength: 5 }), (words) => {
    expect(shown(tokensOf(`So ${words.map(written).join(" ")}`))).toBe(`So ${words.map(meant).join(" ")}`);
  }), { examples: [[[{ sign: "**", words: ["가(나)"], behind: "는" }, "3~6", "src/__tests__/a.ts"]]] });
});

it("keeps a text with code of its own in one block, wherever its writer closed all of them (#8766)", () => {
  const line = fc.constantFrom("Do this", "- one", "", "  set in", "# So", "$ make", "> a", "~~~", "1. b"), language = fc.constantFrom("bash", "ts", "json title=\"a.json\"", "text");
  const code = fc.tuple(language, fc.array(line, { maxLength: 3 })).map(([of, lines]) => [`\`\`\`${of}`, ...lines.filter((one) => one !== "~~~"), "```"].join("\n"));
  const inside = fc.tuple(fc.array(line.filter((one) => one !== "~~~"), { minLength: 1, maxLength: 3 }), code, fc.array(fc.oneof(line.filter((one) => one !== "~~~"), code), { maxLength: 4 })).map(([first, one, more]) => [...first, one, ...more].join("\n"));
  fc.assert(fc.property(fc.constantFrom("text", "", "md", "prompt", "Markdown"), inside, fc.array(code, { maxLength: 2 }), fc.boolean(), (of, inner, others, grows) => {
    const whole = `Send it:\n\n\`\`\`${of}\n${inner}\n\`\`\`\n\nThat is all.\n\n${others.join("\n\n")}`, tokens = tokensOf(whole, grows).filter(({ type }) => type !== "space") as Tokens.Generic[];
    expect(tokens.slice(0, 3).map(({ type, text }) => [type, text])).toEqual([["paragraph", "Send it:"], ["code", inner], ["paragraph", "That is all."]]);
    expect(tokensOf(whole).map(({ raw }) => raw).join("")).toBe(whole);
  }), { examples: [["text", "Do this\n\n```bash\nmake\n```\n\nThen report.", [], false]] });
});

/** Where the links of a text lead, one after the other. */
const leads = (text: string): string[] => { const all: string[] = []; void reader.walkTokens(tokensOf(text), (token: Token) => { if (token.type === "link") all.push(String(token["href"])); }); return all; };
const label = fc.string({ unit: fc.constantFrom("a", "b", "x", "7"), minLength: 1, maxLength: 5 }), site = fc.tuple(label, fc.constantFrom("dev", "com", "co.kr", "org", "io", "ai")).map((parts) => parts.join("."));

it("links an address and nothing that stands around it or right behind it, whatever is in it (#6934, #7946, #8152)", () => {
  const part = fc.array(fc.oneof({ weight: 4, arbitrary: label }, { weight: 1, arbitrary: fc.constantFrom("한국어", "日本", "🎉", "_", "-", ".", "%20", "~", "@", "+", "(x)", "[y]", "{id}", "(가_나)", "=", "!") }), { maxLength: 3 }).map((parts) => parts.join(""));
  const address = fc.record({
    begins: fc.oneof(fc.tuple(fc.constantFrom("https://", "http://", "HTTPS://"), fc.oneof(site, fc.constantFrom("localhost:3000", "127.0.0.1:8080", "192.168.0.7"))).map((parts) => parts.join("")), site.map((name) => `www.${name}`)),
    path: fc.array(part, { maxLength: 3 }), asks: fc.option(fc.tuple(label, part), { nil: null }), at: fc.option(part, { nil: null }), last: fc.oneof({ weight: 3, arbitrary: label }, { weight: 1, arbitrary: fc.constantFrom("a_(b)", "{id}", "[y]") }),
  }).map(({ begins, path, asks, at, last }) => `${begins}/${[...path, last].join("/")}${asks ? `?${asks[0]}=${asks[1]}${last}` : ""}${at === null ? "" : `#${at}${last}`}`);
  const around: fc.Arbitrary<readonly [string, string]> = fc.constantFrom(["", ""], ["", ""], ["(", ")"], ["[", "]"], ["{", "}"], ["([", "])"], ["{\"", "\"}"], ["\"", "\""], ["'", "'"], ["“", "”"], ["「", "」"], ["（", "）"], ["《", "》"], ["<", ">"], ["**", "**"], ["*", "*"], ["~~", "~~"], ["_", "_"]);
  const behind: fc.Arbitrary<string> = fc.constantFrom("", " and more", " 문서", ".", ",", ": so", ";", "!", "?", "...", "에서 봤어요", "를", "입니다.", "。", "、", "，然后");
  fc.assert(fc.property(address, around, behind, fc.boolean(), (address, [open, shut], behind, twice) => {
    // where Korean is in the last name of an address, nobody can tell a word right behind it from more of that name; and a line between two slashes may end what one began
    fc.pre((!/^[가-힣]/.test(behind) || /[/=][!-~]*$/.test(address)) && !(open === "_" && address.includes("_")));
    const far = address.replace(/^www\./, "https://$&"), all = `See ${open}${address}${shut}${open.endsWith("_") && !/^(?: |[.,;!?]|$)/.test(behind) ? " " : ""}${behind}`;
    expect(leads(twice ? `${all} ${all}` : all)).toEqual(twice ? [far, far] : [far]);
    // one of mail may begin so as well
    expect(leads(`See www._me@${/a\.dev|[a-z\d]+\.[a-z]+/.exec(address)?.[0] ?? "a.dev"} there`)).toEqual([`mailto:www._me@${/a\.dev|[a-z\d]+\.[a-z]+/.exec(address)?.[0] ?? "a.dev"}`]);
  }), { examples: [["https://a.dev/three", ["{", "}"], "", false], ["https://ko.wikipedia.org/wiki/한국어/a", ["", ""], " 문서", false], ["HTTPS://A.DEV/two", ["[", "]"], "", false]] });
});

it("leads to the web from a page that is named without https://, and to a file from the name of one (commit e0217f06ca)", () => {
  const more = fc.array(fc.oneof(label, fc.constantFrom("guide.html", "a_b", "한글", "v1.2")), { maxLength: 3 }).map((parts) => parts.map((part) => `/${part}`).join(""));
  const page = fc.oneof(fc.tuple(site, fc.constantFrom("", ":8443"), more, fc.constantFrom("", "?a=1", "#so")).map((parts) => [`https://www.${parts.join("")}`, "https://"] as const),
    fc.tuple(site, more.filter(Boolean), fc.constantFrom("", ":8443")).map(([name, path, port]) => [`https://${name}${port}${path}`, "https://"] as const),
    fc.tuple(fc.constantFrom("localhost:3000", "localhost", "127.0.0.1:5173", "10.0.0.2:80", "192.168.0.7/x"), more).map(([name, path]) => [`http://${name}${path}`, "http://"] as const));
  const file = fc.oneof(fc.tuple(fc.constantFrom("", "./", "../", "/home/me/", "~/", "C:/"), fc.array(label, { maxLength: 2 }), label, fc.constantFrom(".ts", ".md", ".py", ".rs:12", ".html#so", "")).map(([root, folders, name, end]) => `${root}${folders.map((one) => `${one}/`).join("")}${name}${end}`), fc.constantFrom("README.md", "main.rs", "a.dev", "www.conf", "/srv/a.dev/x.html", "./a.com/x", "Ovis.app/Contents/Info.plist", "file:///home/me/a.md", "sandbox:/mnt/data/a.pdf", "#part", "mailto:me@a.dev"));
  const said = (target: string, how: string): string => how === "in it" ? `Read [the docs](${target}) and go.` : `Read [the docs][1] and go.\n\n[1]: ${target}`;
  fc.assert(fc.property(page, file, fc.constantFrom("in it", "below"), ([href, scheme], file, how) => {
    expect(leads(said(href.slice(scheme.length), how))).toEqual([href]);
    expect(leads(said(href, how))).toEqual([href]);
    expect(leads(said(file, how))).toEqual([file]);
  }), { examples: [[["https://www.example.com/guide", "https://"], "docs/a.md", "in it"]] });
});
