/**
 * What `link` (apps/cli/plugin-link.ts) and `pair --relay` (apps/cli/plugin-pair.ts) share: the Ovis server on this PC
 * as they talk to it, the relay turned on and online, the timings of their waits, and the words their steps are laid
 * out with.
 */
import qrcode from "qrcode-generator";
import { fleetPreview } from "../host/platform/preview.ts";
import type { AccountProvider } from "../../packages/account/store.ts";

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface AnswerInput {
  readonly lines: AsyncIterator<string>;
  /**
   * `lines` is a terminal a person types at. Anything else (a pipe, a file, a closed stdin) answers nothing, whenever
   * its lines come (`yes | ovis add`). Unset counts as not one.
   */
  readonly terminal?: boolean;
  /**
   * Discards what the terminal holds and nobody read: the lines sent, and what was typed and not sent. True when it
   * did. Called as a prompt first shows, so what was typed before the prompt is no part of its answer. Where there is
   * none, or it fails, the first line after the prompt answers nothing instead.
   */
  readonly discard?: () => boolean;
  readonly out: (text: string) => void;
  readonly signal: AbortSignal;
  readonly now?: () => number;
}

export interface LinkOptions extends AnswerInput {
  readonly origin: string;
  /** its token, when it has one */
  readonly headers: Record<string, string>;
  readonly accountService: string | null;
  readonly app?: string;
  readonly preview?: boolean;
  readonly cliName?: string;
  /** `out` is a terminal. Unset counts as not one. */
  readonly isTty?: boolean;
  /** opens the sign-in page in this desktop's browser and says whether it could; unset where there is none (`--no-browser`, SSH) */
  readonly openBrowser?: (url: string) => boolean;
  readonly fetch?: Fetch;
  readonly serviceFetch?: Fetch;
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export const POLL_MS = 2_000;
/** How long `login` waits for enrollment of an already-bound PC before it stops by itself. */
export const WAITING_MS = 30 * 60_000;
/**
 * How long a question is on the screen before a line may answer it. A line that comes sooner was not typed after
 * reading it: it is a key pressed twice, or a line typed ahead before the prompt showed. It is dropped, and the
 * question is asked again.
 */
export const DWELL_MS = 1_500;
/**
 * How long `add` waits for Add: a device of the account offers it for ten minutes from when the PC was listed
 * (apps/web/src/components/UnconfirmedPcNotices.tsx ADD_WINDOW_MS), and the account's admission lasts as long.
 */
export const PRESS_MS = 10 * 60_000;
/**
 * How often `add` asks this PC whether the account admitted it. Each ask has this PC prove itself to the account
 * service, which takes only so many such proofs a minute from one PC, and the PC's own calls need some of them.
 */
export const PRESS_POLL_MS = 6_000;
/** How long `add` waits after the account service did not answer this PC, before it asks again. */
export const PRESS_BACKOFF_MS = 15_000;

export function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    // fixed wait: the time until the offer runs out, or the poll interval while waiting
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    signal.addEventListener("abort", stop, { once: true });
  });
}

function answer(lines: AsyncIterator<string>, signal: AbortSignal): Promise<IteratorResult<string>> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    lines.next().then((value) => { signal.removeEventListener("abort", stop); resolve(value); }, (error: unknown) => { signal.removeEventListener("abort", stop); reject(error); });
  });
}

/**
 * One line typed at the terminal in answer to `prompt`; null when none can come (the input ended). What was typed
 * before the prompt is discarded as it shows, and a line that comes too soon after it to have been read (DWELL_MS: one
 * typed ahead where the input cannot be discarded, or a key pressed twice) answers nothing, and the prompt is shown
 * again. For a run that reads nothing else meanwhile: it reads one line at a time, and leaves no read open.
 */
export async function askLine(options: AnswerInput, prompt: string): Promise<string | null> {
  const now = options.now ?? Date.now;
  // Where the terminal's input cannot be emptied (Windows, no C library found), a line begun before the prompt comes
  // with the first Enter pressed at it, however late: that first line answers nothing
  let held = (() => { try { return options.discard?.() !== true; } catch { return true; } })();
  let shownAt = now();
  options.out(prompt);
  for (;;) {
    const reply = await answer(options.lines, options.signal);
    if (reply.done) { options.out("\n"); return null; }
    if (held) {
      held = false;
      shownAt = now();
      options.out(`That line answered nothing: this terminal's input could not be emptied as the question showed, so it may have been typed before it. Answer again.\n${prompt}`);
      continue;
    }
    if (now() - shownAt >= DWELL_MS) return reply.value;
    shownAt = now();
    options.out(`That line answered nothing: it came before the question could be read. Answer again.\n${prompt}`);
  }
}

export const clockTime = (at: number): string => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

export function qr(text: string): string {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  return code.createASCII(1, 1);
}

export class LocalError extends Error {
  /** `reason`: what is shown to a person, without the route `message` starts with (localApi) */
  constructor(message: string, readonly status = 0, readonly code = "", readonly reason = message) { super(message); }
}

