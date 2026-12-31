import { type FormEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import * as z from "zod/mini";
import { BTN, BTN_PRIMARY } from "./buttons.ts";
import { door } from "./door-words.ts";
import { digitsOf, type Key } from "./key.ts";
import { within } from "./outbox.ts";
import { refused } from "./refused.ts";
import { OUT, remember } from "./remember.ts";
import { fetch } from "./way.ts";
import { t } from "./words.ts";

// Who is let in is the host's to say, at its own addresses: these stay open to whoever is not (apps/host/services/access/auth.ts)
const Health = z.object({ auth: z.object({ required: z.boolean(), authenticated: z.boolean(), via: z.optional(z.string()), reason: z.optional(z.string()) }) });
type Access = z.infer<typeof Health>["auth"];

async function access(): Promise<Access | null> {
  try { return Health.parse(await (await fetch("/api/health?scope=bridge", { cache: "no-store", signal: within(10_000) })).json()).auth; } catch { return null; }
}
const isIn = (now: Access | null): boolean => now !== null && (!now.required || now.authenticated);

/** As a device is called in the list of the PC (deviceLabel in apps/web/bridge/lib/phone.ts, which reads these names again). */
function deviceName(): string {
  const { userAgent: ua, maxTouchPoints } = navigator, first = (names: readonly (readonly [RegExp, string])[]) => names.find(([is]) => is.test(ua))?.[1];
  const device = /Macintosh/.test(ua) && maxTouchPoints > 1 ? "iPad" : first([[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Macintosh/, "Mac"], [/Windows/, "Windows"], [/CrOS/, "Chromebook"], [/Linux/, "Linux"]]) ?? "Device";
  const browser = "Capacitor" in window || /\bOvis(?:Mac|App)\//.test(ua) ? door.app : first([[/Edg\//, "Edge"], [/Firefox\//, "Firefox"], [/Chrom(?:e|ium)\//, "Chrome"], [/Safari\//, "Safari"]]);
  return browser ? `${browser} (${device})` : device;
}

/** Asks to be let in with `key`; why it was not, in the words of who reads, or null. */
async function use(key: Key): Promise<string | null> {
  const [path, body] = "code" in key ? ["/api/devices/pair", { code: key.code, label: deviceName(), ..."Capacitor" in window || navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent) ? { kind: "phone" } : {} }] as const : ["/api/auth", key] as const;
  try {
    const answer = await fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify(body), signal: within(20_000) });
    if (answer.ok) return null;
    return answer.status === 401 ? "code" in key ? door.wrongCode : door.wrongToken : (await refused(await answer.json())).message;
  } catch { return t.connection.lost; }
}

/** Why this device was not let in, by the field that it is said of. */
interface Failed { readonly of: "code" | "token"; readonly why: string }
/** Of what the address brought. */
let before: Failed | null = null;
/** With what the address brought, before anything is asked of the PC; whether it is in then. A device that is in by a pairing of its own spends no other code. */
export async function enter(key: Key): Promise<boolean> {
  if ("code" in key) {
    if (key.code.length < 6) return false;
    const now = await access();
    // where the PC does not say who this is, the code may be meant for another device
    if (now === null) before = { of: "code", why: t.connection.lost };
    if (now === null || now.via === "device") return now !== null;
    // that it is not in is known from here on, also where the line breaks before the rest
    if (!isIn(now)) remember(OUT, "1");
  }
  const why = await use(key), now = await access(), said = why ?? (now && !isIn(now) ? door.cookies : null);
  before = said !== null && !isIn(now) ? { of: "code" in key ? "code" : "token", why: said } : null;
  if (now) remember(OUT, isIn(now) ? null : "1");
  return isIn(now);
}

