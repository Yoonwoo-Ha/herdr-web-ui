import { afterEach, expect, it, spyOn } from "bun:test";
import { tempFolders } from "../../../../packages/protocol/fs-test-helpers.ts";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { parseSourceFile } from "../../../../scripts/ts-api.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { CompletionTracker } from "../../panes/completion.ts";
import { HerdrProfileState } from "./herdr-profile-state.ts";
import type { PushService } from "../notify/push-payload.ts";
import { MachineManager } from "./machines.ts";
import { type FieldKind, ROW_FIELDS, remoteFrame, remoteSnapshot } from "./remote-frames.ts";

const protocol = join(import.meta.dir, "../../../../packages/protocol");
/** What a named type of the wire types holds, as remote-frames.ts reads it. */
const NAMED: Record<string, "string" | "object"> = {
  AgentStatus: "string", AgentSessionRefKind: "string", Record: "object", AgentSessionInfo: "object", PaneScrollInfo: "object",
  WorkspaceWorktreeInfo: "object", HerdrWorkspaceWorktree: "object", CoreStatusTime: "object", PlanSummary: "object", PaneContext: "object",
};

function kindOf(type: ts.TypeNode): FieldKind {
  // An optional field's `| undefined` adds no wire kind: JSON leaves an undefined field out.
  const members = (ts.isUnionTypeNode(type) ? [...type.types] : [type]).filter((member) => member.kind !== ts.SyntaxKind.UndefinedKeyword);
  const nullable = members.some((member) => ts.isLiteralTypeNode(member) && member.literal.kind === ts.SyntaxKind.NullKeyword);
  const kinds = new Set(members.filter((member) => !(ts.isLiteralTypeNode(member) && member.literal.kind === ts.SyntaxKind.NullKeyword)).map((member) => {
    if (member.kind === ts.SyntaxKind.StringKeyword) return "string";
    if (member.kind === ts.SyntaxKind.NumberKeyword) return "number";
    if (member.kind === ts.SyntaxKind.BooleanKeyword || (ts.isLiteralTypeNode(member) && member.literal.kind === ts.SyntaxKind.TrueKeyword)) return "boolean";
    if (ts.isTypeLiteralNode(member)) return "object";
    if (ts.isTypeReferenceNode(member) && ts.isIdentifier(member.typeName) && NAMED[member.typeName.text]) return NAMED[member.typeName.text]!;
    throw new Error(`name the kind of ${member.getText()} in NAMED`);
  }));
  if (kinds.size !== 1) throw new Error(`one kind per field: ${type.getText()}`);
  return `${[...kinds][0]!}${nullable ? "?" : ""}` as FieldKind;
}

/** The fields of `name` (an interface, or a type that adds a literal to one) in `file`, by kind. */
function fieldsOf(file: string, name: string): Record<string, FieldKind> {
  const source = parseSourceFile(file, readFileSync(join(protocol, file), "utf8"));
  const fields: Record<string, FieldKind> = {};
  const take = (members: ts.NodeArray<ts.TypeElement>) => {
    for (const member of members) if (ts.isPropertySignatureDeclaration(member) && member.type && ts.isIdentifier(member.name)) fields[member.name.text] = kindOf(member.type);
  };
  source.forEachChild((node) => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) take(node.members);
    if (ts.isTypeAliasDeclaration(node) && node.name.text === name && ts.isIntersectionTypeNode(node.type)) {
      for (const part of node.type.types) if (ts.isTypeLiteralNode(part)) take(part.members);
    }
  });
  if (Object.keys(fields).length === 0) throw new Error(`${name} has no fields in ${file}`);
  return fields;
}

it("holds every field the wire types give a snapshot's rows, by kind", () => {
  const sorted = (fields: Record<string, string>) => Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b)));
  expect(sorted(ROW_FIELDS.pane)).toEqual(sorted({ ...fieldsOf("runtime-api.ts", "PaneInfo"), ...fieldsOf("protocol.ts", "HerdrPane") }));
  expect(sorted(ROW_FIELDS.agent)).toEqual(sorted(fieldsOf("runtime-api.ts", "AgentInfo")));
  expect(sorted(ROW_FIELDS.workspace)).toEqual(sorted(fieldsOf("runtime-api.ts", "WorkspaceInfo")));
  expect(sorted(ROW_FIELDS.tab)).toEqual(sorted(fieldsOf("runtime-api.ts", "TabInfo")));
});

const pane = { pane_id: "p1", agent: "codex", agent_status: "working", focused: false, revision: 1, tab_id: "t1", terminal_id: "x", workspace_id: "w" };
const snapshot = (panes: unknown[], more: Record<string, unknown> = {}) => ({ protocol: 22, version: "x", workspaces: [], tabs: [], layouts: [], agents: [], panes, ...more });

it("takes a snapshot whose rows carry their fields' kinds, null only where a field may be null, and fields no type names", () => {
  for (const row of [pane, { pane_id: "p2" }, { ...pane, label: null, agent: null, scroll: null }, { ...pane, label: "Build", tokens: { eta: 3 } }, { ...pane, field_of_a_newer_pc: [1] }]) {
    expect(remoteSnapshot(snapshot([row]))).not.toBeNull();
  }
});

