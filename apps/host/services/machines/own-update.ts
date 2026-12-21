/**
 * The PC's own Ovis updating itself, asked over SSH (MachineManager.prepare): what it offers, and the install asked of
 * it, followed until its new version registers. The manager's tunnel, timing and stages come through OwnUpdateManager.
 */
import type { SshConnection } from "./ssh.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import type { JobState, MachineManager } from "./machines.ts";
import { REMOTE_BUNDLE_VERSION, type RemoteOvis, type SetupStepCode, type SshTarget } from "../../../../packages/protocol/machines.ts";
import { DESKTOP_APP_UPDATES, REVISION, type UpdateStatus } from "../../../../packages/protocol/update.ts";
import type { InstallPlan } from "./pc-install.ts";
import { BRIDGE_ANSWER_MS, bridgeUnreachable, CHANGED_OFFER, MachineActionRequired, newerBundle, OWN_CHECK_RUNNING, OWN_UPDATE_STEPS, setupStepWords } from "./machine-setup.ts";
import { discard, readCappedJson, REMOTE_LIMITS } from "../../platform/remote-json.ts";
import { releaseVersion } from "../../platform/build-version.ts";
import type { RemoteHost } from "./remote-host.ts";
import { cancelledWords, cancelOwnUpdate, installIdOf } from "./pc-update.ts";

/** The MachineManager as the PC's own update uses it: its tunnel and timing, and the setup's stages, each read or called on it when used. */
export type OwnUpdateManager = Readonly<Pick<MachineManager, "tunnel" | "pause" | "stage" | "step" | "showUpdate" | "ownUpdateCheckMs" | "ownUpdateStartMs" | "stopped">>;

const OWN_UPDATE_MS = 15 * 60_000;

const ownInstallRunning = (status: Partial<Pick<UpdateStatus, "phase">> | null): boolean => status?.phase === "building" || status?.phase === "restarting";

function sshHost(destination: string): string { return destination.slice(destination.lastIndexOf("@") + 1); }

const remoteWords = (value: unknown): string | null => typeof value === "string" && value.trim() !== "" ? value.trim().replace(/\s+/g, " ").slice(0, 300) : null;

/**
 * What the PC's own Ovis (an independently managed web server older than this app) says of its own
 * update, asked through the tunnel with the token its descriptor holds. A server of this app's
 * version takes that token on its update routes (apps/host/index.ts); an older one without OVIS_TOKEN
 * takes the tunnel's loopback connection as its own PC's. One that wants its OVIS_TOKEN refuses,
 * and that token is never read from its files: it is updated on that PC.
 */
