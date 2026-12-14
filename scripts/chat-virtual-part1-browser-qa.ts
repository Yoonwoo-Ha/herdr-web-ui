import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 4, () => import("./chat-virtual-browser-qa.ts"));
