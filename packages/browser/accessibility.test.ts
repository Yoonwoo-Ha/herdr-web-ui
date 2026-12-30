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
