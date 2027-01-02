import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { isBeside, panesIn, putAt, shareAt } from "../wire/shape.ts";
import type { Change, Shape, Tab, Workspace } from "../wire/v1.ts";
import { closedFolder, Refusal } from "./ask.ts";
import { APART, checkoutOf, isOwn, NAMED, OTHER, ownDocument, ownId, splitAt, swapped, tabId, withPanes } from "./core-layout.ts";
import { GONE, MOVED, PART } from "./herdr-put.ts";
import { folderName, type Reading } from "./runtime.ts";
import { add, open, type Opens, remove } from "./worktrees.ts";

/** herdr-core as it was read last, with what a change of its tabs has to know. */
export interface Seen extends Omit<Reading, "version"> {
  terminals: readonly { address: string; state: string; labels: Record<string, string>; parent?: string | null | undefined; die_with_parent?: boolean | undefined }[];
  /** The Herdr app arranges this core: its document says what stands where, and only the app writes that. */
  byApp: boolean;
  /** The workspaces that are only called as the folder they work in, and go on being so wherever that is. */
  unnamed: ReadonlySet<string>;
  /** Ovis's own document. */
  document: { value?: unknown; version: number };
}

const isFolder = (path: string): Promise<boolean> => stat(path).then((it) => it.isDirectory(), () => false);

/**
 * A change of the tabs on herdr-core, which has none: which one a terminal is in are labels on it, and how a tab is
 * divided is in a document (docs/herdr-core-layout.md).
 */
