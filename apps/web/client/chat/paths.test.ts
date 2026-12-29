import { expect, it } from "bun:test";
import { isFolder, isLined, isPath, isSure, nameFrom, pathsIn, sharedEnds } from "./paths.ts";

const paths = (text: string): string[] => pathsIn(text).flatMap((part) => typeof part === "string" ? [] : [part.path]);
const each = (is: (code: string) => boolean, right: string[], wrong: string[]): void => {
  for (const code of right) expect([code, is(code)]).toEqual([code, true]);
  for (const code of wrong) expect([code, is(code)]).toEqual([code, false]);
};

it("finds the files a text names, up to the word that is written onto them, and nothing else", () => {
  expect(pathsIn("see apps/web/src/app.ts:12:8.")).toEqual(["see ", { path: "apps/web/src/app.ts:12:8" }, "."]);
  expect(paths("Saved to docs/shots/demo-mobile.mp4 and ~/out/shot.png, see /tmp/run.log, a/b.ts#L12-L18 and a/b.ts:3-9.")).toEqual(["docs/shots/demo-mobile.mp4", "~/out/shot.png", "/tmp/run.log", "a/b.ts#L12-L18", "a/b.ts:3-9"]);
  expect(paths("docs/a.md를 열고 파일apps/web/src/앱.ts에서 확인, ~/사진/화면.png")).toEqual(["docs/a.md", "apps/web/src/앱.ts", "~/사진/화면.png"]);
  expect(paths("修改了apps/web/src/a.ts和docs/b.md")).toEqual(["apps/web/src/a.ts", "docs/b.md"]);
  // a letter of two units, and one whose mark stands behind it
  expect(paths("𠮷野家 docs/𠮷野家.md and src/cafe\u0301.ts")).toEqual(["docs/𠮷野家.md", "src/cafe\u0301.ts"]);
  expect(paths("backend/go.mod, docker/Dockerfile, config/.env.local, ~/.zshrc, src/MyApp.csproj, x/y/z.rare.")).toEqual(["backend/go.mod", "docker/Dockerfile", "config/.env.local", "~/.zshrc", "src/MyApp.csproj", "x/y/z.rare"]);
  expect(paths("/tmp/a.length, a/b.length:3, conf.d/a.conf, socket.x/index.js, .github/a.yml, node_modules/highlight.js/lib/core.js, Ovis.app/Contents/Info.plist")).toEqual(["/tmp/a.length", "a/b.length:3", "conf.d/a.conf", "socket.x/index.js", ".github/a.yml", "node_modules/highlight.js/lib/core.js", "Ovis.app/Contents/Info.plist"]);
  // what looks like one loses its beginning, so it has to be one
  expect(paths("and/or, e.g. v1.2.3, 1.0/2.5, TCP/IP. Ask him/her.Then go on, yes/no.Go. a/b.length, him/her.C")).toEqual([]);
  expect(paths("Vue.js/React.js, a TypeScript/Node.js backend, vercel/next.js, chartjs/Chart.js#12")).toEqual([]);
  expect(paths("example.com/a.html, docs.rs/x/a.html, 10.0.0.5/a.json, localhost:3000/x/a.html, GET /api/users.json, POST /users/all.json")).toEqual([]);
});

it("finds a file without a folder in a sentence where its end is no word", () => {
  expect(paths("README.md를 고쳤고 (style.css) paths.ts:12, main.rs and a.test.tsx.")).toEqual(["README.md", "style.css", "paths.ts:12", "main.rs", "a.test.tsx"]);
  expect(paths("Node.js, ovis.sh, docs.rs, console.log, res.json, joe@example.md, *.md, **/*.test.ts, a.md.bak, 3.md")).toEqual([]);
});

it("takes the part of a path that the address of a page fills in, and no rest of one that a program or a pattern does", () => {
  const all = ["src/app/[locale]/about/page.tsx", "app/(auth)/login/page.tsx", "app/blog/[...slug]/page.tsx", "app/[[...all]]/page.tsx", "routes/$user/posts.$id.tsx", "src/routes/(app)/+page.svelte"];
  expect(paths(all.join(", "))).toEqual(all);
  for (const code of all) expect([code, isPath(code)]).toEqual([code, true]);
  expect(paths("$HOME/x/a.json ${DIR}/x/a.json %DIR%/x/a.json $(pwd)/x/a.ts src/{a,b}/x/a.ts packages/*/src/a.ts <name>/src/a.ts \"src\"/x/a.ts f(x)/g.h -Isrc/a.h")).toEqual([]);
  expect(paths("(/tmp/x/a.ts) \"/tmp/x/b.ts\" 2>/tmp/x/c.log origin/main:docs/d.md")).toEqual(["/tmp/x/a.ts", "/tmp/x/b.ts", "/tmp/x/c.log", "docs/d.md"]);
  // of `**src**/a.ts` the beginning is strong words
  expect(pathsIn("/a.ts and docs/b.md", true)).toEqual(["/a.ts and ", { path: "docs/b.md" }]);
});

