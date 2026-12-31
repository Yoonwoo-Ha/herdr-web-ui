import { expect, it } from "bun:test";
import type { Token, Tokens } from "marked";
import { partsOf, reader, tokensOf, wordsOf } from "./lexer.ts";

/** Each part by what stands in it, a part of HTML in brackets; those of blank lines alone are left out. */
const said = (text: string, size: number): string[] => { const tokens = reader.lexer(text); return partsOf(tokens, size).map(({ from, to, html }) => { const raw = tokens.slice(from, to).map(({ raw }) => raw.trim()).filter(Boolean).join(" "); return html ? `[${raw}]` : raw; }).filter(Boolean); };

it("draws a long text in parts, of which none ends within a tag that is closed further on", () => {
  // a blank line is a block too
  expect(said("a\n\nb\n\nc\n\nd", 4)).toEqual(["a b", "c d"]);
  expect(said('a\n\n<div align="center">\n\nb\n\n<p>\n\nc\n\n</p>\n\n</div>\n\nd', 2)).toEqual(["a", '[<div align="center"> b <p> c </p> </div>]', "d"]);
  // what needs no end, or has none, takes nothing along
  expect(said("<!-- <div> -->\n\na\n\n<br>\n\nb\n\n<div>\n\nc\n\n<b>d</b>", 2)).toEqual(["[<!-- <div> -->]", "a", "[<br>]", "b", "[<div>]", "c", "<b>d</b>"]);
  expect(said("</div>\n\na\n\n<div>\n\nb\n\n</div>", 2)).toEqual(["[</div>]", "a", "[<div> b </div>]"]);
  // an answer in a chat is one
  expect(said("a\n\n<div>\n\nb", Infinity)).toEqual(["[a <div> b]"]);
});

it("ends an address before a footnote that the text has, or that may still come while it grows", () => {
  const links = (text: string, grows?: boolean): string[] => { const all: string[] = []; void reader.walkTokens(tokensOf(text, grows), (token: Token) => { if (token.type === "link") all.push(String(token["href"])); }); return all; };
  // and nothing of that is left for a few words that are read by themselves after it
  const alone = (): unknown => (wordsOf("https://a.example/x[^1]")[0] as Token & { href: string }).href;
  links("https://a.example/x[^1]", true);
  expect(alone()).toBe("https://a.example/x[^1]");
  expect([links("https://a.example/x[^1]\n\n[^1]: Here"), links("https://a.example/x[^1]", true), links("https://a.example/x[^1]")]).toEqual([["https://a.example/x"], ["https://a.example/x"], ["https://a.example/x[^1]"]]);
  // a pattern in one is no footnote, though one stands behind it
  expect(links("https://a.example/?find=[^a-z]&g https://a.example/?find=[^a-z][^b] https://a.example/\n\n[^b]: There")).toEqual(["https://a.example/?find=[^a-z]&g", "https://a.example/?find=[^a-z]", "https://a.example/"]);
});

it("looks for the ends of a hundred thousand tags at once, and not anew for each", () => {
  const tokens = Array.from({ length: 200_000 }, (_, i) => i % 2 ? { type: "paragraph", raw: "a" } : { type: "html", raw: "<div>" });
  let looks = 0;
  const seen = new Proxy(tokens, { get: (all, at) => { if (typeof at === "string" && /^\d+$/.test(at)) looks += 1; return Reflect.get(all, at) as unknown; } });
  expect(partsOf(seen as never, 100)).toHaveLength(200_000);
  expect(looks).toBeLessThan(2_000_000);
});

it("leaves quotes and lists that stand too deep in each other as they were written, and reads what is around them", () => {
  const depth = (tokens: readonly Token[]): number => { let most = 0; const left = tokens.map((token): [Token, number] => [token, 0]); for (let next = left.pop(); next; next = left.pop()) { const [token, at] = next, { type, tokens = [], items = [] } = token as Token & { tokens?: Token[]; items?: Token[] }, now = at + Number(type === "blockquote" || type === "list"); most = Math.max(most, now); left.push(...[...tokens, ...items].map((one): [Token, number] => [one, now])); } return most; };
  for (const sign of [">", "- ", "1. ", "> - "]) {
    const text = `# Deep\n\n${sign.repeat(20_000)}at the bottom\n\nafter it`, tokens = tokensOf(text);
    expect([sign, depth(tokens), tokens.map(({ raw }) => raw).join(""), tokens.filter(({ type }) => type !== "space").map(({ type }) => type)]).toEqual([sign, 0, text, ["heading", "unread", "paragraph"]]);
    // the next text begins at the top again
    expect(depth(tokensOf(`${sign.repeat(20)}x`))).toBe(sign === "> - " ? 40 : 20);
    const most = sign.repeat(sign === "> - " ? 100 : 200);
    expect([depth(tokensOf(`${most}x`)), depth(tokensOf(`${most}> x`)), depth(tokensOf(`${most}- x`))]).toEqual([200, 0, 0]);
  }
});

it("keeps the code within a text in one block, though the backticks around both are as many", () => {
  const blocks = (text: string, grows = false): string[][] => tokensOf(text, grows).filter(({ type }) => type !== "space").map((token) => token.type === "code" ? ["code", String((token as Tokens.Code).lang ?? ""), (token as Tokens.Code).text] : [token.type]);
  const inner = "Do this\n\n```bash\nmake\n```\n\nMain result\n\n- one\n- two", whole = `Send it:\n\n\`\`\`text\n${inner}\n\`\`\`\n\nThat is **all**.`;
  expect(blocks(whole)).toEqual([["paragraph"], ["code", "text", inner], ["paragraph"]]);
  expect(tokensOf(whole).map(({ raw }) => raw).join("")).toBe(whole);
  expect(blocks(`${whole}\n\n${whole}`).filter(([type]) => type === "code")).toEqual([["code", "text", inner], ["code", "text", inner]]);
  // while it is written nothing of it jumps out
  expect(blocks(whole.slice(0, whole.indexOf("- two")), true).map(([type]) => type)).toEqual(["paragraph", "code"]);
  // where that would leave a block open, or its writer kept to the rules, they hold
  expect(blocks("```text\nBegin with\n```bash\n```\n\nand\n\n```js\nx\n```")).toEqual([["code", "text", "Begin with\n```bash"], ["paragraph"], ["code", "js", "x"]]);
  expect(blocks("```text\n```bash\n```\n\nand\n\n```\nx\n```")).toEqual([["code", "text", "```bash"], ["paragraph"], ["code", "", "x"]]);
  expect(blocks(`\`\`\`\`text\n${inner}\n\`\`\`\`\n\nEnd`)).toEqual([["code", "text", inner], ["paragraph"]]);
  expect(blocks("```js\na\n```\n\n```bash\nb\n```")).toEqual([["code", "js", "a"], ["code", "bash", "b"]]);
  const longer = "`````text\n````text\nAn example:\n```bash\necho hi\n````\n\nAfter it.\n`````";
  expect(blocks(longer, true)).toEqual([["code", "text", longer.slice(longer.indexOf("\n") + 1, -6)]]);
  // also with more behind it than anybody writes
  expect(blocks(`${whole}\n\n${"More.\n\n".repeat(10_000)}`)[1]).toEqual(["code", "text", inner]);
});
