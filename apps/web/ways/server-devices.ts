import { UPDATE_HEADER } from "../../../packages/wire/preferences.ts";
import type { Pc } from "../../../packages/wire/v1.ts";
import { addressRefusal } from "./address-refusal.ts";
import type { ScriptedPc } from "./server.ts";

export interface MockPairedDevice {
  id: string; label: string; role: "drive" | "watch"; created_at: string; last_seen_at: string | null; current: boolean;
  via_relay?: true; through_account?: true; not_me_waiting?: true; remote_revoke?: "allowed" | "older" | "unorderable" | "read_only";
  connection?: { route: "lan" | "tailscale" | "relay"; rtt_ms: number | null; since: string };
}
export interface MockRelayStatus {
  phase: "off" | "connecting" | "online" | "error"; blocked: "serve_only" | "identity_unreadable" | null; error: string | null; sessions: number; direct?: { on: boolean };
  pass?: { state: "ok" | "no_account" | "not_listed" | "limit" | "unavailable"; relay: string | null; enforce_at: string | null; refused: boolean };
}
export interface MockRelayUsage { session: { sent: number; received: number; seconds: number }; today: { sent: number; received: number }; last_7_days: { sent: number; received: number } }
export type MockGitHubStatus = { gh: "missing" } | { gh: "found"; accounts: { host: string; login: string; active: boolean }[] };

export interface PcDevicesState {
  authVia: "local" | "tailscale" | "device" | "token" | "open" | "relay";
  authBearer: boolean;
  ownWindow: boolean;
  healthFailed: boolean;
  /** A device that was removed here and asks to come back over Tailscale, and what was answered. */
  returning: { id: string; hostname: string; login: string | null; asked_at: string } | null;
  returningAnswers: string[];
  /** The other PCs that were added by an address, and that. */
  addresses: Readonly<Record<string, string>>;
  /** The lists of other PCs that it could not read as it started, by the names of the files it keeps them in. */
  setAside: string[];
  tokenConfigured: boolean;
  /** The access token that lets a browser in. */
  readonly token: string;
  /** The browser is let in no more: it signed out, or what let it in was revoked. */
  signedOut: boolean;
  signOutFail: boolean;
  /** One device was paired once: the gate stays closed, whatever became of it. */
  gateClosed: boolean;
  /** The PC runs the machine profile, which takes devices through its account alone. */
  machineProfile: boolean;
  accountId: string | null;
  accountProvider: string | null;
  accountAddRequired: boolean;
  accountGone: boolean;
  accountWaiting: boolean;
  accountStrict: string | null;
  accountFail: boolean;
  devices: MockPairedDevice[];
  devicesFail: boolean;
  deviceMutateFail: boolean;
  revokeFail: boolean;
  revokeAllLocalOnly: boolean;
  deviceChecks: number;
  /** So many times the list was asked for without a check, and is given or on its way. */
  deviceLists: number;
  /** A check takes so long: only then the PC reads its list. */
  checkTakes: Promise<void>;
  /** And its answer is so long on its way. */
  checkComes: Promise<void>;
  /** Who only wants the list has it as it is once this is over. */
  listTakes: Promise<void>;
  pendingCode: { code: string; id: string; expiresAt: number } | null;
  /** What pages asked it to end, as they named it. */
  pairCancels: { code?: string; id?: string }[];
  /** A device that uses the next code before the page has even shown it. */
  usesAtOnce: MockPairedDevice | null;
  pairTtlMs: number;
  pairFail: boolean;
  pairRefused: boolean;
  /** It takes the code, and the browser keeps nothing of what it says then. */
  pairInVain: boolean;
  pairRateLimited: boolean;
  pairCounter: number;
  relayApprover: boolean;
  relayStatus: MockRelayStatus | null;
  relayFail: boolean;
  /** Its list of devices cannot be read, so that it gives up no name of the relay. */
  relayKeepsName: boolean;
  /** How often it got another name on the relay. */
  relayNames: number;
  /** Why it does not start, as the host tells it: off, with the reason, and answer 500. */
  relayStartError: string | null;
  /** It answers before its relay is there, which is until this is false. */
  relayWaits: boolean;
  relayUsage: MockRelayUsage;
  auditPath: string;
  auditError: { code: string } | null;
  machineFail: string | null;
  addressPcRefusal: string | null;
  /** the PCs added by address let this one in by its Tailscale login, and need no code */
  addressPcOwnTailnet: boolean;
  addressPcAdds: { address: string; code: string }[];
  /** What it says to who adds a PC over SSH, each once and not before it `comes`, and what was asked for. One with no `body` lets the PC in. */
  sshAnswers: { status?: number; body?: object; comes?: Promise<void> }[];
  sshAdds: { destination: string; install?: boolean }[];
  /** The PCs it knows of, as apps/host/services/machines/ssh-candidates.ts tells them; null for one that tells nobody. */
  sshCandidates: { name: string; destination: string; detail: string | null; source: "ssh_config" | "tailscale"; tailnet?: string }[] | null;
  githubStatus: MockGitHubStatus;
  githubStatusFail: boolean;
  githubSignInFail: boolean;
  githubSignIns: number;
}