/** In place of all else while the PC does not let this device in. `wake` asks the PC anew. Once it is `open` this goes by `enters`, at once where somebody `asked` for it in this window. */
export function Door({ open, asked, wake, enters }: { open: boolean; asked: RefObject<boolean>; wake: () => void; enters: () => void }) {
  const [now, setNow] = useState<Access | null>(null), [busy, setBusy] = useState<"code" | "token" | null>(null), [failed, setFailed] = useState(before);
  /** A token that the address brought was refused: its field, which stands folded, says so. */
  const [byAddress] = useState(failed?.of === "token");
  const [code, setCode] = useState(""), codeField = useRef<HTMLInputElement>(null), tokenField = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open && asked.current) enters(); }, [open]);
  useEffect(() => { before = null; void access().then(setNow); }, []);

  const send = async (kind: "code" | "token", key: Key, field: HTMLInputElement | null): Promise<void> => {
    if (busy) return;
    setBusy(kind);
    setFailed(null);
    // from here on: the line to the PC may be there before the answers are
    asked.current = true;
    const why = await use(key), after = why === null ? await access() : null;
    if (why === null && kind === "token" && field) field.value = "";
    if (after) setNow(after);
    setBusy(null);
    // a browser that keeps no cookie is out again at once
    if (why === null && (after === null || isIn(after))) return wake();
    asked.current = false;
    setFailed({ of: kind, why: why ?? door.cookies });
    field?.select();
  };
  const byCode = (event: FormEvent): void => {
    event.preventDefault();
    if (code.length === 6) return void send("code", { code }, codeField.current);
    setFailed({ of: "code", why: door.short });
    codeField.current?.focus();
  };
  const byToken = (event: FormEvent): void => {
    event.preventDefault();
    const { current: field } = tokenField;
    if (field?.value) void send("token", { token: field.value }, field); else field?.focus();
  };

  const FIELD = "h-11 w-full min-w-0 rounded-md border border-edge bg-input px-3 text-strong shadow-sunk", asksToken = now?.reason === "token_required";
  const frame = (inside: ReactNode) => <main data-door className="flex h-full overflow-y-auto bg-panel p-4 pt-safe text-sm"><div className="m-auto flex w-full max-w-90 flex-col gap-4 rounded-xl border border-hair bg-frame p-6 shadow-edge">
    <img src="/icons/icon-192.png?v=sheep2" alt="" width="44" height="44" className="rounded-md" />
    {inside}
    {/* the app that shows this page leads back to its own list of PCs */ "Capacitor" in window && <button type="button" className={BTN} onClick={changePc}>{door.changePc}</button>}
  </div></main>;
  // let in by another window: who types here is not to go on in a chat that comes by itself
  if (open) return frame(<button type="button" className={BTN_PRIMARY} onClick={enters}>{t.openOvis}</button>);
  if (now?.reason === "locked") return frame(<p role="status">{door.locked}</p>);
  // something before the PC may not let it in, or lets this question through alone
  const barred = isIn(now) && failed === null;
  // under its own field: the keyboard of a phone covers what stands further down
  const why = (of: Failed["of"]): ReactNode => failed?.of === of && <p id="door-failed" role="alert" className="text-blocked wrap-anywhere">{failed.why}</p>;
  return frame(<>
    <h1 id="door" className="text-lg font-semibold text-strong">{asksToken ? door.unlock : door.pair}</h1>
    {barred && <><p role="status">{door.locked}</p><button type="button" className={BTN} onClick={() => { asked.current = true; wake(); }}>{t.tryAgain}</button></>}
    {now?.reason === "tailnet_blocked" && <p role="status" className="text-notice">{door.removed}</p>}
    {now?.reason === "other_user" && <p role="status" className="text-notice">{door.someone}</p>}
    <p className="text-dim">{asksToken ? door.either : door.how}</p>
    <form aria-labelledby="door" className="flex flex-col gap-3" onSubmit={byCode}>
      <label className="flex flex-col gap-1 font-medium">{door.code}
        <input ref={codeField} className={`${FIELD} text-center font-mono text-xl tracking-[.2em]`} inputMode="numeric" autoComplete="one-time-code" placeholder="000 000" autoFocus={!byAddress} aria-describedby={failed?.of === "code" ? "door-failed" : undefined} value={code} onChange={({ target }) => { setCode(digitsOf(target.value)); }} />
      </label>
      {why("code")}
      <button type="submit" className={BTN_PRIMARY} disabled={busy !== null}>{busy === "code" ? door.pairing : door.pair}</button>
    </form>
    <details className="text-dim" open={byAddress}>
      <summary className="min-h-7 cursor-pointer touch:min-h-11">{door.other}</summary>
      <form className="mt-2 flex flex-col gap-3" onSubmit={byToken}>
        <label className="flex flex-col gap-1 font-medium">{door.token}<input ref={tokenField} className={`${FIELD} text-field`} type="password" name="token" autoComplete="current-password" autoFocus={byAddress} aria-describedby={failed?.of === "token" ? "door-failed" : undefined} /></label>
        {why("token")}
        <button type="submit" className={BTN_PRIMARY} disabled={busy !== null}>{busy === "token" ? door.unlocking : door.unlock}</button>
      </form>
    </details>
  </>);
}

const changePc = (): void => { void (window as { Capacitor?: { nativePromise?: (plugin: string, method: string, given: object) => Promise<unknown> } }).Capacitor?.nativePromise?.("HerdrShell", "disconnect", {}).catch(() => {}); };
