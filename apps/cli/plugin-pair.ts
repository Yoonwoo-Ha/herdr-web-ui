/**
 * `ovis pair` (and `ovis pair --relay`) and `ovis phone`: a pairing code, the relay offer, and Tailscale serve.
 */
import { platform } from "node:os";
import { HTTPS_PORT_VARIABLE, HTTPS_PORTS, httpsPorts, parseTailscale, parseTailscaleIp, parseTailscaleOwner, readTailscale, tailscaleBinary } from "../host/services/access/tailscale.ts";
import { env, host, machineProfile, origin, port } from "./plugin-context.ts";
import type { Api, LinkOptions, Mine } from "./plugin-link-local.ts";
import { health, notRunning, serverFetch, serverOrigin } from "./plugin-server.ts";

/** `tailscale serve` waits while the user turns HTTPS on for the tailnet at the link it prints */
const SERVE_TIMEOUT_MS = 180_000;

/** how to come back to `phone` once Tailscale is set up: an action's output goes to herdr's log, not a terminal */
const PHONE_AGAIN = platform() === "win32"
  ? "irm https://ovis.sh/install.ps1 | iex"
  : "curl -fsSL https://ovis.sh/install.sh | sh";

/**
 * What `pair`, `phone` and `phone-setup` say for a machine profile instead of an address, a pairing code or a Tailscale
 * serve: its TCP port answers liveness only (apps/host/services/machines/machine-profile.ts machineTcpAnswer), and a phone pairs with it
 * through the Ovis relay via your Ovis account.
 */
export function profileRelayOnly(): string {
  const cli = env["OVIS_CLI_NAME"] || "ovis";
  return `A phone reaches this machine profile through the Ovis relay only, not at an address: run ${cli} login (or ${cli} add) to add this machine to your Ovis account.`;
}

/** A request that ran past its `AbortSignal.timeout`: the server answered health, then stopped answering. */
function timedOut(error: unknown): boolean {
  return error instanceof DOMException && error.name === "TimeoutError";
}

/** A clickable address where a terminal shows it (OSC 8), plain where the output goes to a log or a file. */
export function link(url: string): string {
  return process.stdout.isTTY ? `\x1b]8;;${url}\x1b\\${url}\x1b]8;;\x1b\\` : url;
}

/**
 * A command that draws one loads it before it changes anything (a pairing code, Tailscale), so in a checkout whose install was cut off it fails with nothing changed.
 */
async function qrDrawer(): Promise<(text: string) => string> {
  const { default: qrcode } = await import("qrcode-generator");
  return (text) => {
    const code = qrcode(0, "M");
    code.addData(text);
    code.make();
    return code.createASCII(1, 1);
  };
}

export async function pairingParts(): Promise<{ qr: (text: string) => string; decodeOffer: (url: string) => unknown }> {
  const [qr, { decodeOffer }] = await Promise.all([qrDrawer(), import("../../packages/mux/relay-offer.ts")]);
  return { qr, decodeOffer };
}

