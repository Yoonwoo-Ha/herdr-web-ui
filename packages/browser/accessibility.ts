import { MAX_READ_ELEMENTS, MAX_READ_TEXT } from "../protocol/browser-control.ts";

interface AXNode {
  readonly nodeId: string;
  readonly childIds?: readonly string[];
  readonly backendDOMNodeId?: number;
  readonly ignored?: boolean;
  readonly role?: { value: string };
  readonly name?: { value: string };
  readonly properties?: readonly { name: string; value: { value?: unknown } }[];
}

export interface AccessiblePage {
  readonly snapshot: string;
  /** Backend ids by ref number, kept by the host for one document only. */
  readonly nodesByRef: readonly number[];
  readonly cut: boolean;
}

const CONTROLS = new Set(["button", "link", "checkbox", "radio", "switch", "textbox", "searchbox", "combobox", "listbox", "option", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "treeitem", "slider", "spinbutton", "DisclosureTriangle"]);
const STATES = new Set(["checked", "expanded", "selected", "disabled", "required", "level", "pressed", "focused"]);

/** Compact the full main-frame AX tree before it leaves Chrome's gate. Never copy values,
 * descriptions, relations, raw attributes, or the text nodes under editable controls. */
export function accessiblePage(result: Record<string, unknown>): AccessiblePage {
  const nodes = (Array.isArray(result["nodes"]) ? result["nodes"] : []) as AXNode[], byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const next: [string, number][] = nodes.length ? [[nodes[0]!.nodeId, 0]] : [];
  const nodesByRef: number[] = [], seen = new Set<string>();
  let snapshot = "", cut = false;
  while (next.length) {
    const [id, depth] = next.pop()!, node = byId.get(id);
    if (!node || seen.has(id)) continue;
    seen.add(id);
    const role = node.role?.value ?? "", properties = node.properties ?? [];
    const editable = role === "textbox" || role === "searchbox" || role === "spinbutton" || properties.some((field) => field.name === "editable" && field.value.value);
    const shown = !node.ignored && role && role !== "none" && role !== "generic" && role !== "InlineTextBox";
    if (shown) {
      const ref = (CONTROLS.has(role) || editable) && node.backendDOMNodeId && nodesByRef.length < MAX_READ_ELEMENTS ? "@e" + (nodesByRef.length + 1) + " " : "";
      const name = node.name?.value?.replace(/\s+/gu, " ").trim() ?? "";
      const state = properties.flatMap(({ name, value: { value } }) => STATES.has(name) && (typeof value === "boolean" || typeof value === "number" || value === "true" || value === "false" || value === "mixed") ? [" " + name + "=" + String(value)] : []).join("");
      const line = "  ".repeat(Math.min(depth, 16)) + ref + role + (name ? " " + JSON.stringify(name) : "") + state;
      if (snapshot.length + line.length + 1 > MAX_READ_TEXT) { cut = true; break; }
      if (ref) nodesByRef.push(node.backendDOMNodeId!);
      snapshot += line + "\n";
    }
    if (editable || role === "Iframe") continue;
    const children = node.childIds ?? [];
    for (let i = children.length - 1; i >= 0; i--) next.push([children[i]!, shown ? depth + 1 : depth]);
  }
  return { snapshot: snapshot.trimEnd(), nodesByRef, cut };
}
