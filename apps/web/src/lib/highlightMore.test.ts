import { getFiletypeFromFileName } from "@pierre/diffs";
import { describe, expect, it } from "bun:test";
import { canHighlight, languageForFence, languageForPath, linesFromRuns, MORE_LANGUAGES, plainLines, type SyntaxRole } from "./highlight.ts";
import { highlightMoreRuns } from "./highlightMore.ts";
import { highlightedFrom, highlightKnown, highlightOffThread } from "./highlightOffThread.ts";

type Language = keyof typeof MORE_LANGUAGES;

/** Each text ends in a line that a quote or a comment read wrongly before it would take in; `roles` are its tokens. */
const SAMPLES: Record<Language, { code: string; roles: Record<string, SyntaxRole> }> = {
  csharp: { code: String.raw`#region it's
var c = '"'; var v = @"c:\dir\"; var i = $"a {x["k"]} b"; var r = """raw "q" // no"""; // it's
public record P(int X); // end`, roles: { public: "keyword", record: "keyword", int: "type", "// end": "comment" } },
  dart: { code: String.raw`var s = 'a ${"$"}{b['in']} c'; var r = r'raw\'; /* it's */
late final int? y; // end`, roles: { late: "keyword", final: "keyword", int: "type", "// end": "comment" } },
  elixir: { code: String.raw`x = ~r/ab"c/; y = ~s(it's "q"); c = ?"; "a #{b["in"]} c" # it's
def a?(b), do: nil # end`, roles: { '~r/ab"c/': "string", '~s(it\'s "q")': "string", '?"': "string", "# it's": "comment", def: "keyword", nil: "keyword", "# end": "comment" } },
  fsharp: { code: String.raw`let c = '"' (* it's *)
let f (x: 'a) = @"c:\" + """raw "q" // no""" // end`, roles: { let: "keyword", '@"c:\\"': "string", '"""raw "q" // no"""': "string", "// end": "comment" } },
  graphql: { code: `"""doc "q" it's # no"""
type A { b(c: Int = 1): String } # end`, roles: { type: "keyword", "1": "number", "# end": "comment" } },
  groovy: { code: `// it's
def g = "a ${"$"}{b} c" + 'it"s'
return true // end`, roles: { "'it\"s'": "string", return: "keyword", true: "keyword", "// end": "comment" } },
  haskell: { code: String.raw`{- a {- nested -} it's -}
f x' = x' ++ ['"', '\'']
data P = P deriving Show -- end`, roles: { data: "keyword", deriving: "keyword", "-- end": "comment" } },
  java: { code: String.raw`char c = '"'; String t = """
  text "quoted" // no
  """; // it's
public final int x = 1; // end`, roles: { public: "keyword", int: "type", "1": "number", "// end": "comment" } },
  julia: { code: `c = '"'; t = A' * B'; m = """multi "q" # no""" #= it's =#
function f() end # end`, roles: { function: "keyword", f: "function", "# end": "comment" } },
  kotlin: { code: `val c = '"'; val r = """raw "q" // no"""; val s = "a ${"$"}{b.map { "in" }} c" // it's
fun f(): Int = 1 // end`, roles: { fun: "keyword", f: "function", Int: "type", "// end": "comment" } },
  lua: { code: `local s = [[long "q" -- no]] --[[ block
it's ]]
local x = nil -- end`, roles: { local: "keyword", nil: "keyword", "-- end": "comment" } },
  makefile: { code: `# it's
all: a
	@echo "don't" && echo it's $@
ifeq (a,b) # end`, roles: { all: "function", "$@": "variable", ifeq: "keyword", "# end": "comment" } },
  objectivec: { code: String.raw`#pragma mark - it's
char c = '"'; NSString *s = @"it's"; /* it's */
@interface A @end // end`, roles: { "@interface": "keyword", "// end": "comment" } },
  perl: { code: `my $r = $x =~ m/ab"c#d/; $y =~ s/'/"/g; my $h = q{it's};
print <<"EOT";
heredoc "it's # no
EOT
return 1; # end`, roles: { return: "keyword", "1": "number", "# end": "comment" } },
  powershell: { code: `$s = "a $($b["in"]) \`" d"; $h = @"
here "q" # no
"@ <# it's #>
if ($x) { Get-Item 1 } # end`, roles: { if: "keyword", "Get-Item": "function", "1": "number", "# end": "comment" } },
  properties: { code: `# it's "a
a.b=it's "q
# end`, roles: { "a.b": "variable", "it's \"q": "string", "# end": "comment" } },
  protobuf: { code: `// it's "a
message A { repeated string b = 1; } // end`, roles: { "message": "keyword", string: "type", "1": "number", "// end": "comment" } },
  r: { code: `#' it's
x <- c("it's", 'q"q')
f <- function(a) TRUE # end`, roles: { function: "keyword", TRUE: "keyword", "# end": "comment" } },
  ruby: { code: `r = /ab"c#d/i; q = %q(it's); s = "a #{b["in"]} c" # it's
t = <<~EOS
  heredoc "it's # no
EOS
def a? = x / 2 # end`, roles: { def: "keyword", "2": "number", "# end": "comment" } },
  rust: { code: String.raw`let c = '"'; let r = r#"raw "q" // no"#; 'outer: loop { /* a /* nested */ it's */ }
fn a<'a>(x: &'a str) { println!("it's"); } // end`, roles: { fn: "keyword", str: "type", '"it\'s"': "string", "// end": "comment" } },
  scala: { code: String.raw`val c = '"'; val d = '\''; val m = """raw "q" // no"""; /* a /* nested */ it's */
case class A(x: Int) // end`, roles: { "case": "keyword", "class": "keyword", "// end": "comment" } },
  swift: { code: String.raw`let s = "a \(b("in")) c"; let r = #"raw "q" // no"# // it's
func f() -> Int { nil } // end`, roles: { func: "keyword", f: "function", Int: "type", "// end": "comment" } },
};

