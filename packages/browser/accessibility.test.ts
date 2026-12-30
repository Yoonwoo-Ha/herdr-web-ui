import { expect, it } from "bun:test";
import { accessiblePage } from "./accessibility.ts";

it("keeps main-frame roles and refs in tree order, discarding field values, editable descendants and unrelated metadata", () => {
  const tree = accessiblePage({ nodes: [
    { nodeId: "root", role: { value: "RootWebArea" }, childIds: ["main"] },
    { nodeId: "main", role: { value: "main" }, childIds: ["field", "control"] },
    { nodeId: "control", backendDOMNodeId: 9, role: { value: "checkbox" }, name: { value: "Agree" }, properties: [{ name: "checked", value: { value: "false" } }] },
    { nodeId: "field", backendDOMNodeId: 3, role: { value: "textbox" }, name: { value: "PIN" }, value: { value: "123456" }, childIds: ["text"] },
    { nodeId: "text", role: { value: "StaticText" }, name: { value: "123456" } },
  ] });
  expect(tree).toEqual({ nodesByRef: [3, 9], snapshot: 'RootWebArea\n  main\n    @e1 textbox "PIN"\n    @e2 checkbox "Agree" checked=false', cut: false });
});

it("keeps refs for rich editors and omits names derived from a field in a referenced label", () => {
  const role = (value: string) => ({ value });
  const named = (value: string, id: number) => ({ value, sources: [{ type: "relatedElement", value: { value }, attributeValue: { relatedNodes: [{ backendDOMNodeId: id }] } }] });
  const tree = accessiblePage({ nodes: [
    { nodeId: "root", role: role("RootWebArea"), childIds: ["sensitive", "button", "label", "ok", "editor", "unknown"] },
    { nodeId: "sensitive", role: role("generic"), backendDOMNodeId: 1, childIds: ["field"] },
    { nodeId: "field", role: role("textbox"), backendDOMNodeId: 2, value: { value: "secret" } },
    { nodeId: "button", role: role("button"), backendDOMNodeId: 3, name: named("Code secret", 1) },
    { nodeId: "label", role: role("generic"), backendDOMNodeId: 4 },
    { nodeId: "ok", role: role("button"), backendDOMNodeId: 5, name: named("Go", 4) },
    { nodeId: "editor", role: role("generic"), properties: [{ name: "editable", value: { value: "richtext" } }], backendDOMNodeId: 6, childIds: ["text"] },
    { nodeId: "text", role: role("StaticText"), name: { value: "secret" } },
    { nodeId: "unknown", role: role("button"), name: named("secret", 99) },
  ] });
  expect(tree.nodesByRef).toEqual([2, 3, 5, 6]);
  expect(tree.snapshot).toContain('@e3 button "Go"');
  expect(tree.snapshot).toContain("@e4 textbox");
  expect(tree.snapshot).not.toContain("secret");
});

it("keeps visible wrapping labels without trusting a name that includes any field value", () => {
  const snapshot = (value: string, more = false) => accessiblePage({ nodes: [
    { nodeId: "label", backendDOMNodeId: 1, role: { value: "LabelText" }, childIds: ["text", "field", ...more ? ["other"] : []] },
    { nodeId: "text", role: { value: "StaticText" }, name: { value: "Email" } },
    { nodeId: "field", role: { value: "textbox" }, backendDOMNodeId: 2, name: { value, sources: [{ type: "relatedElement", nativeSource: "labelwrapped", value: { value }, nativeSourceValue: { relatedNodes: [{ backendDOMNodeId: 1 }] } }] } },
    { nodeId: "other", role: { value: "textbox" }, value: { value: "secret" } },
  ] }).snapshot;
  expect(snapshot("Email")).toContain('@e1 textbox "Email"');
  expect(snapshot("Email secret")).not.toContain("secret");
  expect(snapshot("Email", true)).not.toContain('textbox "Email"');
});