export async function changeCore(
  ask: (method: string, params: object) => Promise<unknown>, look: () => Promise<Seen>, env: () => Promise<Record<string, string>>, change: Change, /** Its folders are on this PC. */ isHere = true,
): Promise<string | null> {
  const seen = await look();
  /** Each of them, also where one refuses, which is said once all are done. */
  const each = async (panes: readonly string[], act: (terminal: string) => Promise<unknown>): Promise<void> => {
    for (const one of await Promise.allSettled(panes.map(act))) if (one.status === "rejected") throw one.reason;
  };
  const label = (panes: readonly string[], labels: Record<string, string>) => each(panes, (terminal) => ask("terminal.label", { terminal, labels }));
  const mayEnd = (panes: readonly string[], now = seen): void => {
    // herdr-core ends with a terminal what that started, which stands in other tabs here
    if (now.terminals.some(({ address, state, parent, die_with_parent }) => state === "live" && die_with_parent && parent && panes.includes(parent) && !panes.includes(address))) {
      throw new Error("The terminals it started would close with it. Close those first");
    }
  };
  const end = async (panes: readonly string[]): Promise<void> => { mayEnd(panes); await kill(panes); };
  const kill = async (panes: readonly string[]): Promise<void> => {
    await each(panes, async (terminal) => {
      // one that was started to leave nothing behind (`--rm`) is gone by the time herdr-core would answer
      const left = await ask("terminal.kill", { terminal }).catch((error: unknown) => { if (error instanceof Refusal && error.kind === "not_found") return null; throw error; });
      if ((left as { state?: string } | null)?.state === "live") throw new Error(`The program in ${terminal} did not end`);
      // takes away what is still said of it
      if (left) await ask("terminal.rm", { terminal }).catch(() => {});
    });
  };
  /** One the list shows: herdr-core would pass `vps/t14` on to another machine. */
  const listed = (pane: string): string => {
    if (!seen.panes.some(({ id }) => id === pane)) throw new Error(`There is no pane ${pane}`);
    return pane;
  };
  /** The tab a change is of, by its own name or by that of a pane in it. */
  const tabOf = (now: Seen, { tab, pane }: { tab?: string; pane?: string }): Tab => {
    const found = now.tabs.find(({ id, shape }) => pane ? panesIn(shape).includes(pane) : id === tab);
    if (!found) throw new Error(`There is no ${pane ? `pane ${pane}` : `tab ${tab}`}`);
    return found;
  };
  const run = async (cwd: string, labels: Record<string, string>): Promise<string> => {
    const colours: Record<string, string> = process.platform === "win32" ? {} : { TERM: "xterm-256color", COLORTERM: "truecolor" };
    // `keep`: where its program is lost with the core, a shell comes back in its place. `seen`: nothing has finished in it yet.
    // On a remote machine, "~" means its own home: omit cwd so herdr-core starts there instead of looking for a literal "~" folder.
    return (await ask("terminal.run", { keep: true, ...(!isHere && cwd === "~" ? {} : { cwd }), env: { ...await env(), ...colours }, labels: { "herdr.seen": "0", ...labels } }) as { address: string }).address;
  };
  /** `folder`, or where that is gone, as a worktree somebody has deleted, the nearest folder above it that is there. Home where only the root of the disk is left. */
  const nearest = async (folder: string): Promise<string> => {
    // Windows signs in to a PC that a path names
    if (!isHere || /^[\\/]{2}/.test(folder) || await isFolder(folder)) return folder;
    for (let up = dirname(folder); up !== dirname(up); up = dirname(up)) if (await isFolder(up)) return up;
    return homedir();
  };
  /** What a terminal of the same workspace is labeled with too, so that neither its name nor its worktree goes with the first one that is closed. */
  const shared = ({ id, name, panes }: Workspace): Record<string, string> => {
    const members = panes.map((pane) => seen.terminals.find(({ address }) => address === pane)!);
    // the same one that says where the workspace works
    const tree = members.find(checkoutOf)?.labels["ovis.worktree"], named = members.some(({ labels }) => labels[NAMED] === "1");
    // the name of a folder would stay on it when the workspace has gone to another one
    return { "ovis.workspace": seen.unnamed.has(id) ? "" : name, [NAMED]: named ? "1" : "", ...tree ? { "ovis.worktree": tree } : {} };
  };
  const checkSchema = (now: Seen): void => {
    if (!isOwn(now.document.value)) throw new Error("A newer Ovis arranges the tabs on this PC");
  };
  const mayChange = (now: Seen): void => {
    if (now.byApp) throw new Error("The Herdr app arranges the tabs on this PC");
    checkSchema(now);
  };
  const mayArrange = (now: Seen, id: string): void => {
    mayChange(now);
    if (tabOf(now, { tab: id }).fixed) throw new Error("This terminal is in no tab that can be divided");
  };
  /** These tabs with one of them before another, or behind them all. */
  const placed = (tabs: Tab[], id: string, before: string | null): Tab[] => {
    const rest = tabs.filter((tab) => tab.id !== id), at = before === null ? rest.length : rest.findIndex((tab) => tab.id === before);
    if (at < 0) throw new Error("There is no such tab any more");
    return [...rest.slice(0, at), ...tabs.filter((tab) => tab.id === id), ...rest.slice(at)];
  };
  type Placed = Parameters<typeof ownDocument>[0][number];
  /** Writes the document as `edit` has it; from the start again where somebody else has written it in between. */
  const write = async (edit: (workspaces: Placed[], now: Seen) => Placed[], now: Seen, tries = 2): Promise<void> => {
    mayChange(now);
    const value = ownDocument(edit(now.workspaces.filter(({ id }) => id !== OTHER).map(({ id, tabs }) => ({ id, tabs: now.tabs.filter((tab) => tabs.includes(tab.id) && !tab.fixed) })), now));
    try { await ask("doc.set", { name: "ovis-layout", value, version: now.document.version }); } catch (error) {
      if (tries === 1 || !(error instanceof Refusal && error.kind === "conflict")) throw error;
      await write(edit, await look(), tries - 1);
    }
  };
  /** With one tab changed, or standing `before` another one. */
  const arrange = (id: string, edit: (tab: Tab, now: Seen) => Partial<Tab>, now: Seen, before?: string | null): Promise<void> => write((workspaces, now) => {
    mayArrange(now, id);
    return workspaces.map((workspace) => {
      const tabs = workspace.tabs.map((tab) => tab.id === id ? { ...tab, ...edit(tab, now) } : tab);
      return { ...workspace, tabs: before === undefined || !tabs.some((tab) => tab.id === id) ? tabs : placed(tabs, id, before) };
    });
  }, now);

  const spaceOf = (id: string): Workspace => {
    const workspace = seen.workspaces.find((one) => one.id === id);
    if (!workspace) throw new Error(`There is no workspace ${id}`);
    return workspace;
  };

  /** What a terminal is labeled with to be in that tab. "" takes away what it brings along. */
  const into = (tab: Tab): Record<string, string> => {
    const workspace = seen.workspaces.find(({ tabs }) => tabs.includes(tab.id))!;
    return { [APART]: "", "ovis.worktree": "", ...shared(workspace), "ovis.tab": tab.name ?? "", "herdr.space": workspace.id, "herdr.tab": ownId(tab.id) };
  };
  /** Puts a terminal that has come into `tab` right of or under one that was there. */
  const beside = async (tab: Tab, made: string, pane: string, to: "right" | "down"): Promise<void> => arrange(tab.id, ({ shape }, now) => {
    const panes = panesIn(shape);
    if (!panes.includes(pane) || !panes.includes(made)) throw new Error("somebody moved one of the two");
    // as it stood before the new one came, which took of all of them
    const before = now.document.version === seen.document.version ? tab.shape : shape;
    return { shape: splitAt(withPanes(before, panes.filter((id) => id !== made)), pane, made, to), alone: null };
  }, await look());
  const why = (error: unknown): string => error instanceof Error ? error.message : String(error);
  /** Opens a workspace of its own. */
  const space = (folder: string, name: string, more: Record<string, string> = {}): Promise<string> => run(folder, { "ovis.workspace": name, "herdr.space": `ovis-${crypto.randomUUID()}`, "herdr.tab": `ovis-${crypto.randomUUID()}`, ...more });
  type OfTrees = Extract<Change, { do: "new_worktree" | "open_worktree" }>;
  /** The workspace as it would be in the repository that was chosen inside its folder. */
  const treesOf = ({ workspace, repository }: OfTrees): Workspace => ({ ...spaceOf(workspace), ...repository !== undefined && { folder: repository } });
  const shows = async ({ folder, name, label: tree, main }: Opens, { workspace, repository }: OfTrees): Promise<string> => {
    const from = spaceOf(workspace);
    const made = await space(folder, name, { "ovis.worktree": tree }).catch((error: unknown) => { throw error instanceof Refusal && error.kind === "unsure" ? error : new Error(`The checkout is at ${folder}, but no terminal opened in it: ${why(error)}`, { cause: error }); });
    // it is there, wherever the list shows it
    if (main && /* it is on no checkout itself */ repository === undefined && !shared(from)["ovis.worktree"]) await label(from.panes, { "ovis.worktree": main }).catch((error: unknown) => { console.warn(`Ovis: ${from.name} is not known as where ${name} came from: ${why(error)}`); });
    return made;
  };

  /** The tab of each pane of a part that still runs. */
  const tabsWith = (now: Seen, panes: readonly string[]): string[] => now.tabs.flatMap(({ id, shape }) => panesIn(shape).filter((pane) => panes.includes(pane)).map(() => id));
  /** All of a part that still runs is in that tab, or it is said what became of it. */
  const arrived = (now: Seen, panes: readonly string[], to: string, cause?: unknown): void => {
    const there = tabsWith(now, panes);
    if (there.length === 0) throw new Error(GONE, { cause });
    if (!there.every((id) => id === to)) throw new Error(there.includes(to) ? PART : MOVED, { cause });
  };
  /** Labels all of a part, which takes them out of the tab `from` into `to`. Where that failed, what became of them is said as it is. */
  const goes = async (panes: readonly string[], from: string, to: string, labels: Record<string, string>): Promise<void> => {
    try { await label(panes, labels); } catch (error) {
      const now = await look().catch(() => { throw new Refusal("The terminals did not answer, and it may have been done", "unsure"); });
      const there = tabsWith(now, panes);
      if (there.length > 0 && there.every((id) => id === from)) throw error;
      // its answer alone was lost, or one of them ended
      arrived(now, panes, to, error);
    }
  };

  switch (change.do) {
    case "new_workspace":
      mayChange(seen);
      return await space(change.folder, change.name ?? folderName(change.folder)).catch(closedFolder);
    case "close_workspace":
      if (change.workspace === OTHER) throw new Error("These terminals belong to no workspace, and may have nothing to do with each other: close them one by one");
      await end(spaceOf(change.workspace).panes);
      break;
    case "new_tab": {
      // A fresh tab needs only labels on its own terminal. Neither layout document changes.
      checkSchema(seen);
      const workspace = spaceOf(change.workspace), [beside] = workspace.panes, folder = change.folder ?? await nearest(workspace.folder ?? seen.panes.find(({ id }) => id === beside)!.folder);
      return await run(folder, {
        ...change.name ? { "ovis.tab": change.name } : {}, ...workspace.id === OTHER ? {} : { ...shared(workspace), "herdr.space": workspace.id, "herdr.tab": `ovis-${crypto.randomUUID()}` },
      }).catch(closedFolder);
    }
    case "new_worktree":
      mayChange(seen);
      return await shows(await add(treesOf(change), change), change);
    case "open_worktree": {
      mayChange(seen);
      const found = await open(treesOf(change), change.path, seen.workspaces);
      return "kind" in found ? found.panes[0]! : await shows(found, change);
    }
    case "delete_worktree": {
      mayChange(seen);
      const workspace = spaceOf(change.workspace);
      mayEnd(workspace.panes);
      // git may have taken its time since. Windows moves no folder that a terminal is in
      await remove(workspace, change, async () => { const now = await look(); mayEnd(workspace.panes, now); return now; }, process.platform === "win32" ? () => kill(workspace.panes) : async () => {});
      // with what was opened there meanwhile
      await kill((await look()).workspaces.find(({ id }) => id === workspace.id)?.panes ?? []);
      break;
    }
    case "split": {
      const tab = tabOf(seen, change);
      mayArrange(seen, tab.id);
      const made = await run(await nearest(seen.panes.find(({ id }) => id === change.pane)!.folder), into(tab)).catch(closedFolder);
      try { await beside(tab, made, change.pane, change.to); } catch (error) {
        throw new Error(`The new terminal runs, but not where it was wanted: ${why(error)}`, { cause: error });
      }
      return made;
    }
    case "to_workspace": {
      mayChange(seen);
      const { name, shape } = tabOf(seen, change), home = change.workspace === OTHER ? null : spaceOf(change.workspace);
      // the other terminals are in no list while there are none
      const place = home === null ? { [APART]: "1", "ovis.workspace": "", [NAMED]: "", "herdr.space": "", "herdr.tab": "" } : { [APART]: "", ...shared(home), "herdr.space": home.id, "herdr.tab": `ovis-${crypto.randomUUID()}` };
      await label([change.pane], { "ovis.worktree": "", ...place, "ovis.tab": "pane" in shape && name || "" });
      break;
    }
    case "bring": {
      const tab = tabOf(seen, { pane: change.beside });
      mayArrange(seen, tab.id);
      if (tab === tabOf(seen, change)) throw new Error("It is in that tab already");
      await label([change.pane], into(tab));
      try { await beside(tab, change.pane, change.beside, "right"); } catch (error) {
        throw new Error(`It came into the tab, but not where it was wanted: ${why(error)}`, { cause: error });
      }
      break;
    }
    case "put": {
      const { pane, all, beside: by, side, share, from, in: wanted } = change, source = tabOf(seen, { pane }), target = tabOf(seen, { pane: by }), part: Shape = all ? source.shape : { pane }, panes = panesIn(part);
      if (panes.includes(by)) throw new Error("It is in that tab already");
      mayArrange(seen, target.id);
      const stands = (now: Seen, share?: number): boolean => { const { id, shape } = tabOf(now, { pane: by }); return id === wanted && isBeside(shape, panes, by, side, share); };
      if (stands(seen, share)) break;
      if (source.id !== from || target.id !== wanted) throw new Error(MOVED);
      const place = (now: Seen): Promise<void> => arrange(wanted, ({ shape }, now) => {
        const rest = panesIn(shape).filter((id) => !panes.includes(id));
        if (!rest.includes(by) || !panes.every((id) => [from, wanted].includes(tabOf(now, { pane: id }).id))) throw new Error(MOVED);
        return { shape: putAt(withPanes(shape, rest), by, part, side, share ?? 0.5), alone: null };
      }, now);
      // the document first: nobody sees a pane there as long as its label says another tab
      await place(seen);
      if (source === target) break;
      const now = await look();
      if (!panes.every((id) => tabOf(now, { pane: id }).id === from) || tabOf(now, { pane: by }).id !== wanted) throw new Error(MOVED);
      await goes(panes, from, wanted, into(target));
      const after = await look();
      if (stands(after, share)) break;
      // somebody wrote the document in between
      try { await place(after); if (!stands(await look(), share)) throw new Error(MOVED); } catch (error) {
        throw new Error(`It came into the tab, but not where it was wanted: ${why(error)}`, { cause: error });
      }
      break;
    }
    case "own_tab": {
      mayChange(seen);
      const { pane, all, before, from } = change, source = tabOf(seen, { pane }), home = spaceOf(change.workspace), whole = all === true || "pane" in source.shape;
      if (home.id === OTHER) throw new Error("These terminals belong to no workspace");
      if (source.id !== from) throw new Error(MOVED);
      if (whole && before === source.id && home.tabs.includes(source.id)) break;
      // a terminal that is in no tab gets one, also where it is
      if (whole && home.tabs.includes(source.id) && !source.fixed) { await arrange(source.id, () => ({}), seen, before); break; }
      const shape: Shape = whole ? source.shape : { pane }, own = `ovis-${crypto.randomUUID()}`, tab: Tab = { kind: "tab", name: source.name, id: tabId(home.id, own), shape, alone: null };
      await write((workspaces) => workspaces.map((one) => one.id === home.id ? { ...one, tabs: placed([...one.tabs, tab], tab.id, before) } : one), seen);
      const now = await look();
      if (!panesIn(shape).every((id) => tabOf(now, { pane: id }).id === from)) throw new Error(MOVED);
      await goes(panesIn(shape), from, tab.id, { [APART]: "", "ovis.worktree": "", ...shared(home), "ovis.tab": whole && source.name || "", "herdr.space": home.id, "herdr.tab": own });
      const after = await look(), order = after.workspaces.find(({ id }) => id === home.id)?.tabs ?? [], stood = after.tabs.find(({ id }) => id === tab.id);
      arrived(after, panesIn(shape), tab.id);
      // whoever wrote the document in between has left out a tab that nothing was in yet
      if (stood && ((order[order.indexOf(tab.id) + 1] ?? null) !== before && (before === null || order.includes(before)) || JSON.stringify(stood.shape) !== JSON.stringify(withPanes(shape, panesIn(stood.shape))))) {
        try { await arrange(tab.id, (now) => ({ shape: withPanes(shape, panesIn(now.shape)), alone: null }), after, before); } catch (error) { throw new Error(`It has a tab of its own, but not where it was wanted: ${why(error)}`, { cause: error }); }
        arrived(await look(), panesIn(shape), tab.id);
      }
      break;
    }
    case "swap": await arrange(tabOf(seen, change).id, ({ shape }) => {
      if (![change.pane, change.with].every((id) => panesIn(shape).includes(id))) throw new Error("Somebody moved one of the two");
      return { shape: swapped(shape, change.pane, change.with) };
    }, seen); break;
    case "close": await end([listed(change.pane)]); break;
    case "close_tab": await end(panesIn(tabOf(seen, change).shape)); break;
    // a label only Ovis reads, and nothing moves by it: also where somebody else arranges the tabs
    case "name": await label([listed(change.pane)], { "ovis.pane": change.name }); break;
    case "name_tab":
      mayChange(seen);
      await label(panesIn(tabOf(seen, change).shape), { "ovis.tab": change.name });
      break;
    case "name_workspace":
      mayChange(seen);
      if (change.workspace === OTHER) throw new Error("These terminals belong to no workspace");
      await label(spaceOf(change.workspace).panes, { "ovis.workspace": change.name, [NAMED]: "1" });
      break;
    case "order_workspaces": {
      const place = ({ id }: Placed): number => { const at = change.workspaces.indexOf(id); return at < 0 ? change.workspaces.length : at; };
      await write((workspaces) => workspaces.sort((a, b) => place(a) - place(b)), seen);
      break;
    }
    case "place_tab": await arrange(change.tab, () => ({}), seen, change.before); break;
    case "share": await arrange(change.tab, ({ shape }) => ({ shape: shareAt(shape, change.path, change.share) }), seen); break;
    case "alone": await arrange(tabOf(seen, change).id, (tab, now) => {
      if (tabOf(now, change) !== tab) throw new Error("Somebody moved it meanwhile");
      return { alone: change.on ? change.pane : null };
    }, seen); break;
  }
  return null;
}
