import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 5, () => import("./device-security-demo-regression.ts"));