export function createDevicesState(): PcDevicesState {
  return {
    authVia: "local", authBearer: false, ownWindow: true, healthFailed: false, addresses: {}, setAside: [], returning: null, returningAnswers: [], tokenConfigured: false, token: "a token/of the PC", signedOut: false, signOutFail: false, gateClosed: false, machineProfile: false,
    accountId: null, accountProvider: null, accountAddRequired: false, accountGone: false, accountWaiting: false, accountStrict: null, accountFail: false,
    devices: [], devicesFail: false, deviceMutateFail: false, revokeFail: false, revokeAllLocalOnly: false, deviceChecks: 0, deviceLists: 0, checkTakes: Promise.resolve(), checkComes: Promise.resolve(), listTakes: Promise.resolve(),
    pendingCode: null, pairCancels: [], usesAtOnce: null, pairTtlMs: 600_000, pairFail: false, pairRefused: false, pairInVain: false, pairRateLimited: false, pairCounter: 0, relayApprover: true,
    relayStatus: { phase: "off", blocked: null, error: null, sessions: 0, direct: { on: false } }, relayFail: false, relayKeepsName: false, relayNames: 0, relayStartError: null, relayWaits: false,
    relayUsage: { session: { sent: 0, received: 0, seconds: 0 }, today: { sent: 0, received: 0 }, last_7_days: { sent: 0, received: 0 } },
    auditPath: "/home/me/.ovis/audit.jsonl", auditError: null,
    machineFail: null, addressPcRefusal: null, addressPcOwnTailnet: false, addressPcAdds: [], sshCandidates: null, sshAnswers: [], sshAdds: [],
    githubStatus: { gh: "found", accounts: [] }, githubStatusFail: false, githubSignInFail: false, githubSignIns: 0,
  };
}

const NO_STORE = { "cache-control": "no-store" };
const fail = (status: number, code: string, message: string, extra: Record<string, string> = {}): Response =>
  Response.json({ error: { code, message } }, { status, headers: { ...NO_STORE, ...extra } });
const ADDR_ERR: Readonly<Record<string, [string, number]>> = {
  address: ["Enter only that PC's Ovis address, starting with https://", 400], target: ["That address cannot be another PC's Ovis.", 400],
  code: ["Type the six-digit code that PC shows.", 400], wrong_code: ["That code is wrong, spent or expired. Show a new code on that PC and type it.", 400],
  waiting: ["That PC refuses codes for a while after wrong ones. Wait a minute, then try again.", 429], unreachable: ["No PC answered at that address. Check it, and that Ovis runs there.", 502],
  not_ovis: ["No Ovis that pairs devices answered at that address. Update Ovis there, or check the address.", 502], added: ["That PC is already added.", 409],
  self: ["That address is this PC's own Ovis.", 400],
};

