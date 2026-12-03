/**
 * The order of the PCs in the sidebar, as the user arranged them on this device. Nothing goes to the
 * server, as with hidden PCs (lib/hiddenMachines.ts): each device keeps its own order.
 */

import { useSyncExternalStore } from "react";
import { serverIdOfPath, shellMode } from "./shellMode.ts";

interface HasId { id: string }

/**
 * Kept in a key of its own, as the hidden PCs are (`ovis:hidden-pcs`), never in ovis:settings: a tab
 * still on an older version rewrites that record whole and would erase a field it does not know
 * (docs/development.md, Stored-format changes).
 */
export const MACHINE_ORDER_KEY = "ovis:pc-order";

/**
 * The key of this page's order. The ids are the page's own (`local` is the PC whose page is open), so a
 * page hosted for one PC keeps its order apart from another's on the same origin, as a PC's fold does
 * (MachineHeader.tsx collapsedKey).
 */
export function machineOrderKey(page: { relayShell: boolean; pathname: string } = { relayShell: shellMode() === "relay", pathname: window.location.pathname }): string {
  const server = page.relayShell ? serverIdOfPath(page.pathname) : null;
  return server === null ? MACHINE_ORDER_KEY : `${MACHINE_ORDER_KEY}:${server}`;
}
/**
 * Room for every PC a roster can hold (the account directory takes 100, plus PCs added over SSH):
 * a cut-off order would lose a move past its end. The cap only bounds a damaged stored value.
 */
export const MACHINE_ORDER_MAX = 256;

export function parseMachineOrder(raw: string | null): string[] {
  let value: unknown;
  try { value = raw === null ? [] : JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 200))].slice(0, MACHINE_ORDER_MAX);
}

const listeners = new Set<() => void>();
let cache: { raw: string | null; ids: string[] } = { raw: null, ids: [] };
let unsaved: string[] | null = null;

export function readMachineOrder(): string[] {
  if (unsaved !== null) return unsaved;
  let raw: string | null = null;
  try { raw = window.localStorage.getItem(machineOrderKey()); } catch {}
  if (raw !== cache.raw) cache = { raw, ids: parseMachineOrder(raw) };
  return cache.ids;
}

export function setMachineOrder(ids: readonly string[]): void {
  const kept = [...new Set(ids)].slice(0, MACHINE_ORDER_MAX);
  try {
    window.localStorage.setItem(machineOrderKey(), JSON.stringify(kept));
    unsaved = null;
  } catch {
    // a full or blocked storage keeps the order for this page until it is reloaded
    unsaved = kept;
  }
  for (const listener of listeners) listener();
}

export function subscribeMachineOrder(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== machineOrderKey() && event.key !== null) return;
    unsaved = null;
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(listener); window.removeEventListener("storage", onStorage); };
}

export function useMachineOrder(): string[] {
  return useSyncExternalStore(subscribeMachineOrder, readMachineOrder, () => []);
}

/**
 * The PCs in the stored order. A PC the order does not name yet (one added since) keeps its place
 * after the ones it names, in the roster's own order; with no stored order the roster's stands.
 */
export function orderMachines<T extends HasId>(machines: readonly T[], order: readonly string[]): T[] {
  if (order.length === 0) return [...machines];
  const rank = new Map(order.map((id, index) => [id, index]));
  return machines
    .map((machine, index) => ({ machine, index, rank: rank.get(machine.id) ?? order.length + index }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.machine);
}

/**
 * The whole roster's order after one PC moves one place up (-1) or down (1) among the PCs shown. A
 * hidden PC keeps its place among the others; null when the PC is already at that end.
 */
export function machineOrderMoved(roster: readonly HasId[], order: readonly string[], shown: readonly HasId[], id: string, direction: -1 | 1): string[] | null {
  const visible = orderMachines(shown, order).map((machine) => machine.id);
  const index = visible.indexOf(id);
  const neighbour = index < 0 ? undefined : visible[index + direction];
  if (neighbour === undefined) return null;
  return machineOrderDropped(roster, order, id, neighbour, direction === 1 ? "after" : "before");
}

/**
 * The whole order with one PC placed before or after another; null when nothing moves. A PC the order
 * names that is not in the roster now (an account PC that is off) keeps its place in it.
 */
export function machineOrderDropped(roster: readonly HasId[], order: readonly string[], id: string, target: string, side: "before" | "after"): string[] | null {
  if (id === target) return null;
  const present = orderMachines(roster, order).map((machine) => machine.id);
  if (!present.includes(id) || !present.includes(target)) return null;
  const named = new Set(order);
  const all = [...new Set(order), ...present.filter((other) => !named.has(other))];
  const rest = all.filter((other) => other !== id);
  const at = rest.indexOf(target) + (side === "after" ? 1 : 0);
  const next = [...rest.slice(0, at), id, ...rest.slice(at)];
  return next.every((other, index) => other === all[index]) ? null : next;
}