const tokens = (code: string, language: string) => linesFromRuns(code, highlightMoreRuns(code, language));

describe("highlightMoreRuns", () => {
  it.each(Object.entries(SAMPLES))("colours %s, its last line too", (language, { code, roles }) => {
    const lines = tokens(code, language);
    expect(lines.map((line) => line.map((token) => token.text).join("")).join("\n")).toBe(code);
    const last = [...lines.at(-1)!, ...lines.flat()];
    expect(Object.fromEntries(Object.keys(roles).map((text) => [text, last.find((token) => token.text === text)?.role ?? null]))).toEqual(roles);
  });
  it("knows every language by its own name and by each of its words", () => {
    for (const [language, words] of Object.entries(MORE_LANGUAGES)) {
      expect(canHighlight(language)).toBe(true);
      for (const word of [language, ...words]) expect(languageForFence(word)).toBe(language);
    }
  });
});

// their own grammars take the // of an address for a comment and leave numbers with a unit plain
it("leaves SCSS, Less and INI to the near grammars", () => {
  const roles = (path: string, code: string) => Object.fromEntries((highlightKnown(code, languageForPath(path)!)?.lines ?? []).flat().map((token) => [token.text.trim(), token.role]));
  for (const path of ["a.scss", "a.less"]) {
    expect(roles(path, "a:hover { background: url(https://a.b/c.png) 0 8px; }")).toMatchObject({ "a:hover": "type", url: "function", "8px": "number" });
  }
  for (const path of ["a.ini", "a.cfg"]) expect(roles(path, 'a = 1 # the "b\nc = true')).toMatchObject({ '# the "b': "comment", c: "variable", true: "keyword" });
});

describe("the worker of these languages", () => {
  it("leaves the code plain when it does not load, and asks again the next time", async () => {
    const { Worker } = globalThis;
    const code = "fn main() {} // offline";
    globalThis.Worker = class {
      onerror: (() => void) | null = null;
      postMessage() { queueMicrotask(() => this.onerror?.()); }
      terminate() {}
    } as unknown as typeof Worker;
    try {
      for (const source of [code, code.repeat(200)]) expect(highlightedFrom(source, await highlightOffThread(source, "rust").promise)).toEqual({ lines: plainLines(source), tooLong: false });
    } finally { globalThis.Worker = Worker; }
    expect(highlightKnown(code, "rust")).toBeNull();
    expect(await highlightOffThread(code, "rust").promise).toEqual(tokens(code, "rust"));
  });
  it("colours a short text too, which the page itself never does", async () => {
    const code = "fn main() {} // short";
    expect(highlightKnown(code, "rust")).toBeNull();
    expect(await highlightOffThread(code, "rust").promise).toEqual(tokens(code, "rust"));
    expect(highlightKnown(code, "rust")?.lines).toEqual(tokens(code, "rust"));
  });
});

// The build hands a regular expression the browser may not parse to `RegExp`, which throws there (#2534).
it("knows none of them on a browser that cannot look behind", () => {
  const script = `
    globalThis.RegExp = new Proxy(RegExp, { construct(target, args, self) {
      if (/\\(\\?<[=!]/.test(String(args[0]))) throw new SyntaxError("invalid group specifier name");
      return Reflect.construct(target, args, self);
    } });
    const { canHighlight, languageForPath } = await import(${JSON.stringify(new URL("./highlight.ts", import.meta.url).href)});
    console.log(JSON.stringify([canHighlight("rust"), ...["a.rs", "Makefile", "a.ts"].map(languageForPath)]));`;
  const run = Bun.spawnSync([process.execPath, "-e", script]);
  expect(run.stderr.toString()).toBe("");
  expect(JSON.parse(run.stdout.toString())).toEqual([false, null, null, "ts"]);
});

it("gives the renderer of long files and changes the language of each file name", async () => {
  await import("./sourceTheme.ts");
  const names = "cs csx dart ex exs fs fsx fsi graphql gql graphqls groovy gradle hs java jl kt kts lua luau mk mak make m mm pl pm ps1 psm1 psd1 properties proto r rb rake gemspec podspec rs scala sc sbt swift"
    .split(" ").map((extension) => `a.${extension}`).concat("Makefile", "GNUmakefile", "gnumakefile", "Gemfile", "Rakefile", "Podfile", "podfile", "Jenkinsfile", "jenkinsfile");
  expect(names.filter((name) => !canHighlight(languageForPath(name)) || (getFiletypeFromFileName(name) ?? "text") === "text")).toEqual([]);
});
