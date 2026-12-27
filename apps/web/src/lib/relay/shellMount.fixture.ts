import type { ReactElement } from "react";
import { RelayShell, type RelayShellProps } from "../../components/RelayShell.tsx";
import { memoryAccountStore, type AccountSession } from "../../../../../packages/account/store.ts";
import type { RelayDevice, ShellDeviceStore } from "../../../../../next/bridge/lib/relay/device.ts";
import type { RelayShellMount } from "./shell.tsx";

export const SERVICE = "https://account.ovis.sh";

export { until } from "../test-helpers.ts";

export async function signedInStore(session: Partial<AccountSession> = {}) {
  const store = memoryAccountStore();
  await store.set("session", {
    service: SERVICE, account: "acct-test", provider: "github", access_token: "access",
    refresh_token: "refresh", expires_at: Date.now() + 3_600_000, ...session,
  });
  return store;
}

export function shellProps(element: ReactElement): RelayShellProps {
  let node = element;
  while (node.type !== RelayShell) node = (node.props as { children: ReactElement }).children;
  return node.props as RelayShellProps;
}

export function shellMount(rendered: ReactElement[], over: Partial<RelayShellMount>): RelayShellMount {
  // A late redraw belongs to the mount that created it, even if the next test has opened its page.
  return {
    container: {} as HTMLElement, entryUrl: "https://app.ovis.sh/", shellVersion: "0.0.0-test", label: "Test phone",
    renderApp: () => { throw new Error("the app is not expected here"); },
    createRoot: () => ({ render(element: ReactElement) { rendered.push(element); }, unmount() {} }),
    open: () => Promise.reject(new Error("no connection is expected here")),
    checkPc: async () => ({ kind: "offline", reason: "relay" }),
    reload: async () => {},
    accountService: null,
    ...over,
  };
}

/** This page lists no pairings and never keeps a device. */
export const noDevices: ShellDeviceStore = {
  async get() { return undefined; }, async list() { return []; }, async remove() {}, async removeRow() { return false; },
  async update(_serverId, change) { return change(undefined); },
};

/** A mutable pairing list, optionally notifying a waiting test of each committed change. */
export function deviceStore(devices: RelayDevice[], changed: () => void = () => {}): ShellDeviceStore {
  const index = (id: string) => devices.findIndex(device => device.server_id === id);
  const remove = (at: number) => { devices.splice(at, 1); changed(); };
  return {
    async get(id) { return devices[index(id)]; },
    async list() { return [...devices]; },
    async remove(id) { const at = index(id); if (at >= 0) remove(at); else changed(); },
    async removeRow(id, row) {
      const at = devices.findIndex(device => device.server_id === id && device.device_id === row);
      if (at < 0) return false;
      remove(at);
      return true;
    },
    async update(id, change) {
      const next = change(devices[index(id)]);
      const at = index(id);
      if (at >= 0) devices[at] = next;
      else devices.push(next);
      changed();
      return next;
    },
  };
}