it("knows the lines of a name in a path from those that make a word strong", () => {
  /** What is left of a text where the lines that it does not know are taken away. */
  const kept = (text: string): string => text.replace(/__(\w+?)__(?!\w)/g, (all, word: string, at: number) => isLined(text.slice(0, at), text.slice(at)) ? all : word);
  for (const text of ["src/__tests__/cart.test.ts:42", "src/__tests__", "(src/__tests__), web/__mocks__.", "src/__tests__를", "pkg/__init__.py", "__init__.py.", "__tests__/", "__tests__/helpers", "src/__tests__/__snapshots__", "__tests__/__snapshots__/a.snap", "app/(auth)/__tests__/page.tsx", "문서/__tests__", "./__tests__", "C:\\src\\__tests__\\a.ts", "https://docs.python.org/3/library/__main__.html"]) expect(kept(text)).toBe(text);
  for (const [text, is] of [["__Yes__/__No__", "Yes/No"], ["__all__ of it", "all of it"], ["__Then__.so", "Then.so"], ["**src**/a.ts, __all__", "**src**/a.ts, all"], ["obj.__class__", "obj.class"], ["/ __all__", "/ all"], ["__one__, __two__.", "one, two."]] as const) expect(kept(text)).toBe(is);
  // where the first line is read already the rest still belongs to it
  expect([isLined("src/_", "_tests__/a.ts"), isLined("pkg/_", "_init__.py"), isLined("_", "_all__ of it")]).toEqual([true, true, false]);
});

it("knows a file in code by its look", () => {
  each(isPath, ["README.md", "a/b.ts#L3", "/tmp/a.log", "main.c", "tool.ts", "~/My Docs/notes v2.md:3", "docs/화면 캡처.png", "C:\\repo\\a.ts", "C:/repo/a.ts", "C:\\repo/src/a.ts", "..\\a\\b.ts", "Main.java", "a/b.length", "user.name:3", "go.mod", ".env", "Makefile", "analysis.R", "IMG_1.JPG", "bun.lock", "[id].tsx", "@/lib/utils.ts"],
    ["bun test", "1.2.3", "a/b", "foo()", "process.env", "Math.random", "bun scripts/check.ts", "a.ts b.ts", "my notes.md", "user.name", "items.map", "Math.log", "Node.js", "vercel/next.js", "example.com/a.html", "/api/users.json", ".d.ts", "$HOME/a/b.json"]);
  // words of a program with the end of a file
  each(isPath, [], ["res.json", "self.db", "this.state.db", "np.log", "threading.Lock", "ContentType.JSON", "@mock.patch", "unittest.mock.patch"]);
  // a command begins with the path of its program
  each(isPath, [], ["vendor/bin/phpunit tests/FooTest.php", ".venv/bin/python -m pytest tests/test_a.py", "/usr/bin/env python3 a.py", "./gradlew test/a.kt", "node_modules/.bin/tsc -p tsconfig.json"]);
});

it("shortens only what is surely a file", () => {
  each(isSure, ["a/b.ts", "x/b.length:3", "docker/Dockerfile", "~/.zshrc"], ["a/b.length", "/tmp/a.length", "~/My Docs/a.md", "scripts/run a.sh"]);
});

it("takes no time over what is none", () => {
  const start = performance.now();
  for (const piece of ["+", "+/", "a/", "a.", "a b ", "/a ", "[a]/", "(a)/", "$a/", "[a", "[[a]]", "a.ts ", "a.ts", "a -", "index."]) { const line = piece.repeat(48_000 / piece.length); pathsIn(`${line}/.`); isPath(line); isPath(`/${line}`); isFolder(line); isFolder(`${line}/`); nameFrom(line, sharedEnds([line])); }
  expect(performance.now() - start).toBeLessThan(1_000);
});

it("begins a path of Windows at its drive", () => {
  expect(pathsIn("See C:/repo/a.ts and https://a.example/b.ts")).toEqual(["See ", { path: "C:/repo/a.ts" }, " and https://a.example/b.ts"]);
});

it("knows a folder in code by the slash at its end, and not the address of a page", () => {
  each(isFolder, ["apps/web/client/", "src/", "~/shots/", "../docs/", "src/app/[locale]/", "@types/"], ["/api/v1/", "api/v1/users/", "src", "a b/", "1/2/", "https://a.example/", "example.com/docs/", "//", "s/foo/bar/"]);
});

it("shows a file by its name, with as much of the folder as tells it from another of that name", () => {
  const names = (paths: string[], whole = false): string[] => { const shared = sharedEnds(paths, whole); return paths.map((path) => path.slice(nameFrom(path, shared))); };
  expect(names(["docs/plan.md", "/home/me/a.ts:12", "./b.ts#L3", "d.ts", "apps/web/client/", "C:\\repo\\e.ts"])).toEqual(["plan.md", "a.ts:12", "b.ts#L3", "d.ts", "client/", "e.ts"]);
  expect(names(["src/api/view.ts:3", "src/web/view.ts", "view.ts", "plan.md"])).toEqual(["api/view.ts:3", "web/view.ts", "view.ts", "plan.md"]);
  // only a folder further up is another
  expect(names(["one/src/a.ts", "two/src/a.ts"])).toEqual(["one/src/a.ts", "two/src/a.ts"]);
  // the same file, once written short
  expect(names(["/home/me/shop/src/a.ts", "src/a.ts", "a.ts"])).toEqual(["a.ts", "a.ts", "a.ts"]);
  // but most folders have one of these, and of whole paths each is a file of its own
  expect(names(["package.json", "apps/web/package.json", "src/index.ts", "packages/app/src/index.ts"])).toEqual(["package.json", "web/package.json", "src/index.ts", "app/src/index.ts"]);
  expect(names(["a.ts", "src/a.ts", "web/b.ts", "apps/web/b.ts"], true)).toEqual(["a.ts", "src/a.ts", "web/b.ts", "apps/web/b.ts"]);
  // the address of a page keeps the slash that makes it one
  expect(names(["/index.html", "/tmp/a.html"])).toEqual(["/index.html", "a.html"]);
});
