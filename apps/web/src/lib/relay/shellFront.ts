import { matchesDirectoryTarget } from "../../../../../next/bridge/lib/account/myPcs.ts";
import { keepFinding, keptOpenFailure } from "./keptPcFacts.ts";
import { serverScopePath } from "../../../../../next/bridge/lib/shellMode.ts";
import type { RelayDevice } from "../../../../../next/bridge/lib/relay/device.ts";
import type { RelayShellState } from "../../../../../next/bridge/lib/relay/shellState.ts";
import type { RelayTransport } from "../../../../../next/bridge/lib/relay/transport.ts";
import { PC_LIST_URL, firstTabVisit, markTabVisited, issueLaunch, setShellRoute, shellRoute } from "../../../../../next/bridge/lib/relay/shellRoute.ts";
import { CHECK_GAP_MS } from "./pcSweepOpen.ts";
import type { ProbeTarget } from "../../../../../next/bridge/lib/relay/pcStatus.ts";
import { ACCOUNT_READ_WAIT_MS } from "../../../../../next/bridge/lib/relay/pcHub.ts";
import { accountOpenablePcs, lastFirst, openablePcs, pcOpenability } from "./pcPick.ts";
import { PAGE_LEAVING_EVENT } from "../paneLifetime.ts";
import type { LaunchTarget, ShellPorts } from "./shellPorts.ts";

/**
 * A launch whose saved PC turned out off on its own page goes on at the front page with the account's PCs, as it would
 * have had the check said so in time: the return command belongs to the following history entry.
 */
export function keepLaunchTried(tried: readonly string[]): void { setShellRoute({ tried }); }
export function launchTried(): readonly string[] { return shellRoute().tried ?? []; }

/** How many saved PCs a launch asks, and how long it waits for one to answer before it opens none (My PCs lists them). */
const LAUNCH_PCS = 4;
const LAUNCH_WAIT_MS = 4_000;

function launchOrder(devices: readonly RelayDevice[], opens: boolean, last: string | null, signedIn = false, resumed = false): RelayDevice[] | null {
  try {
    const first = firstTabVisit();
    markTabVisited();
    if (!(opens && (first || signedIn || resumed))) return null;
    const tried = resumed ? launchTried() : [];
    if (!resumed) keepLaunchTried([]);
    return lastFirst(openablePcs(devices).filter((device) => !tried.includes(device.server_id)), last).slice(0, LAUNCH_PCS);
  } catch { return null; }
}

/**
 * The shell's front page and its launch: what the first front page of a launch opens, the checks it asks of the PCs
 * it may open, Check again, and the move to another PC when the page's own goes away. Over the shell's ports
 * (ShellPorts): the shell keeps every value these read and write.
 */