/** What /api/health says of who asks and how they got in; `owner`: whether they are told of the runtime too, as apps/host/routes/health-routes.ts has it. */
export function accessOf({ dev: d, watch: watches, preferences403 }: ScriptedPc): { owner: boolean; told: object } {
  const watch = watches || preferences403;
  const auth = d.signedOut ? { required: true, authenticated: false }
    : { required: false, authenticated: true, via: d.authVia, role: watch ? "watch" : "drive", ...(d.authBearer ? { bearer: true } : {}), ...(d.ownWindow ? { own_window: true } : {}) };
  const security = d.signedOut ? undefined : { token_configured: d.tokenConfigured, pairing_gate: d.devices.length > 0 || d.gateClosed ? "closed" : "open", bind_scope: "loopback", observed_ingress: d.authVia === "relay" ? "relay" : "direct", public_exposure: "unknown" };
  return { owner: !d.signedOut && !watch && d.authVia !== "open", told: { ok: true, auth, ...(security ? { security } : {}), ...(d.relayStatus ? { relay: d.relayStatus } : {}), web_ui: { boot_id: "boot-1", server_id: "srv-own-1234" } } };
}

/** What the machine profile has no use for, or lets nobody do: apps/host/services/machines/machine-profile.ts `machineRouteRestricted`. */
const notOfMachine = (path: string, method: string): boolean => path === "/api/machines" || path === "/api/pc-links" ? method !== "GET"
  : /^\/api\/(?:herdr\/update$|runtime(?:\/|$)|access\/tailscale\/|fleet(?:\/|$)|machines(?:\/|$)|devices\/pair(?:\/start)?$|agent-skills$|audit$|relay\/direct$)/.test(path);
/** The device that asks is let in no more: what it had open ends, as the PC does with whoever is revoked. */
function gone(own: ScriptedPc): void { if (own.dev.authVia === "device" || own.dev.authVia === "relay" || own.dev.authVia === "open") { own.dev.signedOut = true; own.cut(); } }
/** Six digits as the PC makes them, and the name it has for them itself, by which a page that got a link ends it. */
function begin(d: PcDevicesState): NonNullable<PcDevicesState["pendingCode"]> {
  d.pairCounter += 1;
  const made = { code: String(100_000 + d.pairCounter * 123).slice(0, 6), id: d.pairCounter.toString(16).padStart(32, "0"), expiresAt: Date.now() + d.pairTtlMs };
  d.pendingCode = d.usesAtOnce ? null : made;
  if (d.usesAtOnce) d.devices = [...d.devices, d.usesAtOnce];
  d.usesAtOnce = null;
  return made;
}