export class AwayError extends Error {}

/**
 * What a run takes back of the offer it made: the pairing id (`pairing.id`) and the six digits its QR code carries,
 * each that its answers gave. A pairing that neither names is not the run's to take back.
 */
export interface Mine { readonly id?: string; readonly code?: string }

export const mineOf = (code: string | undefined, id: string | undefined): Mine | null =>
  code === undefined && id === undefined ? null : { ...code !== undefined ? { code } : {}, ...id !== undefined ? { id } : {} };

/** What a machine profile answers a pairing offer with: it takes devices through its account (`machine_profile`), not by a code. */
export const onMachine = (error: unknown): boolean => error instanceof LocalError && error.code === "machine_profile";

export function localApi(options: LinkOptions) {
  const fetchImpl = options.fetch ?? fetch;
  const control = { "content-type": "application/json", "x-herdr-machine": "1", "x-herdr-update": "1", origin: options.origin };
  return async <T>(method: "GET" | "POST" | "DELETE", path: string, extra: { body?: unknown; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<T> => {
    let response: Response;
    try {
      response = await fetchImpl(`${options.origin}${path}`, {
        method, headers: { ...(method === "GET" ? {} : control), ...options.headers, ...extra.headers },
        ...(method === "GET" ? {} : { body: JSON.stringify(extra.body ?? {}) }),
        signal: extra.signal ?? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)]),
      });
    } catch (error) {
      if (options.signal.aborted) throw error;
      throw new AwayError(`${path}: the Ovis on this PC did not answer (${error instanceof Error ? error.message : String(error)})`);
    }
    if (!response.ok) {
      let message = `${response.status}`;
      let code = "";
      try {
        const body = await response.json() as { error?: { code?: unknown; message?: unknown } };
        if (typeof body.error?.message === "string") message = body.error.message;
        if (typeof body.error?.code === "string") code = body.error.code;
      } catch {}
      throw new LocalError(`${path}: ${message}`, response.status, code, message);
    }
    if (response.status === 204) return undefined as T;
    return await response.json() as T;
  };
}

export type Api = ReturnType<typeof localApi>;

const ONLINE_MS = 30_000;

/**
 * The relay on and online, as both `login` and `pair --relay` need it: turned on when it is off, which is what linking
 * asks for. Pairing waits for Online, as Settings does: an offer asked for while it connects is refused.
 */
export async function relayOnline(options: LinkOptions, api: Api): Promise<void> {
  const now = options.now ?? Date.now;
  const wait = options.wait ?? waitFor;
  let status = await relayOn(options, api);
  const deadline = now() + ONLINE_MS;
  while (status.phase !== "online") {
    if (now() >= deadline) throw new LocalError("The Ovis relay did not come online in 30 seconds. Check this PC's internet connection and try again.");
    await wait(500, options.signal);
    status = await api<{ phase: string; blocked: string | null }>("GET", "/api/relay");
  }
}

/** The relay turned on (not yet online): an Ovis relay that asks for a pass comes online only once this PC names its account. */
export async function relayOn(options: LinkOptions, api: Api): Promise<{ phase: string; blocked: string | null }> {
  let status = await api<{ phase: string; blocked: string | null }>("GET", "/api/relay");
  if (status.blocked) throw new LocalError(`The Ovis relay cannot run here (${status.blocked}).`);
  if (status.phase === "off") {
    options.out("Turning on the Ovis relay (Settings → PCs & devices → Ovis relay turns it off again).\n");
    status = await api<{ phase: string; blocked: string | null }>("POST", "/api/relay/start");
    if (status.blocked) throw new LocalError(`The Ovis relay cannot run here (${status.blocked}).`);
  }
  return status;
}

/**
 * A label as plain text: its terminal controls (C0, DEL, C1) dropped, so it cannot spoof terminal output.
 */
export const plainLabel = (label: string): string => label.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");

export const groups = (id: string): string => id.match(/.{1,4}/g)?.join(" ") ?? id;

export function linkSettings(env: Readonly<Record<string, string | undefined>>): Pick<LinkOptions, "preview" | "cliName" | "app"> {
  const cliName = env["OVIS_CLI_NAME"];
  const app = env["OVIS_RELAY_APP_URL"];
  return { preview: fleetPreview(env), ...cliName ? { cliName } : {}, ...app ? { app } : {} };
}

export function cli(options: LinkOptions): string {
  return (options.preview === true && options.cliName) || "ovis";
}

export const PROVIDER_NAMES: Readonly<Record<AccountProvider, string>> = { github: "GitHub", google: "Google", apple: "Apple" };

export const remaining = (ms: number): string => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`;

export const STEP_INDENT = "     ";
export const step = (lines: readonly string[]): string[] => lines.map((line) => line === "" ? "" : STEP_INDENT + line);

/** What `ovis login` ends with once this PC is in the account. */
export function loginClosing(options: LinkOptions): string {
  return `The sign-in was only for this and ends with it; nothing of it is kept on this PC.\nCheck: ${cli(options)} status      Undo: ${cli(options)} logout\n`;
}
