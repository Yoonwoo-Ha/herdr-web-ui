import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { join } from "node:path";
import webpush from "web-push";
import * as z from "zod/mini";
import { type Alert, AlertDevice, known } from "../wire/v1.ts";
import { Document } from "./private.ts";

/** What waits for a person still waits when the phone has signal again; that something is finished is no news after an hour. */
const LASTING_S = 12 * 3600, PASSING_S = 3600;
/** After a try that failed for the moment, the next ones. */
const AGAIN_MS = [2_000, 10_000, 30_000, 120_000, 600_000];
/** So many panes of one device have a topic at Google at once, which drops the alerts of any other. */
const MOST_TOPICS = 4;
/** So many addresses that are gone are remembered. */
const MOST_GONE = 50;
const SUBJECT = "https://github.com/ovis-sh/ovis";

const Keys = z.object({ publicKey: z.string(), privateKey: z.string() });
/** `owner`: who subscribed it, as the host knows them; null for the person at this PC. `gone`: its push service said so, and a browser may still hand that address over. `refused`: that did not take the last alert, and gives no hope of another try. */
const Device = z.extend(AlertDevice, { owner: z.nullable(z.string()), gone: z.optional(z.boolean()), refused: z.optional(z.boolean()) });
type Device = z.infer<typeof Device>;
/** Each device is read by itself. */
const Kept = z.array(z.unknown());
/** `answers`: it may also answer. `since`: when it subscribed, 0 for one that already had when Ovis was started. */
export type Listener = Device & { answers: boolean; since: number };

/** What a device may do now; null: it is not let in any more. */
export type Access = "all" | "watch" | null;

/** An address as its push service hears it. A browser hands over one spelling of it, and whoever knows it may write it in others. */
function heardAs(endpoint: string): string {
  const { origin, pathname, search } = new URL(endpoint);
  return origin + pathname + search;
}

/** The devices that want alerts, and the way to each. Only the device can read what it is sent. */
export class Push {
  readonly #kept: Document<typeof Kept>;
  readonly #pair: Document<typeof Keys>;
  #devices: Device[] | undefined;
  /** What a newer version wrote and this one cannot read: it stays in the file. */
  #strange: unknown[] = [];
  #topics = new Map<string, Map<string, number>>();
  #since = new Map<string, number>();

  /** `folder` has the key pair all devices of this PC subscribed with. */
  constructor(folder: string, private readonly access: (owner: string | null) => Access) {
    this.#kept = new Document(join(folder, "next-alerts.json"), Kept, "A device gets alerts again once Ovis is opened on it.");
    this.#pair = new Document(join(folder, "vapid.json"), Keys, "Without the key in it no device gets alerts: each has to be given another one, as Ovis is opened on it.");
  }

