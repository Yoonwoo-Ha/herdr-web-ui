import { expect, it } from "bun:test";
import { fence } from "./fence.ts";

it("tells the language of a piece of code and the file it is of, and loses nothing that is written there", () => {
  const read = (said: string): string => { const { language, title } = fence(said); return title === undefined ? language : `${language} | ${title}`; };
  const all = {
    "": "", ts: "ts", "C++": "c++", "js{1,3-4}": "js", 'TS title="a b.ts"': "ts | a b.ts", "title=x.py": " | x.py", "java Example": "java | Example", 'js {1} filename="a.js"': "js | a.js",
    // the file in the place of the language, as agents write it now and then
    "src/app/page.tsx": "tsx | src/app/page.tsx", "package.json": "json | package.json", ".env": "env | .env", "src/a.ts:12": "ts | src/a.ts:12", "src/a.ts{3}": "ts | src/a.ts", "src/a.ts lines 10-20": "ts | src/a.ts lines 10-20",
    "C:\\work\\a.ts": "ts | C:\\work\\a.ts", 'src/a.ts title="b.ts"': "ts | b.ts", "ts:src/a.ts": "ts | src/a.ts",
  };
  expect(Object.fromEntries(Object.keys(all).map((said) => [said, read(said)]))).toEqual(all);
});
