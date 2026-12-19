import { expect, it } from "bun:test";
import { join } from "node:path";
import { ModuleKind, ModuleResolutionKind, ScriptTarget } from "typescript/sync";
import type * as Herdr from "./herdr-api.generated.ts";
import type * as Ovis from "../../../../packages/protocol/runtime-api.ts";
import { repo } from "../../../../scripts/source-scan.ts";
import { getTsApi } from "../../../../scripts/ts-api.ts";

/** Whether A and B are one type, read both ways: a field added, dropped, made optional or narrowed on either side is not. */
type Same<A, B> = (<X>() => X extends A ? 1 : 2) extends (<X>() => X extends B ? 1 : 2) ? true : false;
const same = <A, B>(): Same<A, B> => true as Same<A, B>;

// The Host adds one optional selection nonce to agent sessions, including those nested in rows and snapshots.
type Upstream<T> = T extends Ovis.AgentSessionInfo ? Omit<T, "selection">
  : T extends readonly unknown[] ? { [K in keyof T]: Upstream<T[K]> }
  : { [K in keyof T]: K extends "agent_session" | "agents" | "panes" ? Upstream<T[K]> : T[K] };

/**
 * Ovis's runtime types (packages/protocol/runtime-api.ts) against legacy herdr's, generated from its schema: each must
 * be what herdr sends and takes, or a herdr upgrade would be read with types that quietly disagree with it. The
 * typecheck holds each entry; the test below holds the list to every type runtime-api.ts exports.
 */
const SAME: Record<string, true> = {
  AgentInfo: same<Upstream<Ovis.AgentInfo>, Herdr.AgentInfo>(),
  AgentManifestInfo: same<Ovis.AgentManifestInfo, Herdr.AgentManifestInfo>(),
  AgentSessionInfo: same<
    [Upstream<Ovis.AgentSessionInfo>, Pick<Ovis.AgentSessionInfo, "selection">],
    [Herdr.AgentSessionInfo, { selection?: string }]
  >(),
  AgentSessionRefKind: same<Ovis.AgentSessionRefKind, Herdr.AgentSessionRefKind>(),
  AgentStartParams: same<Ovis.AgentStartParams, Herdr.AgentStartParams>(),
  AgentStatus: same<Ovis.AgentStatus, Herdr.AgentStatus>(),
  AgentTarget: same<Ovis.AgentTarget, Herdr.AgentTarget>(),
  PaneInfo: same<Upstream<Ovis.PaneInfo>, Herdr.PaneInfo>(),
  PaneLayoutPane: same<Ovis.PaneLayoutPane, Herdr.PaneLayoutPane>(),
  PaneLayoutRect: same<Ovis.PaneLayoutRect, Herdr.PaneLayoutRect>(),
  PaneLayoutSnapshot: same<Ovis.PaneLayoutSnapshot, Herdr.PaneLayoutSnapshot>(),
  PaneLayoutSplit: same<Ovis.PaneLayoutSplit, Herdr.PaneLayoutSplit>(),
  PaneProcessInfo: same<Ovis.PaneProcessInfo, Herdr.PaneProcessInfo>(),
  PaneProcessInfoParams: same<Ovis.PaneProcessInfoParams, Herdr.PaneProcessInfoParams>(),
  PaneProcessInfoProcess: same<Ovis.PaneProcessInfoProcess, Herdr.PaneProcessInfoProcess>(),
  PaneReadResult: same<Ovis.PaneReadResult, Herdr.PaneReadResult>(),
  PaneScrollInfo: same<Ovis.PaneScrollInfo, Herdr.PaneScrollInfo>(),
  PaneSendKeysParams: same<Ovis.PaneSendKeysParams, Herdr.PaneSendKeysParams>(),
  PaneSendTextParams: same<Ovis.PaneSendTextParams, Herdr.PaneSendTextParams>(),
  ReadFormat: same<Ovis.ReadFormat, Herdr.ReadFormat>(),
  ReadSource: same<Ovis.ReadSource, Herdr.ReadSource>(),
  SessionSnapshot: same<Upstream<Ovis.SessionSnapshot>, Herdr.SessionSnapshot>(),
  SplitDirection: same<Ovis.SplitDirection, Herdr.SplitDirection>(),
  TabInfo: same<Ovis.TabInfo, Herdr.TabInfo>(),
  WorkspaceInfo: same<Ovis.WorkspaceInfo, Herdr.WorkspaceInfo>(),
  WorkspaceWorktreeInfo: same<Ovis.WorkspaceWorktreeInfo, Herdr.WorkspaceWorktreeInfo>(),
};

it("checks every type runtime-api.ts exports against herdr's", () => {
  // every name the module exports, however (a declaration, a re-export, an `export *`), as the checker sees them
  const file = join(repo, "packages/protocol/runtime-api.ts");
  using program = getTsApi().createProgram([file], {
    noEmit: true, allowImportingTsExtensions: true, module: ModuleKind.ESNext, moduleResolution: ModuleResolutionKind.Bundler,
    target: ScriptTarget.ESNext, skipLibCheck: true, types: [],
  });
  const checker = program.getProject().checker;
  const module = checker.getSymbolOfSourceFile(file);
  const exported = module ? checker.getExportsOfModule(module).map((symbol) => symbol.name) : [];
  expect(exported.length).toBeGreaterThan(0);
  expect(Object.keys(SAME).sort()).toEqual(exported.sort());
});