  /** Another key pair would leave every subscribed device behind: one is made only where there is none, or what there was is lost. */
  #keys(): z.infer<typeof Keys> {
    const known = this.#pair.read();
    if (known) return known;
    const made = webpush.generateVAPIDKeys();
    this.#pair.write(made);
    return made;
  }
  key = (): string => this.#keys().publicKey;

  #all(): Device[] {
    if (!this.#devices) {
      const all = this.#kept.read() ?? [];
      this.#strange = all.filter((one) => !Device.safeParse(one).success);
      this.#kept.misses(this.#strange.length);
      // with what else a newer version keeps of it
      this.#devices = all.flatMap((one) => known(Device, [one]).map((device) => ({ ...one as object, ...device })));
    }
    return this.#devices;
  }
  /** For who asks for it: where it cannot be written down that throws, and all is as it was. */
  #put(devices: Device[], strange = this.#strange): void {
    this.#kept.write([...devices, ...strange]);
    [this.#devices, this.#strange] = [devices, strange];
  }
  /** What a push service said, for which nobody waits: so it is from now on also where that cannot be written down. */
  #heard(devices: Device[]): void {
    this.#devices = devices;
    this.#kept.keep([...devices, ...this.#strange]);
  }

  /** The devices that may be told now. */
  devices(): Listener[] {
    return this.#all().flatMap((device) => { const access = device.gone ? null : this.access(device.owner); return access ? [{ ...device, answers: access === "all", since: this.#since.get(device.endpoint) ?? 0 }] : []; });
  }

  /** Whether any device wants alerts, let in now or not. */
  known(): boolean { return this.#all().some(({ gone }) => !gone); }

  /** Whether this device is told here; `drop`: it is told elsewhere from now on, whoever owned it. */
  has = (endpoint: string): boolean => this.#all().some((device) => !device.gone && device.endpoint === endpoint);
  /** What it wishes to hear of, changed elsewhere. */
  wish(endpoint: string, wishes: AlertDevice["wishes"]): void { if (this.has(endpoint)) this.#put(this.#all().map((device) => device.endpoint === endpoint ? { ...device, wishes } : device)); }
  drop(endpoint: string): void { if (this.has(endpoint)) this.#put(this.#all().filter((device) => device.gone || device.endpoint !== endpoint)); }

  subscribe(device: AlertDevice, owner: string | null): "taken" | "invalid" | "gone" {
    // a browser has only addresses with https here; anything else would have this PC knock on doors in its own network
    const { protocol, hostname } = URL.canParse(device.endpoint) ? new URL(device.endpoint) : { protocol: "", hostname: "" };
    if (protocol !== "https:" || isIP(hostname.replace(/^\[|\]$/g, "")) || !/\.(?!local$|localhost$|internal$)[a-z][a-z\d-]*$/i.test(hostname)) return "invalid";
    if (Buffer.from(device.keys.p256dh, "base64url").length !== 65 || Buffer.from(device.keys.auth, "base64url").length !== 16) return "invalid";
    if (this.#all().some(({ endpoint, gone }) => gone && URL.canParse(endpoint) && heardAs(endpoint) === heardAs(device.endpoint))) return "gone";
    const isNew = !this.has(device.endpoint);
    this.#put([...this.#all().filter(({ endpoint }) => endpoint !== device.endpoint), { ...device, owner, ...this.refused(device.endpoint, null) ? { refused: true } : {} }],
      this.#strange.filter((one) => (one as { endpoint?: unknown } | null)?.endpoint !== device.endpoint));
    if (isNew) this.#since.set(device.endpoint, Date.now());
    return "taken";
  }

  /** Whether the push service refused the last alert to this address of `owner`, or of anybody for the person at this PC; one that is gone was refused for good. */
  refused = (address: string, owner: string | null): boolean => this.#all().some((device) => device.endpoint === address && device.refused === true && (owner === null || device.owner === owner));

  /** `owner` ends its own; the person at this PC ends any. Whether that one had been told here. */
  unsubscribe(endpoint: string, owner: string | null): boolean {
    const others = this.#all().filter((device) => device.gone || device.endpoint !== endpoint || (owner !== null && device.owner !== owner)), ends = others.length < this.#all().length;
    if (ends) this.#put(others);
    return ends;
  }

  /** Sends what `alertFor` the device there is, again and again while the push service is busy and there is one; whether that took it. */
  async send(endpoint: string, alertFor: (device: Listener) => Alert | null, lasting: boolean): Promise<boolean> {
    for (const wait of [0, ...AGAIN_MS]) {
      if (wait > 0) await Bun.sleep(wait);
      const device = this.devices().find((one) => one.endpoint === endpoint);
      const alert = device && alertFor(device);
      if (!alert) return false;
      const status = await this.#post(device, alert, lasting ? LASTING_S : PASSING_S).catch(() => null);
      if (status === 404 || status === 410) {
        // subscribed anew meanwhile: that one is not gone
        if (this.#all().find((one) => one.endpoint === endpoint)?.keys.auth !== device.keys.auth) continue;
        const others = this.#all().filter((one) => one.endpoint !== endpoint), gone = others.filter((one) => one.gone);
        this.#heard([...others.filter((one) => !one.gone), ...gone.slice(1 - MOST_GONE), { ...device, gone: true, refused: true }]);
        return false;
      }
      if (status !== null && status !== 429 && status < 500) {
        const refused = status >= 300;
        if (refused !== this.refused(endpoint, null)) this.#heard(this.#all().map((one) => one.endpoint === endpoint ? { ...one, refused } : one));
        return !refused;
      }
    }
    return false;
  }

  async #post(device: Device, alert: Alert, ttl: number): Promise<number> {
    const { publicKey, privateKey } = this.#keys(), topic = this.#topic(device.endpoint, alert.tag, ttl, privateKey);
    const { body, headers } = webpush.generateRequestDetails(device, JSON.stringify(alert), {
      vapidDetails: { subject: SUBJECT, publicKey, privateKey }, TTL: ttl, contentEncoding: "aes128gcm",
      // Google lets a sender whose urgent pushes show nothing new wait like any other
      urgency: alert.kind === "over" || ttl === PASSING_S ? "normal" : "high", ...topic ? { topic } : {},
    });
    const answer = await fetch(device.endpoint, {
      method: "POST", headers: Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, String(value)])), body: new Uint8Array(body),
      // a push service sends nobody on: this would lead into the PC's own network
      redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    await answer.body?.cancel();
    return answer.status;
  }

  /** By it the push service keeps only the last alert of a pane for a device that is away, and does not learn which pane. */
  #topic(endpoint: string, tag: string, ttl: number, secret: string): string | undefined {
    const kept = this.#topics.get(endpoint) ?? new Map<string, number>(), now = Date.now();
    this.#topics.set(endpoint, kept);
    for (const [other, until] of kept) if (until <= now) kept.delete(other);
    if (!kept.has(tag) && kept.size >= MOST_TOPICS) return undefined;
    kept.set(tag, now + ttl * 1000);
    return createHmac("sha256", secret).update(`${endpoint}\n${tag}`).digest("base64url").slice(0, 32);
  }
}
