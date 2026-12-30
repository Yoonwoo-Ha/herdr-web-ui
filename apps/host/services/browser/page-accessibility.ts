import { accessiblePage, type AccessiblePage } from "../../../../packages/browser/accessibility.ts";
import { axElementScript, WORLD } from "../../../../packages/browser/page-scripts.ts";

type Call = (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** In My Chrome the gate already stripped field data before the reply crossed the bridge. */
export async function readAccessibility(call: Call): Promise<AccessiblePage> {
  const result = await call("Accessibility.getFullAXTree", {});
  return "nodes" in result ? accessiblePage(result) : result as unknown as AccessiblePage;
}

/** Resolve only the requested node, in the same isolated world as DOM refs. A replacement
 * at the same coordinates or with the same selector must never inherit the old ref. */
export async function onAccessibleNode(call: Call, frameId: string, node: number, value: string | null, check: () => void): Promise<unknown> {
  const { executionContextId } = await call("Page.createIsolatedWorld", { frameId, worldName: WORLD });
  check();
  const resolved = await call("DOM.resolveNode", { backendNodeId: node, executionContextId }).catch(() => undefined);
  const objectId = (resolved?.["object"] as { objectId?: string } | undefined)?.objectId;
  if (!objectId) return { error: "stale" };
  try {
    check();
    const answer = await call("Runtime.callFunctionOn", { objectId, functionDeclaration: axElementScript(value), returnByValue: true });
    if (answer["exceptionDetails"] !== undefined) throw new Error("the page's script failed");
    return (answer["result"] as { value?: unknown }).value;
  } finally {
    void call("Runtime.releaseObject", { objectId }).catch(() => undefined);
  }
}
