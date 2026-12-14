import { runScriptPart } from "./script-parts.ts";

await runScriptPart(4, 4, () => import("./chat-virtual-browser-qa.ts"));
