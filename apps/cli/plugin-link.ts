/**
 * `link` (also `add` and `login`, apps/cli/plugin-runtime.ts COMMAND_ALIASES): a PC with no screen of its own joins
 * your Ovis account from its terminal (docs/relay.md, "A PC with no screen"). Sign in to the account with a device
 * code (packages/account/deviceSignIn.ts): the Ovis link page's where the service has it, else, or with `--github` /
 * `--google`, the provider's own device flow. Then list this PC in the account once the person here confirmed the
 * account that signed in (typed yes at its name, or named it with `--account`, the only way without a terminal:
 * whoever signs in with the code picks the account), and wait until a device signed in to it presses Add on this PC's
 * card: that is the account's one-press admission, which this PC takes with its own key's proof (`addByPress`).
 *
 * It talks only to a server on this machine (a loopback address): the sign-in lives in this process and ends with it.
 */
import { hostname } from "node:os";
import { isLoopbackHost } from "../host/services/access/access.ts";
import { accountOsOfPlatform, type AccountOs } from "../../packages/protocol/account-asker.ts";
import { isWssOrigin, SERVER_ID_PATTERN } from "../../packages/mux/relay-offer.ts";
import { DEFAULT_ACCOUNT_SERVICE } from "../../packages/protocol/web-policy.ts";
import { importPublicKey } from "../../packages/mux/relay-e2ee.ts";
import { startDeviceSignIn, startLinkPageSignIn } from "../../packages/account/deviceSignIn.ts";
import { ownPcProof } from "../../packages/account/pcProof.ts";
import { AccountService, AccountServiceError, DEVICE_PROVIDERS, offeredProviders, type DeviceProvider, type DirectoryPc } from "../../packages/account/service.ts";
import { memoryAccountStore, memoryLock, type AccountProvider } from "../../packages/account/store.ts";
import { shortAccount } from "./plugin-cli.ts";
import { type LinkOptions, POLL_MS, WAITING_MS, waitFor, qr, LocalError, AwayError, localApi, type Api, relayOn, plainLabel, cli, PROVIDER_NAMES, remaining, STEP_INDENT, step, askLine } from "./plugin-link-local.ts";
import { takesPress, addByPress } from "./plugin-link-press.ts";
export { linkSettings } from "./plugin-link-local.ts";

/** `os`: the system this PC runs, which the card of a listing that asks to join shows the account's devices */
export interface Listing { readonly serverId: string; readonly entry: { label: string; public_key: string; relay: string; os?: AccountOs } }

/** Lists this PC in the account with its own key proof and names the account for its relay pass. */
async function listThisPc(api: Api, service: AccountService, listing: Listing): Promise<Listing> {
  await service.putPc(listing.serverId, { ...listing.entry, ...await ownPcProof(listing.serverId, (path) => api("POST", path)) });
  await nameRelayAccount(api, service);
  return listing;
}

