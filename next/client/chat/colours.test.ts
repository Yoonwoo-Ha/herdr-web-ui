import { expect, it } from "bun:test";
import { coloured, hasColours } from "./colours.ts";

it("colours each language by the names people give it and by the ends of its files", async () => {
  for (const [names, code, word] of [
    ["csharp c# cs csx", "// one\npublic class Shop { }", "public"], ["php phtml", "<h1>Shop</h1>\n<?php foreach ($all as $one) { }", "foreach"], ["ruby rb rake gemspec podspec ru gemfile rakefile podfile", "# one\ndef shop\nend", "def"],
    ["scala sc sbt", "// one\nobject Shop { }", "object"], ["dart", "// one\nfinal shop = 1;", "final"], ["groovy gradle jenkinsfile", "// one\ndef shop = 1", "def"], ["powershell pwsh ps1 psm1 psd1", "# one\nif ($shop) { }", "if"],
  ] as const) for (const name of names.split(" ")) {
    const tokens = await coloured(code, name);
    expect([name, tokens?.find(({ text }) => text === word)?.type, tokens?.map(({ text }) => text).join("")]).toEqual([name, "kwd", code]);
  }
  expect(await coloured("<style>a { color: red }</style><script>const a = 1;</script><?php echo 1;", "php")).toContainEqual({ text: "const", type: "kwd" });
});

it("tells a language that has colours from one that nobody knows, also where a text begins with nothing", async () => {
  const code = `${" \n".repeat(20_000)}${"const a = 1;\n".repeat(6_000)}`;
  expect(await Promise.all(["ts", "txt", "nothing-like-it"].map((name) => hasColours(code, name)))).toEqual([true, false, false]);
});
