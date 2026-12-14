import { runScriptPart } from "./script-parts.ts";

await runScriptPart(3, 4, () => import("./chat-virtual-browser-qa.ts"));