export async function pair(_args: readonly string[], parts?: Awaited<ReturnType<typeof pairingParts>>): Promise<number> {
  if (machineProfile) {
    process.stderr.write(`${profileRelayOnly()}\n`);
    return 1;
  }
  const { qr, decodeOffer } = parts ?? await pairingParts();
  if (!(await health())) return notRunning();
  const headers: Record<string, string> = { "content-type": "application/json", "x-herdr-machine": "1" };
  if ((env["OVIS_TOKEN"] ?? "") !== "") headers["authorization"] = `Bearer ${env["OVIS_TOKEN"]}`;
  let code: string;
  try {
    const started = await serverFetch("/api/devices/pair/start", { method: "POST", headers, body: "{}", signal: AbortSignal.timeout(5000) });
    if (!started.ok) {
      process.stderr.write(`could not start a pairing (${started.status}): ${await started.text()}\n`);
      return 1;
    }
    ({ code } = (await started.json()) as { code: string; expires_at: string });
  } catch (error) {
    if (!timedOut(error)) throw error;
    // the start may have reached the PC, which then made a code this never got. No route reads it back, and a cancel
    // cannot tell it from a code made elsewhere since; a new start replaces whichever is pending, as every start does
    process.stderr.write(`Ovis at ${origin} did not answer in time. It may have made a pairing code that was not shown: run ${env["OVIS_CLI_NAME"] || "ovis"} pair again to replace it.\n`);
    return 1;
  }
  let url: string | null = null;
  try {
    const access = (await (await serverFetch("/api/access", { headers, signal: AbortSignal.timeout(5000) })).json()) as { tailscale: { serving_url: string | null } };
    url = access.tailscale.serving_url;
  } catch {}
  const out: string[] = [`Pairing code: ${code.slice(0, 3)} ${code.slice(3)}   (good for 10 minutes, for one device)`];
  if (url !== null) {
    out.push(`On the other device, open ${link(url)} and enter the code, or scan this to open it with the code filled in:`, "");
    out.push(qr(`${url}/?pair=${code}`));
  } else {
    out.push("On the other device, open the app's address and enter the code. Settings → Phone, on any signed-in device, shows the address and how to get one.");
  }
  try {
    const relayResponse = await serverFetch("/api/relay", { headers, signal: AbortSignal.timeout(5000) });
    if (relayResponse.status !== 404) {
      if (!relayResponse.ok) throw new Error(`relay status request failed (${relayResponse.status})`);
      const relayStatus: unknown = await relayResponse.json();
      if (typeof relayStatus !== "object" || relayStatus === null || !("phase" in relayStatus) || typeof relayStatus.phase !== "string") {
        throw new Error("invalid relay status response");
      }
      if (relayStatus.phase === "online") {
        const offerResponse = await serverFetch("/api/relay/offer", {
          method: "POST",
          headers: { ...headers, "x-herdr-update": "1", origin: serverOrigin() },
          body: "{}",
          signal: AbortSignal.timeout(5000),
        });
        if (!offerResponse.ok) throw new Error(`relay offer request failed (${offerResponse.status})`);
        const offer: unknown = await offerResponse.json();
        if (typeof offer !== "object" || offer === null || !("url" in offer) || typeof offer.url !== "string" || !offer.url.includes("#offer=")) {
          throw new Error("invalid relay offer response");
        }
        if (!decodeOffer(offer.url)) throw new Error("invalid relay offer URL");
        out.push("", "Ovis relay", link(offer.url), "", qr(offer.url));
      } else {
        out.push("To turn on Ovis relay: Settings -> PCs & devices -> Ovis relay.");
      }
    }
  } catch (error) {
    process.stderr.write(`Could not read Ovis relay pairing: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  process.stdout.write(out.join("\n") + "\n");
  return 0;
}

/**
 * Takes back the relay pairing offer `pair --relay` made, however it ends (Ctrl+C, an error): the six-digit code the
 * QR code carries. With a signal of its own, since Ctrl+C aborted the command's. `mine` names the pairing it made, so
 * one started since (in Settings, on another device) stays.
 */
async function takeBackOffer(api: Api, out: (text: string) => void, mine: Mine): Promise<void> {
  const signal = AbortSignal.timeout(5_000);
  try {
    const answer = await api<{ cancelled?: boolean }>("POST", "/api/devices/pair/cancel", { signal, body: mine });
    out(answer.cancelled === false ? "Stopped: the pairing link had already ended on this PC.\n" : "Stopped: the pairing link and QR code no longer work.\n");
  } catch (failure) {
    out(`Stopped, but taking the pairing link back was not confirmed (${failure instanceof Error ? failure.message : String(failure)}): it may work until it runs out.\n`);
  }
}

/**
 * `ovis pair --relay`: shows the relay QR code and pairing link, renewed as each offer runs out until Ctrl+C.
 * Talks only to a server on this machine (a loopback address) and calls `POST /api/relay/offer` only.
 */
export async function pairWithRelay(options: LinkOptions): Promise<number> {
  const [{ isLoopbackHost }, { decodeOffer }, { LocalError, cli, groups, localApi, mineOf, onMachine, qr, relayOnline, remaining, waitFor }] = await Promise.all([
    import("../host/services/access/access.ts"),
    import("../../packages/mux/relay-offer.ts"),
    import("./plugin-link-local.ts"),
  ]);
  let hostName: string;
  try { hostName = new URL(options.origin).host; } catch { hostName = ""; }
  if (!isLoopbackHost(hostName)) {
    options.out(`The server at ${options.origin} is not on a loopback address. Run pair --relay only on the PC itself, with Ovis listening on 127.0.0.1 (HOST unset).\n`);
    return 1;
  }
  const { out, signal } = options;
  const now = options.now ?? Date.now;
  const wait = options.wait ?? waitFor;
  const api = localApi(options);
  // the offer this run made, as its answers named it: only that one is taken back, not one started since
  let mine: Mine | null = null;
  let shown = false;
  try {
    try {
      await relayOnline(options, api);
      for (;;) {
        let offer: { url: string; expires_at: string; pairing?: { readonly id: string } };
        try {
          offer = await api<{ url: string; expires_at: string; pairing?: { readonly id: string } }>("POST", "/api/relay/offer", { headers: { "x-ovis-pairing": "new" } });
        } catch (error) {
          if (!onMachine(error)) throw error;
          out(`This PC runs the machine profile, which takes devices through its Ovis account, not with a code. Run ${cli(options)} add to add this machine to your Ovis account; every device of that account can then use it.\n`);
          return 1;
        }
        const decoded = decodeOffer(offer.url);
        if (decoded === null) throw new LocalError("The relay's pairing link did not parse.");
        mine = mineOf(decoded.code, offer.pairing?.id) ?? mine;
        const until = Date.parse(offer.expires_at);
        const left = Number.isFinite(until) ? remaining(Math.max(0, until - now())) : "10:00";
        out([
          "",
          `Scan this QR code with your phone, or open this link (works once, expires in ${left}):`,
          offer.url,
          "",
          qr(offer.url),
          `That device then shows an ID: pair only if it matches this PC's ID, every group: ${groups(decoded.server_id)}`,
          "A new one comes when this one runs out. Press Ctrl+C to stop.",
          "",
        ].join("\n"));
        shown = true;
        await wait(Number.isFinite(until) ? Math.max(1_000, until - now()) : 600_000, signal);
      }
    } finally {
      if (mine !== null) await takeBackOffer(api, out, mine);
    }
  } catch (error) {
    if (signal.aborted) {
      if (!shown && mine === null) out("Stopped.\n");
      return shown ? 0 : 1;
    }
    out(`Could not pair through the Ovis relay: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

/**
 * When Tailscale runs on this PC but does not yet serve the app, this is the one place that changes it:
 * `tailscale serve` of the app's port on the first free HTTPS port, or only on the one
 * OVIS_TAILSCALE_HTTPS_PORT names, said out loud with the command that undoes it. Everything else
 * only reads. Run by install.sh (and by hand); neither the server nor startup ever calls it.
 */
export async function phone(): Promise<number> {
  // a machine profile serves no app at its port: no address is shown and Tailscale is not asked or changed
  if (machineProfile) {
    process.stdout.write(`${profileRelayOnly()}\n`);
    return 0;
  }
  const qr = await qrDrawer();
  const say = (line = "") => process.stdout.write(line + "\n");
  const running = await health();
  say(`Ovis on this PC: ${link(origin)}${running ? "" : " (not running yet: it starts with herdr)"}`);
  if (!["127.0.0.1", "0.0.0.0", "localhost"].includes(host)) {
    say(`HOST is ${host}, so Tailscale, which serves 127.0.0.1, is left alone. On the phone, open ${link(`http://${host}:${port}`)}.`);
    return 0;
  }
  const chosen = env[HTTPS_PORT_VARIABLE]?.trim() ?? "";
  const candidates = httpsPorts(chosen);
  const binary = tailscaleBinary();
  let output = await readTailscale(binary);
  let access = parseTailscale(output, port, candidates);
  if (binary === null || access.state === "missing") {
    say("For your phone: install Tailscale on this PC and on the phone (https://tailscale.com/download),");
    say(`sign in to the same account on both, then run: ${PHONE_AGAIN}`);
    return 0;
  }
  if (access.state === "stopped") {
    say(`For your phone: Tailscale is installed but not signed in. Run \`tailscale up\` (or open the Tailscale app), then run: ${PHONE_AGAIN}`);
    return 0;
  }
  let published = false;
  if (access.serving_url === null) {
    if (access.serve_command === null) {
      if (chosen === "") say(`Tailscale on this PC already uses every HTTPS port this would take (${HTTPS_PORTS.join(", ")}). Settings → Phone shows what to do.`);
      else if (candidates.length === 0) say(`${HTTPS_PORT_VARIABLE} is "${chosen}", which is not a port (1-65535). Fix it where you set it (the plugin's env file, or the installer's command), then run: ${PHONE_AGAIN}`);
      else say(`Tailscale on this PC already uses HTTPS port ${candidates[0]}, which ${HTTPS_PORT_VARIABLE} names, so the app is not published on another one. Free that port or name another, then run: ${PHONE_AGAIN}`);
      return chosen !== "" && candidates.length === 0 ? 1 : 0;
    }
    say(`Publishing the app to your tailnet: ${access.serve_command}`);
    const [, ...args] = access.serve_command.split(" ");
    const serve = Bun.spawn([binary, ...args.slice(0, 1), "--yes", ...args.slice(1)], { windowsHide: true, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
    const timer = setTimeout(() => serve.kill(), SERVE_TIMEOUT_MS);
    const code = await serve.exited;
    clearTimeout(timer);
    if (code !== 0) {
      say(`Tailscale did not take it (exit ${code}).${platform() === "linux" ? " On Linux, let your user change Tailscale once with `sudo tailscale set --operator=$USER`," : ""}`);
      say(`then run: ${PHONE_AGAIN}   Or run the command above yourself.`);
      return 1;
    }
    output = await readTailscale(binary);
    access = parseTailscale(output, port, candidates);
    published = true;
  }
  const url = access.serving_url;
  if (url === null) {
    say("Tailscale accepted the command, but does not report the address yet. Settings → Phone shows it once it does.");
    return 1;
  }
  const httpsPort = new URL(url).port || "443";
  if (published) say(`Tailscale now serves ${url} → http://127.0.0.1:${port}, for your tailnet only. To undo: tailscale serve --https=${httpsPort} off`);
  const owner = parseTailscaleOwner(output?.status ?? null);
  const ip = parseTailscaleIp(output?.status ?? null);
  say("");
  say(`On your phone: ${link(url)}`);
  // the name, not the IP, is what the HTTPS certificate is for: https://100.x.y.z would warn
  if (ip !== null) say(`Tailscale IP of this PC: ${ip}. Open the name above, not the IP: the HTTPS certificate is for the name.`);
  say(`Scan this with a phone signed in to Tailscale${owner === null ? "" : ` as ${owner}`}; that login gets in without a code (with OVIS_TOKEN set, after entering the token once).`);
  say("Anyone else on your tailnet needs a pairing code: Settings → Devices, or the pair command.");
  say(qr(url));
  return 0;
}
