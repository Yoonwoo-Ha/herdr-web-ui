import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 4, () => import("./chat-virtual-browser-qa.ts"));
