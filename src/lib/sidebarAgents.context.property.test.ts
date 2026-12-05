import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { agentContext } from "./sidebarAgents.ts";

test("a mark removes the repeated agent label in any letter case, without removing location (#761)", () => {
  const casing = fc.array(fc.boolean(), { minLength: 6, maxLength: 6 });
  fc.assert(fc.property(casing, fc.nat(), (uppercase, id) => {
    const agentLabel = [..."claude"].map((letter, at) => uppercase[at] ? letter.toUpperCase() : letter).join("");
    const context = { agentLabel: ` ${agentLabel} `, title: "Task", machineName: `pc-${id}`, workspaceLabel: `repo-${id}`, tabName: `tab-${id}` };
    const location = [context.machineName, context.workspaceLabel, context.tabName];
    expect(agentContext({ ...context, markAgent: "claude" })).toEqual(location);
    expect(agentContext({ ...context, markAgent: "codex" })).toEqual([agentLabel, ...location]);
  }));
});
