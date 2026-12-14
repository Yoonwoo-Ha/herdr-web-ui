import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 4, () => import("./repo-diff-browser-qa.ts"));
