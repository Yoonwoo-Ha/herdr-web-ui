import { runScriptPart } from "./script-parts.ts";

await runScriptPart(3, 4, () => import("./repo-diff-browser-qa.ts"));