/** Reads this PC's relay identity (`server_id`, `public_key`, `relay`, `name`) from `GET /api/relay`. */
export async function openedListing(api: Api): Promise<Listing> {
  const status = await api<{ server_id?: string | null; public_key?: string | null; relay?: string; name?: string | null }>("GET", "/api/relay");
  if (typeof status.server_id !== "string" || !SERVER_ID_PATTERN.test(status.server_id)
    || typeof status.public_key !== "string" || typeof status.relay !== "string" || !isWssOrigin(status.relay)) {
    throw new LocalError("This PC did not report its relay identity.");
  }
  let keyBytes: Uint8Array;
  try { keyBytes = importPublicKey(status.public_key); }
  catch { throw new LocalError("This PC's relay public key did not parse."); }
  const label = ((typeof status.name === "string" && status.name !== "" ? status.name : null) ?? status.server_id.slice(0, 8)).slice(0, 48);
  const publicKey = Array.from(keyBytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const os = accountOsOfPlatform(process.platform);
  return { serverId: status.server_id, entry: { label, public_key: publicKey, relay: status.relay, ...(os === null ? {} : { os }) } };
}

/**
 * Tells this PC the account it is listed under, which its relay pass is asked under (docs/relay.md,
 * "Relay pass"). An Ovis from before relay passes has no such route.
 */
async function nameRelayAccount(api: Api, service: AccountService): Promise<void> {
  const session = await service.session();
  if (session) await api("POST", "/api/account/relay-account", { body: { account: session.account } }).catch(() => undefined);
}

/**
 * What `add --account` says of a PC in another account than the one it was given: it is never moved, and
 * that account is named by its start only, as `ovis status` names it.
 */
export const inAnotherAccount = (options: LinkOptions, account: string, command: string): string =>
  `This PC is in another Ovis account (${shortAccount(account)}). Run ${cli(options)} logout to take it out of that one first, then run ${command} again.`;

/** `--account`'s id names `account`: all of it, or its start as `ovis status` shows it (12 characters at least). */
export const pins = (pinned: string, account: string): boolean => pinned === account || (pinned.length >= 12 && account.startsWith(pinned));

/**
 * The account that signed in, as the person at this PC is asked to confirm it. Its id leads, with where to compare it:
 * whoever signed in with the code chose that account, and the names of its PCs are its own word (a decoy account can
 * carry the owner's PC names), so they follow as what it lists, never as proof.
 */
function accountQuestion(options: LinkOptions, provider: AccountProvider, account: string, pcs: readonly DirectoryPc[]): string[] {
  const listed = pcs.slice(0, 6).map((pc) => `  - ${plainLabel(pc.label)}${Number.isFinite(Date.parse(pc.added_at)) ? ` (added ${pc.added_at.slice(0, 10)})` : ""}`);
  return [
    `Ovis account ${shortAccount(account)} (signed in with ${PROVIDER_NAMES[provider]}).`,
    "Compare this ID with Settings → Manage account → Account ID in your",
    `Ovis app, or with ${cli(options)} status on a PC you already use.`,
    ...pcs.length === 0 ? ["That account lists no PCs yet."]
      : ["That account lists:", ...listed, ...pcs.length > listed.length ? [`  and ${pcs.length - listed.length} more`] : []],
  ];
}

async function linkToAccount(options: LinkOptions, api: Api, forced: DeviceProvider | undefined, mode: { readonly account?: string }): Promise<number> {
  const { out, signal } = options;
  const now = options.now ?? Date.now;
  const wait = options.wait ?? waitFor;
  const status = () => api<{ account: string | null; enrolling?: boolean }>("GET", "/api/account/status");
  let first: { account: string | null; enrolling?: boolean };
  try { first = await status(); } catch (error) {
    if (!(error instanceof LocalError && error.status === 404)) throw error;
    out("The Ovis running on this PC is older than link needs. Update it in Settings → Updates (or reinstall the plugin), then run this again.\n");
    return 1;
  }
  if (first.account !== null) {
    // a script's --account names the account it means: another one is never reported as done, nor switched to
    if (mode.account !== undefined && !pins(mode.account, first.account)) {
      out(`${inAnotherAccount(options, first.account, `${cli(options)} add`)}\n`);
      return 1;
    }
    if (first.enrolling !== true) {
      out(`This PC is already in an Ovis account (${shortAccount(first.account)}).\n`);
      return 0;
    }
    out(`This PC is already in an Ovis account (${shortAccount(first.account)}), but its account's other devices are not in yet. Open the Ovis app on the phone that added it. Waiting for them; press Ctrl+C to stop.\n`);
    const stopAt = now() + WAITING_MS;
    for (;;) {
      await wait(POLL_MS, signal);
      let again: { account: string | null; enrolling?: boolean } | null = null;
      try { again = await status(); } catch (error) {
        if (!(error instanceof AwayError)) throw error;
      }
      if (again !== null && again.account === null) {
        out("This PC is no longer in an account. Run this again to add it.\n");
        return 1;
      }
      if (again !== null && again.enrolling !== true) {
        out(`This PC is in an Ovis account (${shortAccount(again.account ?? first.account)}): every device of that account can use it.\n`);
        return 0;
      }
      if (now() >= stopAt) {
        out("Stopped waiting after 30 minutes: this PC is in the account, but its other devices are not in yet. Open the Ovis app on the phone that added it, then run this again.\n");
        return 1;
      }
    }
  }
  if (options.accountService === null) {
    out(`The account service is off on this PC (OVIS_ACCOUNT_SERVICE_URL=off). Pair one device with a relay link instead: run ${cli(options)} pair --relay.\n`);
    return 1;
  }
  const takes = await takesPress(api);
  if (takes === "not-own") {
    out("The Ovis on this PC does not count this terminal as the PC itself, so it cannot take an Add pressed on your phone from here.\n");
    return 1;
  }
  if (takes === "off") {
    out("The Ovis on this PC cannot take an Add pressed on your phone (it may be older). Update Ovis on this PC (Settings → Updates), then run this again.\n");
    return 1;
  }
  const preview = options.preview === true;
  // Whoever signs in with the code this command shows names the account this PC joins, and a code can leak (a
  // scrollback, a shared screen, a transcript). So the person at this PC confirms the account before anything is
  // listed: at a terminal by typing yes, elsewhere only by naming it in advance (--account). Said before the sign-in
  const interactive = options.terminal === true && options.isTty === true;
  if (preview && !interactive) {
    out(`Adding this PC needs a terminal: there it asks whether the account that signed in is yours. Run ${cli(options)} add in a terminal (over ssh, run ssh -t).\n`);
    return 1;
  }
  if (!interactive && mode.account === undefined) {
    out(`Not run in a terminal, so nobody here can confirm the account that signs in. Run ${cli(options)} add --account <your account id> (${cli(options)} status on a PC already in your account shows the id, and so does Manage account in Settings), or run ${cli(options)} add in a terminal.\n`);
    return 1;
  }
  await relayOn(options, api);
  const store = memoryAccountStore();
  const lock = memoryLock();
  const serviceFetch = options.serviceFetch ?? fetch;
  const offer = forced === undefined ? await offeredProviders(options.accountService, ["github"], { fetch: serviceFetch }) : null;
  const requester = { label: hostname(), os: accountOsOfPlatform(process.platform) };
  const startOptions = { service: options.accountService, store, lock, fetch: serviceFetch, now, wait, requester };
  const signIn = offer !== null && offer.page.length > 0 ? await startLinkPageSignIn(startOptions, offer.device[0] ?? "github") : await startDeviceSignIn({ ...startOptions, provider: forced ?? offer?.device[0] ?? "github" });
  out(signInSteps(signIn, { ...options, label: requester.label, expiresIn: remaining(Math.max(0, signIn.expiresAt - now())) }));
  await signIn.finish(signal);
  const service = new AccountService({ store, lock, fetch: serviceFetch, now });
  const session = await service.session();
  const signedIn = session?.account ?? null;
  let ended = false;
  // the sign-in was only for this: it ends with it, and nothing of it stays on the PC
  const signOut = async (): Promise<void> => {
    if (ended) return;
    ended = true;
    await service.signOut().catch(() => out("The sign-in could not be ended at the account service; it ends by itself when it runs out.\n"));
  };
  try {
    if (session === undefined || signedIn === null) throw new LocalError("The sign-in did not last. Run this again.");
    if (mode.account !== undefined && !pins(mode.account, signedIn)) {
      out(`Signed in to Ovis account ${shortAccount(signedIn)}, not the one --account names (${shortAccount(mode.account)}), so this PC was not listed in it. Run ${cli(options)} add again and sign in with that account.\n`);
      return 1;
    }
    // the account's own PCs and the ones it waits to add, read before anything is listed: named in the question, and
    // telling whether an earlier run listed this PC
    const [unconfirmed, confirmed] = await Promise.all([service.listUnconfirmedPcs(), service.listPcs()]);
    if (mode.account === undefined || preview) {
      const asked = step([...accountQuestion(options, session.provider, signedIn, confirmed), "Is this your account? Type yes to add this PC to it: "]).join("\n");
      const line = await askLine(options, asked);
      if (line === null || line.normalize("NFKC").trim().toLowerCase() !== "yes") {
        out(`This PC was not listed in that account. Run ${cli(options)} add again and sign in with your own account.\n`);
        return 1;
      }
    } else out(`${STEP_INDENT}Ovis account ${shortAccount(signedIn)} (signed in with ${PROVIDER_NAMES[session.provider]}) is the one --account names.\n`);
    const opened = await openedListing(api);
    const listed = await listThisPc(api, service, opened);
    // the listing an earlier run left: the account's devices offer Add for ten minutes from its own listing, and none
    // once the account lists the PC as its own (an Add pressed then)
    const at = Date.parse(unconfirmed.find((pc) => pc.server_id === listed.serverId)?.added_at ?? "");
    return await addByPress(options, api, {
      signedIn, name: listed.entry.label, listedAt: Number.isFinite(at) ? at : null,
      confirmed: confirmed.some((pc) => pc.server_id === listed.serverId),
      named: () => nameRelayAccount(api, service),
      signOut,
      unlist: async () => {
        try { await service.deletePc(listed.serverId); return "removed"; } catch (error) {
          if (!(error instanceof AccountServiceError && error.status === 403 && error.code === "own_sign_in_required")) return "failed";
        }
        try { return [...await service.listUnconfirmedPcs(), ...await service.listPcs()].some((pc) => pc.server_id === listed.serverId) ? "kept" : "gone"; }
        catch { return "failed"; }
      },
    });
  } finally {
    await signOut();
  }
}

/**
 * Step 1 of `ovis login`, laid out as `codex login` is: on a desktop the sign-in page opens by itself, with the code
 * filled in where the service gives one, and the address stays on screen for another device; anywhere else (SSH,
 * --no-browser, no desktop) the address and the code to type are the screen, with a QR code of the filled-in page.
 */
function signInSteps(
  signIn: { readonly provider: string; readonly verificationUri: string; readonly verificationUriComplete: string | null; readonly userCode: string },
  options: LinkOptions & { readonly label: string; readonly expiresIn: string },
): string {
  const page = signIn.verificationUriComplete ?? signIn.verificationUri;
  // a test copy of the service may ask for another sign-in there
  const there = signIn.provider !== "ovis" ? `Sign in with ${signIn.provider === "github" ? "GitHub" : "Google"} there.`
    : options.accountService === DEFAULT_ACCOUNT_SERVICE ? "Then continue with GitHub or Google there." : "Then sign in there.";
  const opened = options.openBrowser?.(page) === true;
  // the QR code keeps the left edge: a scanner needs its quiet zone, not an indent
  const body = opened
    ? step([
      "Opening your browser at:",
      `  ${page}`,
      `Check that the page shows the code ${signIn.userCode}, then continue there.`,
      `No browser here? Open ${signIn.verificationUri} on any device and enter that code.`,
      "",
      `Waiting for the sign-in… (expires in ${options.expiresIn}, Ctrl+C to cancel)`,
    ])
    : [
      ...step([`1. On any device, open: ${signIn.verificationUri}`, `2. Enter this code: ${signIn.userCode}   (expires in ${options.expiresIn})`]),
      ...signIn.verificationUriComplete === null ? [] : [...step(["Or scan this to open the page with the code filled in:"]), qr(signIn.verificationUriComplete).replace(/\n+$/, "")],
      ...step([there, "", `Enter the code only if you started ${cli(options)} login yourself.`, "Waiting for the sign-in… (Ctrl+C to cancel)"]),
    ];
  return ["", `Add this PC (${options.label}) to your Ovis account`, "", "1/2  Sign in", ...body, ""].join("\n");
}

const ACCOUNT_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

/** The value of `name` in `args` (`--account <id>` or `--account=<id>`): "" when it has none, undefined without the flag. */
function flagValue(args: readonly string[], name: string): string | undefined {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === name) return args[index + 1] ?? "";
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return undefined;
}

