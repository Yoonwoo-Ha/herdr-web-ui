import { runScriptPart } from "./script-parts.ts";

await runScriptPart(4, 4, () => import("./repo-diff-browser-qa.ts"));
