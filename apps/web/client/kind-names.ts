/** The kinds of files, by their signs (kinds/): the ends of their names, or whole ones, and behind the bar what people call the language of a piece of code. */
export const KINDS = {
  markdown: "md mdx|markdown", typescript: "ts mts cts|typescript", react: "tsx jsx", javascript: "js mjs cjs|javascript", json: "json jsonc json5 jsonl", python: "py pyi pyw|python", go: "go|golang", rust: "rs|rust",
  bash: "sh bash zsh fish|shell console shellscript", css: "css less", sass: "scss sass", html: "html htm xhtml", yml: "yml yaml", svg: "svg", image: "png jpg jpeg gif webp avif bmp ico icns tif tiff heic", video: "mp4 webm mov mkv avi", pdf: "pdf",
  table: "csv tsv xls xlsx ods", database: "sql sqlite sqlite3 db", zip: "zip tar gz tgz bz2 xz 7z rar jar zst", font: "ttf otf woff woff2 eot", diff: "diff patch", docker: "dockerfile containerfile dockerignore|docker", git: "gitignore gitattributes gitmodules",
  npm: "package.json package-lock.json npmrc", c: "c h", cpp: "cpp cc cxx hpp hh|c++", csharp: "cs|csharp", ruby: "rb gemfile rakefile gemspec|ruby", swift: "swift", kotlin: "kt kts|kotlin", elixir: "ex exs|elixir", zig: "zig", vue: "vue", svelte: "svelte",
  graphql: "graphql gql", terraform: "tf tfvars tfstate hcl|terraform", wasm: "wasm wat", text: "txt log rst toml ini cfg conf lock|text plaintext env editorconfig license changelog",
};
/** The ends of files that have only the plain sign, but for those that are as often a word of a program: `items.map`, `div.class`. */
const OTHERS = "java gradle groovy scala sbt clj lua pl pm php jl hs ml erl dart nim nix vb asm ps1 bat cmd cmake mk bazel proto thrift prisma astro ejs erb haml slim hbs pug tex bib adoc srt vtt mp3 wav m4a ogg flac aac doc docx ppt pptx odt epub rtf psd sketch fig dmg pkg deb rpm apk aab ipa exe msi iso dat parquet ipynb plist xcconfig pbxproj entitlements storyboard xib pem crt cer snap tmpl tpl j2 jinja xml xsd xsl har ics eml " +
  "csproj vbproj fsproj sln sol gd pyx coffee styl glsl wgsl ndjson geojson webmanifest mdc mmd drawio excalidraw glb gltf stl pkl npy npz onnx gguf safetensors ckpt lockb bak";
/** What the names of files end with. */
export const ENDS: ReadonlySet<string> = new Set([...Object.values(KINDS).map((names) => names.split("|")[0]!), OTHERS].join(" ").split(" "));
/** Files that have a name and no end, or one that says nothing. */
export const NAMES = "(?:Docker|Container)file(?:\\.[a-z\\d]+)?|(?:Make|Just|Proc|Gem|Rake|Brew|Vagrant|Jenkins|Caddy)file|LICENSE|NOTICE|CODEOWNERS|go\\.(?:mod|sum|work)|config\\.ru|[A-Z][A-Za-z\\d+]+\\.mm?|[\\w.-]+\\.(?:R|Rmd)" +
  "|\\.(?:env(?:\\.[a-z\\d]+)*|envrc|(?:git|docker|npm|prettier|eslint)ignore|git(?:attributes|modules|keep)|editorconfig|(?:npm|nvm|prettier|eslint|babel|bash|zsh|vim|curl)rc(?:\\.(?:json|c?js|ya?ml))?|zshenv|z?profile|bash_profile|(?:mcp|claude)\\.json|[a-z\\d-]+\\.ya?ml)";
