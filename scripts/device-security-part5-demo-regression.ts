import { runScriptPart } from "./script-parts.ts";

await runScriptPart(5, 5, () => import("./device-security-demo-regression.ts"));
