import { createHighlighter } from "@tanstack/highlight/core";
import { csharp } from "@tanstack/highlight/languages/csharp";
import { dart } from "@tanstack/highlight/languages/dart";
import { elixir } from "@tanstack/highlight/languages/elixir";
import { fsharp } from "@tanstack/highlight/languages/fsharp";
import { graphql } from "@tanstack/highlight/languages/graphql";
import { groovy } from "@tanstack/highlight/languages/groovy";
import { haskell } from "@tanstack/highlight/languages/haskell";
import { java } from "@tanstack/highlight/languages/java";
import { julia } from "@tanstack/highlight/languages/julia";
import { kotlin } from "@tanstack/highlight/languages/kotlin";
import { lua } from "@tanstack/highlight/languages/lua";
import { makefile } from "@tanstack/highlight/languages/makefile";
import { objectivec } from "@tanstack/highlight/languages/objectivec";
import { perl } from "@tanstack/highlight/languages/perl";
import { powershell } from "@tanstack/highlight/languages/powershell";
import { properties } from "@tanstack/highlight/languages/properties";
import { protobuf } from "@tanstack/highlight/languages/protobuf";
import { r } from "@tanstack/highlight/languages/r";
import { ruby } from "@tanstack/highlight/languages/ruby";
import { rust } from "@tanstack/highlight/languages/rust";
import { scala } from "@tanstack/highlight/languages/scala";
import { swift } from "@tanstack/highlight/languages/swift";

import type { MORE_LANGUAGES } from "./highlight.ts";
import { tokenizeRuns, type Runs } from "./highlightRuns.ts";

// Only the worker imports this module: `MORE_LANGUAGES` says why.
const grammars = { csharp, dart, elixir, fsharp, graphql, groovy, haskell, java, julia, kotlin, lua, makefile, objectivec, perl, powershell, properties, protobuf, r, ruby, rust, scala, swift } satisfies Record<keyof typeof MORE_LANGUAGES, unknown>;
const highlighter = createHighlighter({ languages: Object.values(grammars) });

export function highlightMoreRuns(source: string, language: string): Runs {
  return tokenizeRuns(highlighter, source, language);
}