export function createShellFront(p: ShellPorts) {
  const { navigate, replace } = p;
  /**
   * The launch's turn for the account's PCs, once its read landed: one this device may open by itself (accountOpenablePcs)
   * goes as a saved one does, on its own page. True where the front page is not the launch's to draw any more.
   */
  const launchAccount = async (devices: readonly RelayDevice[]): Promise<boolean> => {
    const view = p.account.state;
    if (view?.kind === "signed-in") p.accountTried = true;
    p.accountLaunch = false; p.launchCard = null;
    const opensOwner = p.account.signedInAs?.account ?? null;
    const opens = opensOwner === null ? [] : lastFirst(accountTargets(devices, p.launchResumed ? launchTried() : []), p.lastPc).slice(0, LAUNCH_PCS)
      .map((target): LaunchTarget => ({ server_id: target.server_id, target, source: "directory", owner: opensOwner, openable: true }));
    if (opens.length > 0) {
      const loaded = p.entries, asking: RelayShellState = { kind: "connecting", name: opens[0]?.target.name ?? null };
      p.launchAsked = [...p.launchAsked, ...opens.map((item) => item.server_id)];
      p.show(asking);
      const found = await reachable(opens);
      if (p.entries !== loaded || p.shown !== asking) return true;
      const chosen = found === null ? undefined : opens.find((item) => item.server_id === found);
      if (chosen !== undefined && directoryRowEligible(chosen) && !p.launchStays()) { await leaveFor(chosen.server_id); return true; }
      if (found === null && p.account.signedInAs?.account === opensOwner) p.noneOnline = true;
    }
    if (view?.kind === "signed-in" && !p.launchStays()) {
      p.waitingPc = true;
      p.waitingPcName = (view.pcs ?? []).find((row) => !row.paired)?.name ?? null;
    }
    return false;
  };
  const showFront = async (): Promise<void> => {
    const before = p.shown;
    const [devices] = await Promise.all([p.store.list(), p.lastRead]);
    if (p.shown !== before) return;
    if (devices.length > 0 || p.account.state?.kind === "signed-in") p.keepSaved();
    const order = p.left || p.launched || p.launchStays() || p.frontMoved ? null : launchOrder(devices, p.launching, p.lastPc, p.signedInNow, p.launchResumed);
    if (order !== null || (p.signedInNow && !p.accountTried && !p.left && !p.launchStays() && !p.frontMoved)) p.accountLaunch = true;
    if (order !== null && order.length > 0) {
      p.launched = true;
      p.launchAsked = order.map(pc => pc.server_id);
      const loaded = p.entries, asking: RelayShellState = { kind: "connecting", name: order[0]?.name ?? null };
      p.show(asking);
      const pc = await reachable(order.map((device): LaunchTarget => ({ server_id: device.server_id, target: device, source: "saved" })));
      if (p.entries !== loaded || p.shown !== asking) { p.accountLaunch = false; return; }
      if (pc !== null && !p.launchStays()) { await leaveFor(pc); }
      p.noneOnline = pc === null || keptOpenFailure(pc) !== undefined;
    } else if (order !== null && p.launchResumed) p.noneOnline = true;
    if (p.left) return;
    p.launched = p.launched || order !== null;
    if (p.accountLaunch && (p.launchStays() || p.frontMoved)) { p.accountLaunch = false; }
    if (p.accountLaunch) {
      const view = p.account.state;
      const unread = p.account.enabled && (!p.accountRead || view?.kind === "signing-in" || (view?.kind === "signed-in" && view.pcs === null && view.error === null));
      // the account did not answer in time: the front page says so, and the launch goes on once the read lands
      const late = unread && p.accountUnanswered;
      if (unread && !late && p.launchCard === null) {
        p.launchCard = { kind: "connecting", name: null };
        const card = p.launchCard;
        p.show(card);
        // an account service that never answers holds no launch: the front page then says it did not
        setTimeout(() => { if (p.shown === card && !p.left) { p.accountUnanswered = true; void showFront(); } }, ACCOUNT_READ_WAIT_MS);
        return;
      }
      if (unread && !late && p.shown === p.launchCard) return;
      if (!late && await launchAccount(devices)) return;
    }
    const view = p.account.state;
    p.waitingPc = p.waitingPc && devices.length === 0 && view?.kind === "signed-in" && (view.pcs ?? []).some((row) => !row.paired);
    if (window.location.pathname === "/" && !window.location.hash && (devices.length > 0 || view?.kind === "signed-in")) {
      window.history.replaceState(window.history.state, "", PC_LIST_URL);
    }
    p.show({ ...(devices.length ? { kind: "list", devices } : { kind: "empty", ...(p.waitingPc ? { waitPc: true as const, ...(p.waitingPcName === null ? {} : { offPc: p.waitingPcName }) } : {}) }), account: p.accountDrawn(), ...(p.noneOnline ? { noneOnline: true as const } : {}) });
    const targets = [...devices, ...p.accountProbeTargets()];
    if (targets.length > 0) {
      if (!p.checked) {
        p.checked = true;
        const statuses = p.sweep.status;
        if (targets.some((pc) => !statuses.has(pc.server_id))) void p.sweep.check();
        else p.sweep.arm();
      } else if (globalThis.document?.visibilityState !== "hidden") {
        void p.sweep.checkIfDue();
      }
    }
  };
  const currentDirectoryTarget = (item: Extract<LaunchTarget, { source: "directory" }>): ProbeTarget | undefined => {
    const view = p.account.state;
    if (p.account.signedInAs?.account !== item.owner || view?.kind !== "signed-in") return undefined;
    const row = view.pcs?.find((pc) => pc.server_id === item.server_id && !pc.paired && pc.join !== undefined);
    if (row?.join === undefined) return undefined;
    if (item.openable && !pcOpenability(row, { keyed: p.account.openKey !== null }).open) return undefined;
    const candidate: ProbeTarget = { server_id: row.server_id, server_public_key: row.join.server_public_key, relay: row.join.relay, name: row.name };
    return p.account.directory.some((pc) => matchesDirectoryTarget(pc, candidate)) ? candidate : undefined;
  };
  const directoryTargetLive = (item: LaunchTarget): boolean =>
    item.source !== "directory"
    || (p.account.signedInAs?.account === item.owner
      && p.account.state?.kind === "signed-in"
      && p.account.directory.some((pc) => matchesDirectoryTarget(pc, item.target)));
  const directoryRowEligible = (item: LaunchTarget): boolean =>
    item.source !== "directory" || currentDirectoryTarget(item) !== undefined;
  const automaticTarget = (item: LaunchTarget): boolean => keptOpenFailure(item.server_id) === undefined;
  const reachable = async (asked: readonly LaunchTarget[], pressed = false): Promise<string | null> => {
    const order = pressed ? asked : asked.filter(automaticTarget);
    const checks = checksOf(order, pressed ? "front" : "launch");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"pending">((resolve) => { timer = setTimeout(() => resolve("pending"), LAUNCH_WAIT_MS); });
    let found: string | null = null;
    for (const [index, check] of checks.entries()) {
      const result = await Promise.race([check, late]);
      const item = order[index];
      if (item === undefined || !directoryRowEligible(item) || (!pressed && !automaticTarget(item))) continue;
      if (!result || (result !== "pending" && result.kind === "offline" && result.reason === "pc")) continue;
      if ((result !== "pending" && result.kind === "answered") || pressed || (item.source === "directory" && !item.openable)) {
        found = item.server_id;
        break;
      }
    }
    clearTimeout(timer);
    return found;
  };
  const checksOf = (order: readonly LaunchTarget[], where: "front" | "back" | "launch") => order.map((item) => {
    const extra = item.source === "directory"
      ? { owner: item.owner, stillListed: () => directoryTargetLive(item), replacement: () => currentDirectoryTarget(item) }
      : undefined;
    return p.sweep.checkOne(item.server_id, where, item.target, extra);
  });
  const answering = async (order: readonly LaunchTarget[], where: "front" | "back" = "back"): Promise<string | null> => {
    for (const [index, check] of checksOf(order, where).entries()) {
      if ((await check)?.kind === "answered") {
        const item = order[index];
        if (item === undefined || !directoryRowEligible(item)) continue;
        return item.server_id;
      }
    }
    return null;
  };
  const accountTargets = (devices: readonly RelayDevice[], skip: readonly string[]): ProbeTarget[] => {
    const view = p.account.state, signIn = p.account.signedInAs;
    if (view?.kind !== "signed-in" || view.pcs === null || signIn === undefined || p.account.openKey === null) return [];
    return accountOpenablePcs(view.pcs)
      .filter((pc) => !skip.includes(pc.server_id) && !devices.some((device) => device.server_id === pc.server_id && device.device_id !== null));
  };
  const candidates = (devices: readonly RelayDevice[]): LaunchTarget[] => {
    const owner = p.account.signedInAs?.account ?? null;
    return lastFirst([
      ...openablePcs(devices).map((device): LaunchTarget => ({ server_id: device.server_id, target: device, source: "saved" })),
      ...(owner === null ? [] : accountTargets(devices, []).map((target): LaunchTarget => ({ server_id: target.server_id, target, source: "directory", owner, openable: true }))),
    ], p.lastPc);
  };
  const leaveFor = async (serverId: string, pressed = false): Promise<void> => {
    const loaded = p.entries, screen = p.shown;
    const wanted = (): boolean => p.entries === loaded && p.shown === screen && !p.left && !p.launchStays() && (pressed || keptOpenFailure(serverId) === undefined);
    if (!await issueLaunch(p.decisions, { launchedPc: serverId }, wanted) || !wanted()) return;
    p.left = true; navigate(serverScopePath(serverId));
  };
  const findPc = async (picked?: string): Promise<void> => {
    if (p.left || !p.frontUp()) return;
    const loaded = p.entries, address = window.location.href;
    if (picked === undefined) keepLaunchTried([]);
    let devices = picked !== undefined && (p.shown?.kind === "list" || p.shown?.kind === "empty")
      ? (p.shown.kind === "list" ? p.shown.devices : []) : await p.store.list();
    if (p.entries !== loaded || p.left || !p.frontUp() || window.location.href !== address) return;
    const eligible = candidates(devices);
    const order = picked === undefined ? eligible.slice(0, LAUNCH_PCS) : eligible.filter(pc => pc.server_id === picked);
    if (order.length === 0) { if (picked !== undefined) await p.sweep.checkOne(picked, "front", { devices }); return; }
    const asking: RelayShellState = { kind: "connecting", name: order[0]?.target.name ?? null };
    p.show(asking);
    let moved = false;
    const move = (): void => { moved = true; };
    window.addEventListener("hashchange", move);
    window.addEventListener("popstate", move);
    let pc: string | null;
    try {
      pc = picked === undefined ? await reachable(order, true) : await answering(order, "front");
      if (picked !== undefined && pc !== null) {
        devices = await p.store.list();
        if (!candidates(devices).some(item => item.server_id === picked && item.source === order[0]?.source
          && item.target.server_public_key === order[0].target.server_public_key)) pc = null;
      }
    }
    finally { window.removeEventListener("hashchange", move); window.removeEventListener("popstate", move); }
    if (p.entries !== loaded || p.shown !== asking) return;
    const chosen = pc === null ? undefined : order.find((item) => item.server_id === pc);
    if (chosen !== undefined && directoryRowEligible(chosen) && !moved) {
      if (picked === undefined) { await leaveFor(chosen.server_id, true); return; }
      p.left = true; navigate(serverScopePath(picked)); return;
    }
    await showFront();
  };
  const moveAway = async (from: RelayTransport): Promise<void> => {
    if (p.app === null || p.transport !== from || p.last === null || p.left) return;
    keepFinding(p.last.offer.server_id, { kind: "offline", reason: "pc", at: Date.now() }, null);
    if (document.visibilityState === "hidden") return;
    if (Date.now() - p.awayCheckAt < CHECK_GAP_MS) return;
    p.awayCheckAt = Date.now();
    const here = p.last.offer.server_id;
    if (p.account.enabled) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, ACCOUNT_READ_WAIT_MS); });
      try { await Promise.race([p.account.reread(), late]); }
      finally { clearTimeout(timer); }
    }
    const devices = await p.store.list();
    const pc = await answering(candidates(devices).filter((target) => target.server_id !== here && keptOpenFailure(target.server_id) === undefined).slice(0, LAUNCH_PCS));
    if (pc === null || p.app === null || p.transport !== from || from.route !== undefined || p.left) return;
    if (!await issueLaunch(p.decisions, { launchedPc: pc }, () => p.app !== null && p.transport === from && from.route === undefined && !p.left)) return;
    p.left = true;
    keepLaunchTried([here]);
    window.dispatchEvent(new Event(PAGE_LEAVING_EVENT));
    replace(serverScopePath(pc));
  };
  return { showFront, automaticTarget, reachable, candidates, findPc, moveAway };
}