it("refuses a snapshot with any row field of another kind, wherever the row is", () => {
  for (const row of [{ ...pane, label: 7 }, { ...pane, title: {} }, { ...pane, tokens: "off" }, { ...pane, focused: "yes" }, { ...pane, revision: null }, { ...pane, plan: [] }, { agent: "codex" }]) {
    expect(remoteSnapshot(snapshot([row]))).toBeNull();
  }
  expect(remoteSnapshot(snapshot([], { agents: [{ pane_id: "p1", name: 3 }] }))).toBeNull();
  expect(remoteSnapshot(snapshot([], { workspaces: [{ workspace_id: "w", label: null }] }))).toBeNull();
  expect(remoteSnapshot(snapshot([], { tabs: [{ tab_id: "t", number: "1" }] }))).toBeNull();
});

it("preserves a remote Codex selection and refuses malformed selections on either row", () => {
  const session = { agent: "codex", kind: "id", source: "ovis:codex", value: "thread" };
  const selected = { ...pane, agent_session: { ...session, selection: "one" } };
  const full = snapshot([selected], { agents: [selected] });
  expect(remoteSnapshot(full)?.panes[0]?.agent_session).toEqual(selected.agent_session);
  expect(remoteSnapshot(full)?.agents[0]?.agent_session).toEqual(selected.agent_session);
  for (const selection of [undefined, null, 1, "", " ", ["one"]]) {
    const row = { ...pane, agent_session: { ...session, selection } };
    expect(remoteSnapshot(snapshot([row]))).toBeNull();
    expect(remoteSnapshot(snapshot([], { agents: [row] }))).toBeNull();
  }
});

const newDir = tempFolders("ovis-remote-frames-");
afterEach(newDir.removeAll);

it("sets a damaged profile aside byte for byte and requires fresh approvals (#2045)", () => {
  const dir = newDir();
  const path = join(dir, "herdr-profile-state.json");
  const damage = Buffer.from([0, 255, 254, 0, 128]);
  writeFileSync(path, damage);
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const state = new HerdrProfileState(dir);
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(state.setAside!)).toEqual(damage);
    expect(state.approved("profile", { destination: "Fixture" })).toBe(false);
    expect(state.connectionApproved("profile", { destination: "Fixture" })).toBe(false);
  } finally { logged.mockRestore(); }
});

it("restores a herdr profile's approvals without a cached snapshot it cannot read, and keeps one it can", () => {
  const dir = newDir();
  // the binding herdr-profile-state.ts keeps for a profile of destination "pc" on the default session
  const bound = createHash("sha256").update(JSON.stringify(["pc", null, "default"])).digest("hex");
  writeFileSync(join(dir, "herdr-profile-state.json"), JSON.stringify([
    { profile_id: "kept", binding: bound, approved: true, connectionApproved: true, snapshot: snapshot([pane]) },
    { profile_id: "unreadable", binding: bound, approved: true, connectionApproved: true, snapshot: snapshot([null]) },
  ]));
  const state = new HerdrProfileState(dir);
  expect(state.snapshot("kept")?.panes.map((row) => row.pane_id)).toEqual(["p1"]);
  expect(state.snapshot("unreadable")).toBeNull();
  expect([state.approved("unreadable", { destination: "pc" }), state.connectionApproved("unreadable", { destination: "pc" })]).toEqual([true, true]);
});

it("restores a saved PC without a saved snapshot it cannot read, and keeps one it can", async () => {
  const dir = newDir();
  const good = snapshot([pane]) as unknown as SessionSnapshot;
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  writeFileSync(join(dir, "machines.json"), JSON.stringify([
    { id: id(1), name: "kept", enabled: false, target: { destination: "kept-pc" }, snapshot: good },
    { id: id(2), name: "unreadable", enabled: false, target: { destination: "other-pc" }, snapshot: snapshot([{ ...pane, label: 7 }]) },
  ]));
  const push = { seed() {}, async onStatus() {}, async onEnded() {}, async onTerminalsLost() {} } as unknown as PushService;
  const manager = new MachineManager(dir, push, new CompletionTracker(null), async () => good);
  try {
    const listed = new Map(manager.list().map((machine) => [machine.id, machine]));
    expect(listed.get(id(1))?.snapshot?.panes.map((row) => row.pane_id)).toEqual(["p1"]);
    expect(listed.get(id(2))).toMatchObject({ name: "unreadable", snapshot: null });
  } finally {
    await manager.stop();
  }
});

it("checks the same status evidence on full remote rows and deltas", () => {
  const event = { type: "pane-status", pane_id: "p1", agent_status: "working" } as const;
  for (const fields of [
    { context: { used: [], window: 90 } }, { background_wait: "no" }, { background_tasks: -1 }, { replied_at: -1 }, { replied_at: 1.5 },
    { core_status_time: { status_ms: -1, state: "working" } }, { plan: { done: 1, total: 4, current: {} } },
  ]) {
    expect(remoteFrame(JSON.stringify({ ...event, ...fields }))).toBeNull();
    expect(remoteSnapshot(snapshot([{ ...pane, ...fields }]))).toBeNull();
  }
  for (const fields of [{}, { context: null, plan: null }, { agent_status: "a-future-word", extra: true }]) {
    expect(remoteFrame(JSON.stringify({ ...event, ...fields }))).toEqual({ ...event, ...fields });
  }
});
