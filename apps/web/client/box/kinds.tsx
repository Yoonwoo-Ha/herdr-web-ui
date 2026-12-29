import { File, FileArchive, FileAudio, FileCode, FileCog, FileDiff, FileDigit, FileImage, FileJson, FileKey, FileLock, FileSpreadsheet, FileTerminal, FileText, FileType, FileVideo, type LucideIcon } from "lucide-react";

/** What a file is by its ending, and by its whole name where that tells more. */
const KINDS: readonly (readonly [sign: LucideIcon, endings: string, names?: string])[] = [
  [FileCode, "ts tsx mts cts js jsx mjs cjs vue svelte astro py pyi rb rs go java kt kts swift c h cc cpp cxx hpp hh m mm cs php lua dart scala ex exs erl hs zig r pl pm clj cljs elm ml mli fs nim cr jl sol sql html htm xhtml xml css scss sass less styl graphql gql proto"],
  [FileJson, "json jsonc json5 geojson webmanifest"],
  [FileCog, "yaml yml toml ini cfg conf env properties plist editorconfig", "dockerfile containerfile makefile gnumakefile cmakelists.txt justfile procfile .gitignore .gitattributes .gitmodules .dockerignore .npmignore .editorconfig .npmrc .nvmrc .prettierrc .eslintrc .babelrc .prettierignore"],
  [FileText, "md markdown mdx mkd txt text rst adoc asciidoc org log pdf doc docx rtf odt", "readme license licence copying changelog notice authors contributing"],
  [FileImage, "png jpg jpeg gif webp svg bmp ico icns avif heic heif tif tiff psd"],
  [FileVideo, "mp4 m4v mov webm mkv avi wmv flv mpg mpeg"],
  [FileAudio, "mp3 wav ogg oga opus flac m4a aac wma aiff aif mid midi"],
  [FileArchive, "zip tar gz tgz bz2 tbz xz txz zst 7z rar jar war dmg pkg deb rpm iso apk"],
  [FileTerminal, "sh bash zsh fish ksh bat cmd ps1 psm1 psd1 nu", ".bashrc .zshrc .profile .bash_profile .zprofile .bash_aliases"],
  [FileLock, "lock lockb", "package-lock.json npm-shrinkwrap.json pnpm-lock.yaml go.sum"],
  [FileDiff, "diff patch"],
  [FileType, "ttf otf woff woff2 eot"],
  [FileKey, "pem key crt cer der p12 pfx pub asc gpg keystore jks"],
  [FileDigit, "exe dll so dylib o a lib obj class pyc pyo wasm bin node"],
  [FileSpreadsheet, "csv tsv xls xlsx ods numbers"],
];
const by = (which: 1 | 2): ReadonlyMap<string, LucideIcon> => new Map(KINDS.flatMap((kind) => (kind[which] ?? "").split(" ").map((word) => [word, kind[0]] as const)));
const ENDINGS = by(1), NAMES = by(2);
/** The sign of the file with that name. */
export function signOfFile(named: string): LucideIcon {
  const name = named.toLowerCase(), dot = name.lastIndexOf(".");
  return NAMES.get(name) ?? (/^(?:\.env(?:\.|$)|dockerfile\.)|\.dockerfile$/.test(name) ? FileCog : dot > 0 ? ENDINGS.get(name.slice(dot + 1)) : undefined) ?? File;
}
export function FileSign({ name }: { name: string }) {
  const Sign = signOfFile(name);
  return <Sign size={16} aria-hidden className="flex-none text-dim" />;
}
