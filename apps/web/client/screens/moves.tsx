import { Folder, FolderInput, Import, SquareTerminal } from "lucide-react";
import { panesIn } from "../../../../packages/wire/shape.ts";
import type { Pane, Tab, Workspace } from "../../../../packages/wire/v1.ts";
import type { Choice } from "../more.tsx";
import { Mark } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { paneOf, tabsOf, workspacesOf } from "../pcs.ts";
import { t } from "../words.ts";
import { nameOf } from "../workspaces.ts";
import { words } from "./menu-words.ts";
import type { Layout } from "./tabs.tsx";

/** A tab with one pane goes to another workspace. herdr moves no other. */
export function toWorkspace(pc: PcView, layout: Layout, from: Workspace, { shape }: Tab, name: string): Choice[] {
  const others = workspacesOf(pc).filter((workspace) => workspace !== from);
  return !("pane" in shape) || others.length === 0 ? [] : [{ icon: FolderInput, label: words.moveOut, uses: null, into: { title: words.moveTo(name), choices: others.map((workspace) => (
    { id: workspace.id, icon: Folder, label: nameOf(workspace), uses: "tab_to_workspace", act: () => void layout.change({ do: "to_workspace", pane: shape.pane, workspace: workspace.id }) })) } }];
}

/** A pane of another tab comes beside this one: those of its own workspace first, each with the place it is in. */
export function bringTo(pc: PcView, layout: Layout, own: Workspace, tab: Tab, beside: Pane): Choice[] {
  const all = workspacesOf(pc);
  const choices = [own, ...all.filter((workspace) => workspace !== own)].flatMap((workspace) => tabsOf(pc, workspace).flatMap((one, at, tabs) => one.id === tab.id ? [] : panesIn(one.shape).flatMap((id): Choice[] => {
    const pane = paneOf(pc, id), agent = pane?.agent, place = [...workspace === own ? [] : [nameOf(workspace)], ...workspace !== own && tabs.length === 1 ? [] : [one.name ?? t.tab(at + 1)]].join(" · ");
    return pane ? [{ id, icon: agent ? () => <Mark agent={agent} size={16} /> : SquareTerminal, label: pane.title, uses: "pane_bring", hint: place, act: () => void layout.change({ do: "bring", pane: id, beside: beside.id }) }] : [];
  })));
  return choices.length === 0 ? [] : [{ icon: Import, label: words.bring, uses: null, into: { title: words.bringTo(beside.title), choices } }];
}