/** Handles /api/auth, /api/account/status, /api/devices*, /api/audit, /api/relay*, /api/machines/address, and /api/workspace/github/* matching real host refusals and headers. */
export async function handleDevicesApi(request: Request, pathname: string, query: URLSearchParams, pcs: ReadonlyMap<string, ScriptedPc>): Promise<Response | null> {
  const own = pcs.get("")!, d = own.dev;
  const hasMachine = request.headers.get("x-herdr-machine") === "1", hasUpdate = request.headers.get(UPDATE_HEADER) === "1";

  // a browser that is let in no more is told so whatever it asks, but for this and what lets it in again
  if (d.signedOut && pathname.startsWith("/api/") && pathname !== "/api/health" && pathname !== "/api/auth" && pathname !== "/api/devices/pair") return fail(401, "token_required", "Sign in to use this PC");
  if (d.machineProfile && notOfMachine(pathname, request.method)) return fail(409, "machine_profile", "This control is unavailable in the machine profile");

  // Remote or local GitHub CLI routes (/api/workspace/github/* or /api/machines/:id/workspace/github/*)
  const ghMatch = /^(?:\/api\/machines\/([^/]+)\/|\/api\/)workspace\/github\/(status|sign-in)$/.exec(pathname);
  if (ghMatch) {
    const targetId = ghMatch[1] ? decodeURIComponent(ghMatch[1]) : "", op = ghMatch[2]!;
    if (request.headers.get("sec-fetch-site") === "cross-site") return fail(403, "cross_site", "GitHub's sign-in is read from this app");
    if (own.watch) return fail(403, "read_only", "this device can only watch");
    if (targetId && request.method !== "GET" && !hasMachine) return fail(403, "invalid_machine_request", "Use PC controls from this app");
    const target = pcs.get(targetId);
    if (!target || target.off) return fail(502, "machine_unavailable", "The connection to the PC was interrupted");
    if (target.watch) return fail(403, "read_only", "this device can only watch");
    if (op === "status") {
      if (request.method !== "GET") return fail(400, "method_not_allowed", "use GET");
      if (target.dev.githubStatusFail) return fail(500, "gh_failed", "Couldn't read gh");
      return Response.json(target.dev.githubStatus, { headers: { "cache-control": "private, no-store" } });
    }
    if (request.method !== "POST") return fail(400, "method_not_allowed", "use POST");
    if (target.dev.githubSignInFail) return fail(500, "sign_in_failed", "Couldn't open sign-in tab");
    if (target.dev.githubStatus.gh === "missing") return fail(409, "gh_missing", "GitHub CLI (gh) is not installed on this PC");
    target.dev.githubSignIns += 1;
    const paneId = `gh-signin-${target.dev.githubSignIns}`, wsId = `gh-ws-${target.dev.githubSignIns}`;
    const pcEntity = target.entities.get("pc") as Pc | undefined;
    if (pcEntity) target.put({ kind: "pane", id: paneId, agent: null, status: "idle", title: "GitHub sign-in", folder: "/home/me" }, { kind: "tab", id: `${paneId}-t`, name: "GitHub sign-in", shape: { pane: paneId }, alone: null }, { kind: "workspace", id: wsId, name: "GitHub sign-in", folder: "/home/me", panes: [paneId], tabs: [`${paneId}-t`] }, { ...pcEntity, workspaces: [...pcEntity.workspaces, wsId] });
    return Response.json({ pane_id: paneId, workspace_id: wsId });
  }

  // Relay usage (local or remote PC)
  const usageMatch = /^(?:\/api\/machines\/([^/]+)\/|\/api\/)relay\/usage$/.exec(pathname);
  if (usageMatch) {
    const target = pcs.get(usageMatch[1] ? decodeURIComponent(usageMatch[1]) : "");
    if (!target || target.off) return fail(502, "machine_unavailable", "The connection to the PC was interrupted");
    return Response.json(target.dev.relayUsage, { headers: NO_STORE });
  }

  if (pathname === "/api/auth" && request.method === "POST") {
    const { token } = await request.json() as { token?: unknown };
    if (token !== d.token) return fail(401, "invalid_token", "Token does not match");
    Object.assign(d, { signedOut: false, authVia: "token" });
    return new Response(null, { status: 204 });
  }
  if (pathname === "/api/auth" && request.method === "DELETE") {
    if (d.authVia === "relay") return fail(403, "device_key_required", "Relay access uses a paired device key");
    if (d.signOutFail) return fail(500, "internal_error", "Sign-out failed");
    d.signedOut = true;
    return new Response(null, { status: 204 });
  }

  if (pathname === "/api/account/status" && request.method === "GET") {
    if (own.watch) return fail(403, "read_only", "this device can only watch");
    if (d.authVia === "open") return fail(403, "owner_only", "Manage the account from this PC itself, or from a paired device.");
    if (d.accountStrict) return Response.json({ error: { code: "strict", reason: d.accountStrict, message: d.accountStrict } }, { status: 403, headers: NO_STORE });
    if (d.accountFail) return fail(500, "internal_error", "Account status failed");
    return Response.json({
      account: d.accountId, ...(d.accountProvider ? { account_provider: d.accountProvider } : {}),
      ...(d.accountAddRequired ? { pc_add_required: true } : {}), ...(d.accountGone ? { account_gone: true } : {}),
      members: d.accountId ? 1 : 0, unlinked: [], own_word: [], removals: [], adds: [], blocked: [], enrolling: false, blocked_all: false,
      mailbox: { last_pull_at: null, error: null }, waiting_for_add: d.accountWaiting,
    }, { headers: NO_STORE });
  }

  if (pathname === "/api/audit") {
    if (request.method !== "GET") return fail(405, "method_not_allowed", "use GET");
    if (!d.ownWindow) return fail(403, "local_required", "Read the remote action log on this PC: run ovis audit there.");
    return Response.json({ path: d.auditPath, last_error: d.auditError }, { headers: NO_STORE });
  }

  if (pathname === "/api/machines" && request.method === "GET") return Response.json({ machines: Object.entries(d.addresses).map(([id, address]) => ({ id, kind: "address", address })) });
  if (pathname === "/api/machines/settings" && request.method === "GET") return Response.json(d.setAside.length > 0 ? { set_aside: d.setAside } : {});
  if (pathname === "/api/machines/ssh-candidates" && request.method === "GET") return own.watch ? fail(403, "read_only", "this device can only watch") : d.authVia === "open" || d.authVia === "relay" ? fail(403, "owner_only", "See the PCs this PC knows on this PC itself, or from a device paired with it directly.") : d.sshCandidates ? Response.json({ pcs: d.sshCandidates }, { headers: NO_STORE }) : fail(404, "not_found", "Unknown PC endpoint");
  if (pathname === "/api/machines/ssh" && request.method === "POST") {
    if (!hasMachine) return fail(403, "invalid_machine_request", "Use PC controls from this app");
    if (!hasUpdate) return fail(403, "forbidden", "Only the owner's own signed-in or paired devices can change this PC's PCs, from this app's own page.");
    if (own.watch) return fail(403, "read_only", "this device can only watch");
    if (d.authVia === "open" || d.authVia === "relay") return fail(403, "owner_only", "Add a PC over SSH on this PC itself, or from a device paired with it directly.");
    const asked = await request.json() as { destination: string; install?: boolean };
    d.sshAdds.push(asked);
    const said = d.sshAnswers.shift();
    await said?.comes;
    if (said?.body) return Response.json(said.body, { status: said.status ?? 200 });
    const id = `ssh-${d.sshAdds.length}`, name = asked.destination.replace(/^.*@|:\d+$/g, ""), pcEntity = own.entities.get("pc") as Pc | undefined;
    if (pcEntity) own.put({ ...pcEntity, others: [...(pcEntity.others ?? []), { id, name, way: "ssh" }] });
    return Response.json({ machine: { id, name, kind: "ssh", state: "connected" } }, { status: 201 });
  }
  if (pathname === "/api/machines/address" && request.method === "POST") {
    if (!hasMachine) return fail(403, "invalid_machine_request", "Use PC controls from this app");
    if (!hasUpdate) return fail(403, "forbidden", "Only the owner's own signed-in or paired devices can change this PC's PCs, from this app's own page.");
    if (own.watch) return fail(403, "read_only", "this device can only watch");
    if (d.authVia === "open" || d.authVia === "relay") return fail(403, "owner_only", "Add a PC by its address on this PC itself, or from a device paired with it directly.");
    const body = await request.json().catch(() => null) as { address?: unknown; code?: unknown } | null;
    if (!body || typeof body.address !== "string") return fail(400, "invalid_body", "Expected an address and a code");
    if (d.addressPcRefusal) { const [msg, st] = ADDR_ERR[d.addressPcRefusal] ?? ["Failed", 400]; return fail(st, `address_pc_${d.addressPcRefusal}`, msg); }
    const addr = body.address.trim(), code = typeof body.code === "string" ? body.code.trim() : "", no = addressRefusal(addr, code) ?? (code === "" && !d.addressPcOwnTailnet ? "code" : null);
    if (no) { const [msg, st] = ADDR_ERR[no]!; return fail(st, `address_pc_${no}`, msg); }
    d.addressPcAdds.push({ address: addr, code });
    const host = new URL(addr).hostname.split(".")[0] || "remote-pc";
    const id = `addr-${d.addressPcAdds.length}`, pcEntity = own.entities.get("pc") as Pc | undefined;
    if (pcEntity) own.put({ ...pcEntity, others: [...(pcEntity.others ?? []), { id, name: host, way: "address" }] });
    return Response.json({ machine: { id, name: host, kind: "remote", state: "connected" } }, { status: 201 });
  }

  if (pathname === "/api/relay" || pathname.startsWith("/api/relay/")) {
    if (pathname === "/api/relay" && request.method === "GET" && d.relayStatus?.phase === "connecting" && !d.relayWaits) d.relayStatus = { ...d.relayStatus, phase: "online" };
    if (pathname === "/api/relay" && request.method === "GET") return d.relayStatus ? Response.json(d.relayStatus, { headers: NO_STORE }) : fail(404, "not_found", "no relay");
    if (request.method !== "POST") return fail(405, "method_not_allowed", "Use GET for status and POST for relay actions.");
    if (!hasUpdate) return fail(403, "invalid_relay_request", "Use the relay controls from this app.");
    if (own.watch) return fail(403, "read_only", "this device can only watch");
    if (d.authVia === "relay") return fail(403, "local_required", "Control the relay from a direct connection to this PC.");
    if (!d.relayStatus) return fail(404, "not_found", "no relay");
    if (d.relayFail) return fail(500, "internal_error", "Relay action failed");
    const op = pathname.slice("/api/relay/".length);
    if (op === "start") {
      if (d.relayStatus.blocked) return Response.json(d.relayStatus, { status: 409, headers: NO_STORE });
      if (d.relayStartError !== null) { d.relayStatus = { ...d.relayStatus, phase: "off", error: d.relayStartError }; return Response.json(d.relayStatus, { status: 500, headers: NO_STORE }); }
      d.gateClosed = true;
      // whoever was let in only while no device was paired is out
      if (d.authVia === "open") gone(own);
      d.relayStatus = { ...d.relayStatus, phase: d.relayWaits ? "connecting" : "online", error: null }; return Response.json(d.relayStatus, { headers: NO_STORE });
    }
    if (op === "stop") { d.relayStatus = { ...d.relayStatus, phase: "off", sessions: 0 }; return Response.json(d.relayStatus, { headers: NO_STORE }); }
    if (op === "direct") {
      const b = await request.json().catch(() => null) as { on?: unknown } | null;
      if (typeof b?.on !== "boolean") return fail(400, "invalid_relay_direct", "Send { on: true } or { on: false }.");
      d.relayStatus = { ...d.relayStatus, direct: { on: b.on } }; return Response.json(d.relayStatus, { headers: NO_STORE });
    }
    if (op === "reset-identity") {
      if (d.accountId !== null && !d.ownWindow) return fail(403, "local_required", "Resetting the relay identity is done at that PC");
      if (d.relayStatus.blocked === "serve_only") return Response.json(d.relayStatus, { status: 409, headers: NO_STORE });
      if (d.relayKeepsName) return fail(503, "gate_unavailable", "Cannot reset the relay identity while this PC's paired device registry is unreadable.");
      d.relayNames += 1;
      if (d.devices.some((one) => one.current && one.via_relay)) gone(own);
      d.devices = d.devices.filter((one) => !one.via_relay);
      d.accountId = d.accountProvider = null;
      d.relayStatus = { ...d.relayStatus, blocked: null, phase: d.relayStatus.phase === "off" ? "off" : "online", error: null };
      return Response.json(d.relayStatus, { headers: NO_STORE });
    }
    if (op === "offer") {
      // for an account only, whatever its relay does; and one that says `new` never carries the code another window shows
      if (d.machineProfile && !request.headers.has("x-ovis-expect-account")) return fail(409, "machine_profile", "This machine takes new devices through its account: add one with `ovis add`.");
      if (d.relayStatus.phase === "off" || d.relayStatus.blocked) return fail(409, "relay_off", "Start the relay before pairing.");
      const { code, id, expiresAt } = d.pendingCode && d.pendingCode.expiresAt > Date.now() && request.headers.get("x-ovis-pairing") !== "new" ? d.pendingCode : begin(d);
      return Response.json({ url: `https://app.ovis.sh/s/srv123/#offer=${Buffer.from(JSON.stringify({ v: 1, code })).toString("base64url")}`, expires_at: new Date(expiresAt).toISOString(), pairing: { id } }, { headers: NO_STORE });
    }
    return fail(405, "method_not_allowed", "Unknown relay action.");
  }

  if (pathname === "/api/devices" || pathname.startsWith("/api/devices/")) {
    if (pathname === "/api/devices/joins/seen") return null; // handled by server.ts
    if (pathname.startsWith("/api/devices/tailnet-nodes")) {
      // as apps/host/services/access/tailnet-nodes.ts: on this PC's own window alone, and only for the one that asks now
      if (!d.ownWindow) return fail(403, "local_required", "Manage Tailscale devices on this PC's own screen.");
      if (pathname.endsWith("/answer")) {
        if (!hasMachine) return fail(403, "invalid_origin", "Manage devices from this app");
        const { id, decision, asked_at: asked } = await request.json() as { id: string; decision: string; asked_at?: string };
        if (d.returning?.id !== id || (asked !== undefined && asked !== d.returning.asked_at)) return fail(404, "tailnet_node_gone", "That device is no longer waiting.");
        d.returningAnswers.push(`${decision} ${id}`);
        d.returning = null;
      }
      return Response.json({ pending: d.returning, nodes: [] }, { headers: NO_STORE });
    }
    if (pathname === "/api/devices" && request.method === "GET") {
      if (d.devicesFail) return fail(503, "device_store_unavailable", "Device store unavailable");
      if (query.get("check") === "1" && !own.watch) d.deviceChecks += 1;
      if (query.get("check") !== "1") d.deviceLists += 1;
      await (query.get("check") === "1" ? d.checkTakes : d.listTakes);
      const devices = own.watch ? d.devices.map((dev) => { const copy = { ...dev }; delete copy.connection; return copy; }) : d.devices;
      const said = { devices: [...devices], ...(d.revokeAllLocalOnly ? { revoke_all: "local_only" } : {}) };
      if (query.get("check") === "1") await d.checkComes;
      return Response.json(said, { headers: NO_STORE });
    }
    if (pathname === "/api/devices/pair" && request.method === "POST") {
      if (d.authVia === "relay") return fail(403, "device_key_required", "Pair relay devices through the encrypted channel");
      const b = await request.json().catch(() => null) as { code?: unknown; label?: unknown } | null;
      if (!b || typeof b.code !== "string") return fail(400, "missing_code", "code is required");
      if (!d.pendingCode || d.pendingCode.code !== b.code || d.pendingCode.expiresAt <= Date.now()) return fail(401, "invalid_code", "the code is wrong, spent or expired; start a new pairing on the PC");
      if (d.pairInVain) { d.pendingCode = null; return new Response(null, { status: 204 }); }
      if (d.pairRefused) return fail(503, "device_store_unavailable", "Device store unavailable");
      d.pendingCode = null; d.authVia = "device"; d.gateClosed = true; d.signedOut = false;
      const id = String(d.devices.length + 1).padStart(16, "a");
      d.devices = [...d.devices.map((x) => ({ ...x, current: false })), { id, label: typeof b.label === "string" && b.label.trim() ? b.label.trim() : "Browser", role: "drive", created_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), current: true }];
      return new Response(null, { status: 204 });
    }
    if (!hasMachine) return fail(403, "invalid_origin", "Manage devices from this app");
    if (own.watch) return fail(403, "read_only", "this device can only watch");
    if (pathname === "/api/devices/pair/start" && request.method === "POST") {
      if (d.authVia === "relay" && d.accountId !== null && !d.relayApprover) return fail(403, "account_required", "Start a pairing on this PC, or from a device linked to your account");
      if (d.pairRateLimited) return fail(429, "rate_limited", "Too many pairing attempts", { "retry-after": "60" });
      if (d.pairFail) return fail(500, "internal_error", "Could not start pairing");
      const { code, expiresAt } = begin(d);
      return Response.json({ code, expires_at: new Date(expiresAt).toISOString() }, { headers: NO_STORE });
    }
    if (pathname === "/api/devices/pair/cancel" && request.method === "POST") {
      const b = await request.json().catch(() => ({})) as { code?: string; id?: string };
      if (b.code !== undefined && (typeof b.code !== "string" || !/^\d{6}$/.test(b.code))) return fail(400, "invalid_body", "code must be the six-digit pairing code");
      if (b.id !== undefined && (typeof b.id !== "string" || !/^[0-9a-f]{32}$/.test(b.id))) return fail(400, "invalid_body", "id must be the pairing's id");
      d.pairCancels.push(b);
      const cancelled = b.code === undefined && b.id === undefined || d.pendingCode !== null && (b.code === undefined || d.pendingCode.code === b.code) && (b.id === undefined || d.pendingCode.id === b.id);
      if (cancelled) d.pendingCode = null;
      return Response.json({ ok: true, cancelled }, { headers: NO_STORE });
    }
    if (pathname === "/api/devices/revoke-all" && request.method === "POST") {
      if (d.revokeAllLocalOnly) return fail(403, "local_required", "Revoke all is done at that PC");
      if (d.revokeFail) return fail(500, "internal_error", "internal error (rev-1)");
      const count = d.devices.length; d.devices = []; d.pendingCode = null; d.gateClosed = true;
      gone(own);
      return Response.json({ revoked: count }, { headers: NO_STORE });
    }
    const id = pathname.slice("/api/devices/".length);
    if (!/^[0-9a-f]{16}$/.test(id)) return fail(400, "invalid_device", "no such device");
    const idx = d.devices.findIndex((x) => x.id === id);
    if (request.method === "PATCH") {
      if (d.deviceMutateFail) return fail(500, "internal_error", "Rename failed");
      if (idx < 0) return fail(404, "not_found", "no such device");
      const b = await request.json().catch(() => null) as { label?: unknown } | null;
      const label = typeof b?.label === "string" && b.label.trim() ? b.label.trim().slice(0, 48) : "Device";
      d.devices[idx] = { ...d.devices[idx]!, label };
      return Response.json(d.devices[idx]);
    }
    if (request.method === "DELETE") {
      if (idx < 0) return fail(404, "not_found", "no such device");
      const target = d.devices[idx]!;
      if (target.remote_revoke === "older") return fail(403, "older_device", "removing an older device is done from that PC or from an older device");
      if (target.remote_revoke === "unorderable") return fail(403, "local_required", "Remove this device at that PC");
      if (d.revokeFail) return fail(500, "internal_error", "Revoke failed");
      d.devices = d.devices.filter((x) => x.id !== id); d.gateClosed = true;
      if (target.current) gone(own);
      return new Response(null, { status: 204 });
    }
    return fail(400, "method_not_allowed", "use PATCH or DELETE");
  }
  return null;
}
