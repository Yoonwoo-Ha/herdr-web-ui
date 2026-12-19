import { useCallback, useEffect, useRef, useState } from "react";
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
}

function fromAddress(link: FapSurfaceLink | null): Surface {
  return { link: link ?? {}, open: link !== null, tabs: link?.threadId ? [{ id: link.threadId, harness: link.harness }] : [] };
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
  const changed = surface.scope !== undefined && scope !== undefined && surface.scope !== scope;
  const open = surface.open && !changed;
  useEffect(() => {
    if (surface !== last.current) return;
    if (changed || (locked === true && surface.scope !== undefined)) publish(fromAddress(null), surface.open);
    else if (open && scope && !surface.scope) publish({ ...surface, scope }, false);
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
    const tabs = !threadId || current.tabs.some(tab => tab.id === threadId) ? current.tabs
      : [...current.tabs, { id: threadId, harness, title }];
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
    if (link) publish(fromAddress(link), false);
    else if (last.current.open) publish({ ...last.current, open: false }, false);
  }, [publish]);

  return { open, link: surface.link, tabs: surface.tabs, close, toggle, navigate, dismiss, pop };
}
