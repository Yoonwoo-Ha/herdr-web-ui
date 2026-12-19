import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { readFapLink, stripFapParams, writeFapParams, type FapSurfaceLink } from "./fapSurface.ts";
import { pageAddress, pageSearch } from "./pageQuery.ts";

export interface FapTab {
  readonly id: string;
  readonly title?: string | undefined;
  readonly harness?: string | undefined;
}

interface Surface {
  readonly link: FapSurfaceLink;
  readonly scope?: string | undefined;
  readonly open: boolean;
  readonly tabs: readonly FapTab[];
  /** Back/Forward is read before the corresponding pane selection lands. */
  readonly previous?: { readonly scope: string; readonly tabs: readonly FapTab[] };
}

/** Mirror useSelectedLayout's visibility check before navigating. Herdr may have zoomed a different pane. */
export function canShowFapPane(snapshot: SessionSnapshot, paneId: string, lifetime: string, terminalId?: string, workspaceId?: string): boolean {
  const pane = snapshot.panes.find(row => row.pane_id === paneId);
  if (!pane || pane.restore_error || !lifetime || snapshot.herdr_lifetime !== lifetime
    || (terminalId !== undefined ? !terminalId || pane.terminal_id !== terminalId : !workspaceId || pane.workspace_id !== workspaceId)) return false;
  const layout = snapshot.layouts.find(row => row.tab_id === pane.tab_id);
  return (!layout?.zoomed || layout.focused_pane_id === paneId)
    && (!layout?.panes.length || layout.panes.some(row => row.pane_id === paneId));
}

function includeTab(tabs: readonly FapTab[], id?: string, harness?: string, title?: string): readonly FapTab[] {
  return !id || tabs.some(tab => tab.id === id) ? tabs : [...tabs, { id, harness, title }];
}

function fromAddress(link: FapSurfaceLink | null): Surface {
  return { link: link ?? {}, open: link !== null, tabs: includeTab([], link?.threadId, link?.harness) };
}

function replaceAddress(link: FapSurfaceLink | null) {
  const search = pageSearch();
  const next = link ? writeFapParams(search, link) : stripFapParams(search);
  if (next !== search) window.history.replaceState(window.history.state, "", pageAddress(window.location.pathname, next, window.location.hash));
}

/** A tab is only a local view. Closing one never closes or interrupts its worker. */
export function useFapSurface(scope: string | undefined, locked: boolean | null) {
  const [surface, setSurface] = useState(() => fromAddress(readFapLink(pageSearch())));
  const last = useRef(surface);
  const publish = useCallback((next: Surface, write = true) => {
    last.current = next;
    setSurface(next);
    if (write) replaceAddress(next.open ? next.link : null);
  }, []);
  const changed = surface.scope !== undefined && surface.scope !== scope;
  const open = surface.open && !changed;
  useEffect(() => {
    if (surface !== last.current) return;
    if (changed || (locked === true && (surface.scope || surface.previous))) publish(fromAddress(null), surface.open);
    else if (open && scope && !surface.scope) {
      const { link, previous } = surface;
      const tabs = previous?.scope === scope ? includeTab(previous.tabs, link.threadId, link.harness) : surface.tabs;
      publish({ open, scope, link, tabs }, false);
    }
  }, [surface, open, scope, changed, locked, publish]);

  const close = useCallback(() => {
    if (last.current.open) publish({ ...last.current, open: false });
  }, [publish]);
  const toggle = useCallback(() => {
    if (last.current.open) return close();
    const saved = last.current.scope === scope ? last.current : fromAddress(null);
    publish({ ...saved, open: true, scope });
  }, [close, publish, scope]);

  const navigate = useCallback((threadId: string | undefined, harness?: string, title?: string, tasks = false) => {
    const current = last.current;
    if (!current.open || (current.scope && current.scope !== scope)) return;
    const link = { cwd: current.link.cwd, threadId, harness: harness ?? current.link.harness, ...(tasks && { tasks: true as const }) };
    const tabs = includeTab(current.tabs, threadId, harness, title);
    publish({ link, open: true, scope, tabs });
  }, [scope, publish]);
  const dismiss = useCallback((id: string) => {
    const current = last.current;
    const index = current.tabs.findIndex(tab => tab.id === id);
    if (index < 0 || !current.open || current.scope !== scope) return;
    const tabs = current.tabs.filter(tab => tab.id !== id);
    const neighbor = tabs[index] ?? tabs[index - 1];
    const link = current.link.threadId === id
      ? { cwd: current.link.cwd, threadId: neighbor?.id, harness: neighbor?.harness } : current.link;
    publish({ ...current, link, tabs });
  }, [scope, publish]);
  const pop = useCallback((search: string) => {
    const link = readFapLink(search);
    const current = last.current;
    if (link) {
      const previous = current.scope ? { scope: current.scope, tabs: current.tabs } : current.previous;
      publish({ ...fromAddress(link), ...(previous && { previous }) }, false);
    } else if (current.open) publish({ ...current, open: false }, false);
  }, [publish]);

  return { open, link: surface.link, tabs: surface.tabs, close, toggle, navigate, dismiss, pop };
}