export async function ownUpdateOffer(manager: OwnUpdateManager, ssh: SshConnection, descriptor: BridgeDescriptor, target: SshTarget, signal?: AbortSignal): Promise<RemoteOvis & { revision?: string; fix?: InstallPlan["mode"] }> {
  const endpoint = await manager.tunnel(ssh, descriptor);
  // never followed: a redirect would leave the tunnel for wherever it names, this PC's own loopback included
  const get = (path: string) => fetch(endpoint.url + path, { headers: { authorization: `Bearer ${endpoint.token}` }, redirect: "manual",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(BRIDGE_ANSWER_MS)]) : AbortSignal.timeout(BRIDGE_ANSWER_MS) });
  let port = descriptor.port;
  let url: string | null = null;
  const take = (told: { port?: unknown; serving_url?: unknown } | null | undefined) => {
    if (typeof told?.port === "number" && Number.isInteger(told.port) && told.port >= 1 && told.port <= 65535) port = told.port;
    const serving = told?.serving_url;
    if (typeof serving === "string" && serving.length <= 300 && /^https:\/\/[^\s/?#@]+(?:\/[^\s]*)?$/.test(serving)) url = serving;
  };
  // where it answers, as it tells it: a relayed bridge (#1960) registers another port than its own.
  // This app's server tells it with its update status, to this token (#2191); an older one only on
  // GET /api/access, which it opens to the tunnel only without OVIS_TOKEN. One that tells nothing
  // keeps the descriptor's port
  const locate = async (status: Partial<UpdateStatus> | null) => {
    if (typeof status === "object" && status !== null && "port" in status) { take(status); return; }
    try {
      const response = await get("/api/access");
      if (response.ok) {
        const access = await readCappedJson<{ port?: unknown; tailscale?: { serving_url?: unknown } } | null>(response, REMOTE_LIMITS.ownUpdates);
        take({ port: access?.port, serving_url: access?.tailscale?.serving_url });
      } else await discard(response);
    } catch { }
  };
  const answer = (status: Partial<UpdateStatus> | null, reason: string | null): RemoteOvis & { revision?: string } => ({
    version: releaseVersion(status?.current_version), latest_version: releaseVersion(status?.latest_version),
    updatable: reason === null, reason, address: `${sshHost(target.destination)}:${port}`, url,
    ...(reason === null && typeof status?.latest_revision === "string" && REVISION.test(status.latest_revision) ? { revision: status.latest_revision } : {}),
  });
  const there = "Update it on that PC (Settings → Updates), then reconnect.";
  const read = async (): Promise<{ status: Partial<UpdateStatus> | null } | { refused: string }> => {
    let response: Response;
    try { response = await get("/api/updates"); }
    catch (error) { return { refused: bridgeUnreachable(descriptor, error) }; }
    // an older Ovis takes the tunnel as this PC's own connection only on its loopback and without OVIS_TOKEN (apps/host/services/access/access.ts)
    if (response.status === 401 || response.status === 403) { await discard(response); return { refused: `That PC's Ovis refused this app's request: it asks for its own access token (OVIS_TOKEN) or a paired device, and this app has neither. ${there}` }; }
    if (!response.ok) { await discard(response); return { refused: `That PC's Ovis did not tell its update status (${response.status}). ${there}` }; }
    try { return { status: await readCappedJson<Partial<UpdateStatus> | null>(response, REMOTE_LIMITS.ownUpdates) }; }
    catch { return { refused: `That PC's Ovis did not tell its update status. ${there}` }; }
  };
  let told = await read();
  let located = "status" in told ? told.status : null;
  const unchecked = (status: Partial<UpdateStatus> | null | undefined) => status?.phase === "checking" || (status?.managed === true && !status.checked_at && status.available !== true && status.phase !== "error");
  for (const until = Date.now() + manager.ownUpdateCheckMs; "status" in told && unchecked(told.status) && Date.now() < until && !signal?.aborted;) {
    await manager.pause(signal);
    told = await read();
    if ("status" in told && typeof told.status === "object" && told.status !== null && "port" in told.status) located = told.status;
  }
  await locate(located);
  if ("refused" in told) return answer(null, told.refused);
  const status = told.status;
  if (status?.managed !== true) return { ...answer(status, `That PC's Ovis does not update itself: ${remoteWords(status?.blocked_reason) ?? "it was not started by its updater."}`), ...(status && status.blocked_reason !== DESKTOP_APP_UPDATES ? { fix: "replace" as const } : {}) };
  const blocked = remoteWords(status.blocked_reason);
  if (blocked) return answer(status, `That PC's Ovis cannot update itself now: ${blocked}`);
  const offered = status.available === true && typeof status.latest_revision === "string" && REVISION.test(status.latest_revision);
  if (status.revision_bound_install !== true) // the release it offers is the one a restart's update installs: kept, so its card and that update name it
    return { ...answer(status, `That PC's Ovis is too old to take an update asked for from another PC. ${there}`), ...(offered ? { fix: "restart" as const, revision: status.latest_revision as string } : {}) };
  if (status.phase === "checking") return answer(status, OWN_CHECK_RUNNING);
  if (ownInstallRunning(status)) return answer(status, null);
  if (status.available !== true || typeof status.latest_revision !== "string" || !REVISION.test(status.latest_revision)) {
    return answer(status, `That PC's Ovis has no newer release on offer${status.current_version ? ` than v${releaseVersion(status.current_version) ?? "?"}` : ""}, and it is still older than this app. ${there}`);
  }
  return answer(status, null);
}

export async function runOwnUpdate(manager: OwnUpdateManager, job: JobState, ssh: SshConnection, host: RemoteHost, descriptor: BridgeDescriptor, expectedSocket: string, offer: RemoteOvis): Promise<BridgeDescriptor> {
  manager.stage(job, "installing", { code: "own_update_ask", target: offer.latest_version });
  const endpoint = await manager.tunnel(ssh, descriptor);
  const updates = (install?: string) => fetch(`${endpoint.url}/api/updates${install ? "/install" : ""}`, {
    ...(install ? { method: "POST", body: JSON.stringify({ expected_revision: install }) } : {}),
    headers: { authorization: `Bearer ${endpoint.token}`, "x-herdr-update": "1", ...(install ? { "content-type": "application/json" } : {}) },
    // never followed: a redirect would take the install request out of the tunnel, to this PC's own loopback too
    redirect: "manual",
    signal: AbortSignal.any([job.abort.signal, AbortSignal.timeout(BRIDGE_ANSWER_MS)]),
  });
  let seen: Partial<UpdateStatus> | null = null;
  const read = async (): Promise<Partial<UpdateStatus>> => {
    const response = await updates();
    if (!response.ok) { await discard(response); throw new Error(`That PC's Ovis did not tell its update status (${response.status})`); }
    seen = await readCappedJson<Partial<UpdateStatus> | null>(response, REMOTE_LIMITS.ownUpdates) ?? {};
    return seen;
  };
  const settled = async (): Promise<Partial<UpdateStatus>> => {
    let status = await read();
    for (const until = Date.now() + manager.ownUpdateCheckMs; status.phase === "checking" && Date.now() < until && !job.abort.signal.aborted;) { await manager.pause(job.abort.signal); status = await read(); }
    return status;
  };
  let before = await settled();
  // an error an earlier install left: its supervisor tells the bridge over IPC, so a status read
  // right after the 202 may still carry it. Only an error seen once this install ran, or one in
  // other words, is this install's
  const earlierError = before.phase === "error" ? remoteWords(before.error) : null;
  let started = ownInstallRunning(before);
  const foreign = () => started && !!job.expectedRevision && typeof before.latest_revision === "string" && before.latest_revision !== job.expectedRevision;
  if (foreign()) throw new Error(CHANGED_OFFER);
  for (let attempt = 1; !started; attempt++) {
    if (before.phase === "checking") throw new Error(OWN_CHECK_RUNNING);
    const revision = before.latest_revision;
    if (before.available !== true || typeof revision !== "string" || !REVISION.test(revision)) throw new Error("That PC's Ovis has no update on offer any more. Check its Settings → Updates there, then reconnect.");
    if (job.expectedRevision && revision !== job.expectedRevision) throw new Error(CHANGED_OFFER);
    // from its 202 (or an answer the cancel cut off) a cancel asks that PC to stop it, over this job's connection, before
    // that closes (cancelJob); never an install its own Settings started, which a refusal says
    // armed before it is asked (a cancel while its answer is on its way may follow an install already accepted);
    // disarmed by a refusal: an install the PC's own Settings started (update_busy) is never this one to stop
    // the id its 202 gives: a cancel names it, so only this install is stopped there (none when the answer was cut off)
    let installId: string | null = null;
    job.ownCancel = async () => cancelledWords(await cancelOwnUpdate(endpoint, seen, installId));
    const response = await updates(revision);
    if (response.status === 202) { installId = await installIdOf(response); break; }
    job.ownCancel = undefined;
    const refusal = (await readCappedJson<{ error?: { code?: unknown; message?: unknown } } | null>(response, REMOTE_LIMITS.bridgeError).catch(() => null))?.error;
    if (refusal?.code !== "update_busy" || attempt >= 3) throw new Error(`That PC's Ovis refused to update (${typeof refusal?.code === "string" ? remoteWords(refusal.code) : response.status}): ${remoteWords(refusal?.message) ?? "no reason given"}`);
    before = await settled();
    started = ownInstallRunning(before);
    if (foreign()) throw new Error(CHANGED_OFFER);
  }
  const deadline = Date.now() + OWN_UPDATE_MS;
  const startBy = Date.now() + manager.ownUpdateStartMs;
  for (;;) {
    if (job.abort.signal.aborted || manager.stopped) throw new Error("Setup cancelled");
    if (Date.now() >= deadline) throw new Error(`This PC's Ovis did not come back on its new version within ${OWN_UPDATE_MS / 60_000} minutes. Check its Settings → Updates there, then reconnect.`);
    // the new version registers its own bridge: another process than the one asked. Its pid goes
    // into a command on that PC (host.alive), so only a process id is taken
    const next = (await host.descriptors(ssh)).find((d) => d.socket_path === expectedSocket && Number.isSafeInteger(d.pid) && d.pid > 0 && d.pid !== descriptor.pid);
    if (next && await host.alive(ssh, next.pid)) {
      if (next.bundle_version !== REMOTE_BUNDLE_VERSION && !newerBundle(next.bundle_version)) throw new MachineActionRequired(`This PC's Ovis updated itself, but its version still differs from this app's (v${remoteWords(next.bundle_version)}; this app requires v${REMOTE_BUNDLE_VERSION}). Update it on that PC (Settings → Updates), then reconnect; it was left running.`, "setup");
      job.ownCancel = undefined;
      manager.stage(job, "starting", { code: "own_update_connect" });
      return next;
    }
    let status: Partial<UpdateStatus> | null = null;
    try { status = await read(); } catch { if (job.abort.signal.aborted) throw new Error("Setup cancelled"); }
    if (ownInstallRunning(status)) started = true;
    if (status?.phase === "error" && (started || remoteWords(status.error) !== earlierError)) throw new Error(`That PC's Ovis could not update itself: ${remoteWords(status.error) ?? "no reason given"} Check its Settings → Updates there, then reconnect.`);
    if (status && ownInstallRunning(status)) {
      const running: SetupStepCode = { code: "own_update_running", target: offer.latest_version, stage: status.step && Object.hasOwn(OWN_UPDATE_STEPS, status.step) ? status.step : status.phase ?? "" };
      if (job.public.step !== setupStepWords(running)) { manager.step(job, running); manager.showUpdate(job); }
    }
    if (!started && status && Date.now() >= startBy) throw new Error(`This PC's Ovis did not start its update within ${Math.max(1, Math.round(manager.ownUpdateStartMs / 1000))} seconds of being asked. Check its Settings → Updates there, then reconnect.`);
    await manager.pause(job.abort.signal);
  }
}
