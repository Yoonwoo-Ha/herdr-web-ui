import { MAX_READ_ELEMENTS, MAX_READ_TEXT } from "../protocol/browser-control.ts";

interface Relation { readonly relatedNodes?: readonly { backendDOMNodeId: number }[] }
interface NameSource {
  readonly type: string;
  readonly superseded?: boolean;
  readonly value?: unknown;
  readonly attributeValue?: Relation;
  readonly nativeSource?: string;
  readonly nativeSourceValue?: Relation;
}

interface AXNode {
  readonly nodeId: string;
  readonly childIds?: readonly string[];
  readonly backendDOMNodeId?: number;
  readonly ignored?: boolean;
  readonly role?: { value: string };
  readonly name?: { value: string; sources?: readonly NameSource[] };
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

function isEditable(node: AXNode): boolean {
  const role = node.role?.value;
  return role === "textbox" || role === "searchbox" || role === "spinbutton"
    || !!node.properties?.some((field) => field.name === "editable" && field.value.value);
}

/** Chrome can compose an accessible name from text entered in a different field.
 * Trace containment and label references backwards. A label outside the returned
 * tree cannot be checked, so keep the role and ref but drop its computed text. */
function namesToOmit(nodes: AXNode[], byId: ReadonlyMap<string, AXNode>): Set<string> {
  const ids = new Map<number, string>(), parents = new Map<string, string[]>(), sensitive = new Set<string>(), omit = new Set<string>();
  const labelsOf = (source: NameSource) => source.attributeValue?.relatedNodes ?? source.nativeSourceValue?.relatedNodes ?? [];
  for (const node of nodes) if (node.backendDOMNodeId) ids.set(node.backendDOMNodeId, node.nodeId);
  const include = (child: string, parent: string) => {
    const existing = parents.get(child);
    if (existing) existing.push(parent); else parents.set(child, [parent]);
  };
  for (const node of nodes) {
    const id = node.nodeId;
    if (isEditable(node)) sensitive.add(id);
    for (const child of node.childIds ?? []) include(child, id);
    for (const source of node.name?.sources ?? []) {
      if (source.superseded || source.type !== "relatedElement" || source.value === undefined) continue;
      const labels = labelsOf(source);
      if (!labels.length) omit.add(id);
      for (const label of labels) {
        const child = ids.get(label.backendDOMNodeId);
        if (child === undefined) omit.add(id); else include(child, id);
      }
    }
  }
  for (const id of omit) sensitive.add(id);
  // Set iteration includes newly added ancestors, even with cycles between labels.
  for (const id of sensitive) for (const parent of parents.get(id) ?? []) sensitive.add(parent);
  // A native wrapping label contains its own field. Keep the name only when
  // its text is independently visible outside that field and no other editor contributes.
  const ownLabel = (id: string, field: AXNode): boolean => {
    const todo = [id], visited = new Set<string>(), text: string[] = [];
    let wraps = false;
    while (todo.length) {
      const current = todo.pop()!;
      if (current === field.nodeId) { wraps = true; continue; }
      const node = byId.get(current);
      if (!node || isEditable(node) || visited.has(current)) return false;
      visited.add(current);
      if (node.role?.value === "StaticText") text.push(node.name?.value ?? "");
      else if (node.childIds) for (let i = node.childIds.length - 1; i >= 0; i--) todo.push(node.childIds[i]!);
    }
    return wraps && text.join(" ").replace(/\s+/gu, " ").trim() === field.name?.value;
  };
  for (const node of nodes) {
    if (!sensitive.has(node.nodeId)) continue;
    for (const source of node.name?.sources ?? []) {
      if (source.superseded || source.value === undefined) continue;
      if (source.type === "contents") omit.add(node.nodeId);
      if (source.type === "relatedElement") for (const label of labelsOf(source)) {
        const id = ids.get(label.backendDOMNodeId);
        if (id === undefined || (sensitive.has(id) && !(source.nativeSource === "labelwrapped" && ownLabel(id, node)))) omit.add(node.nodeId);
      }
    }
  }
  return omit;
}

/** Compact the full main-frame AX tree before it leaves Chrome's gate. Never copy values,
 * descriptions, relations, raw attributes, or the text nodes under editable controls. */
export function accessiblePage(result: Record<string, unknown>): AccessiblePage {
  const nodes = (Array.isArray(result["nodes"]) ? result["nodes"] : []) as AXNode[], byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const omit = namesToOmit(nodes, byId);
  const next: [string, number][] = nodes.length ? [[nodes[0]!.nodeId, 0]] : [];
  const nodesByRef: number[] = [], seen = new Set<string>();
  let snapshot = "", cut = false;
  while (next.length) {
    const [id, depth] = next.pop()!, node = byId.get(id);
    if (!node || seen.has(id)) continue;
    seen.add(id);
    const role = node.role?.value ?? "", properties = node.properties ?? [];
    const editable = isEditable(node);
    const shown = !node.ignored && role && role !== "none" && (role !== "generic" || editable) && role !== "InlineTextBox";
    if (shown) {
      const ref = (CONTROLS.has(role) || editable) && node.backendDOMNodeId && nodesByRef.length < MAX_READ_ELEMENTS ? "@e" + (nodesByRef.length + 1) + " " : "";
      const name = omit.has(id) ? "" : node.name?.value?.replace(/\s+/gu, " ").trim() ?? "";
      const state = properties.flatMap(({ name, value: { value } }) => STATES.has(name) && (typeof value === "boolean" || typeof value === "number" || value === "true" || value === "false" || value === "mixed") ? [" " + name + "=" + String(value)] : []).join("");
      const line = "  ".repeat(Math.min(depth, 16)) + ref + (editable && role === "generic" ? "textbox" : role) + (name ? " " + JSON.stringify(name) : "") + state;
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