export async function link(args: readonly string[], options: LinkOptions): Promise<number> {
  let host: string;
  try { host = new URL(options.origin).host; } catch { host = ""; }
  if (!isLoopbackHost(host)) {
    options.out(`The server at ${options.origin} is not on a loopback address. Run link only on the PC itself, with Ovis listening on 127.0.0.1 (HOST unset).\n`);
    return 1;
  }
  const provider = DEVICE_PROVIDERS.find((name) => args.includes(`--${name}`));
  const api = localApi(options);
  try {
    const pinned = flagValue(args, "--account");
    if (pinned !== undefined && !ACCOUNT_SHAPE.test(pinned)) {
      options.out(`--account takes your Ovis account's id, or its start as ${cli(options)} status shows it.\n`);
      return 1;
    }
    return await linkToAccount(options, api, provider, pinned === undefined ? {} : { account: pinned });
  } catch (error) {
    if (options.signal.aborted) { options.out("Stopped.\n"); return 1; }
    // the account's list refused this PC for want of room (409 directory_full): its code alone says nothing to a person
    const full = error instanceof AccountServiceError && error.code === "directory_full";
    // 409 pc_left: this PC left that account with ovis logout, and its own proof did not come with the listing
    const left = error instanceof AccountServiceError && error.code === "pc_left";
    options.out(`Could not link this PC: ${full ? `Your account holds as many PCs as it can. Remove one in the Ovis app, then run ${cli(options)} add again.`
      : left ? `This PC left that account (${cli(options)} logout), and the Ovis running on it did not prove it is this PC, which listing it again takes. Update Ovis on this PC (Settings → Updates), then run ${cli(options)} login again.`
      : error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
