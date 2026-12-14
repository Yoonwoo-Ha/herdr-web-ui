import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 4, () => import("./repo-diff-browser-qa.ts"));
