import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 2, () => import("./chat-tool-paths-demo-regression.ts"));
