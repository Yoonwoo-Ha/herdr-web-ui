import { Drawer } from "@base-ui/react/drawer";
import { Check, Copy, ExternalLink, SquareTerminal } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import * as z from "zod/mini";
import { serviceOf } from "./allowance.ts";
import { copy } from "./copy.ts";
import { go } from "./go.ts";
import { within } from "./outbox.ts";
import { TOOL } from "./parts.tsx";
import { inWords } from "./refused.ts";
import { use } from "./used.ts";
import { fetch, HOME, ownAddress } from "./way.ts";
import { t } from "./limits-words.ts";
import { Window } from "./window.tsx";

// The old host runs the program's own sign-in, where no terminal shows it, and ties it to this browser by a cookie
// (apps/host/services/usage/usage-login.ts). It is asked at its own address: it has nothing in /v1.
const Step = z.object({ url: z.nullable(z.string()), user_code: z.nullable(z.string()), wants_code: z.boolean(), ended: z.boolean(), succeeded: z.optional(z.boolean()), account: z.nullish(z.string()) });
const Failed = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

const LOOK_MS = 1_000;
/** A code of Codex's page holds for 15 minutes. */
const LONGEST_MS = 16 * 60_000;
/** The program answers a code sooner than this many looks: after them it has asked again, between two of them. */
const LOOKS = 10;

class Refused extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message); }
}

async function ask(path: string, body?: unknown): Promise<unknown> {
  const answer = await fetch(`/api/usage/login${path}`, { ...body === undefined ? {} : { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }, cache: "no-store", signal: within(45_000) });
  const said: unknown = answer.status === 204 ? null : await answer.json().catch(() => null);
  if (answer.ok) return said;
  const { data } = Failed.safeParse(said);
  throw new Refused(data?.error.code === "follow_unsupported" ? t.onlyInTerminal : data?.error.code === "read_only" ? t.onlyWatches : data ? await inWords(data.error.message) : t.signInFailed, answer.status, data?.error.code ?? "");
}
/** Whether it is over. Also from a page that is being closed: nobody could end it afterwards, and until it ends the account takes no other sign-in. */
async function end(login: string): Promise<boolean> {
  for (let tries = 1; ; tries += 1) {
    const answer = await fetch("/api/usage/login/cancel", { method: "POST", keepalive: true, body: JSON.stringify({ login }), headers: { "content-type": "application/json" }, signal: within(20_000) }).catch(() => null);
    if (answer?.ok || answer?.status === 404) return true;
    if (tries === 3) return false;
    await new Promise((next) => setTimeout(next, LOOK_MS));
  }
}

/** The sign-ins that nobody could end, by whose they are: the next one to the same account ends them first. The host ends them after half an hour. */
const left = new Map<string, string>();

/** To an account the PC lists, by its key, or to a new one, by the name its place gets. */
export type Whose = { readonly account: string } | { readonly name: string };

/** Signs the program on this PC in, and the page for it may be on any device. To close it ends it. */
export function SignIn({ agent, whose, done, close }: { agent: string; whose: Whose; done: () => void; close: () => void }) {
  const name = agent === "claude" ? "Claude Code" : serviceOf(agent), to = JSON.stringify([agent, whose]);
  /** The one that runs, until it is known to be over; whether it is still looked at; and whether this window is gone. */
  const run = useRef({ login: null as string | null, followed: true, closed: false }).current;
  const [step, setStep] = useState<z.infer<typeof Step> | null>(null), [failed, setFailed] = useState<string | null>(null), [moving, setMoving] = useState(false);
  /** The code went out; `taken`: the program went on since, so that it wants one again when it asks; `looks`: so often it still asked. */
  const code = useRef({ sent: false, taken: false, looks: 0 }), [sent, setSent] = useState(false), [sending, setSending] = useState(false), [wrong, setWrong] = useState<string | null>(null), [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    Object.assign(run, { followed: true, closed: false });
    const stop = async (): Promise<void> => {
      run.followed = false;
      const { login } = run;
      if (!login) return;
      if (await end(login)) run.login = null; else left.set(to, login);
    };
    const follow = async (): Promise<void> => {
      const before = left.get(to);
      if (before) { if (!await end(before)) throw new Error(t.signInLost); left.delete(to); }
      if (!run.followed) return;
      const { login_id: id } = z.object({ login_id: z.string() }).parse(await ask("", { provider: agent, ...whose, follow: true }));
      run.login = id;
      if (!run.followed) return stop();
      for (let misses = 0, until = Date.now() + LONGEST_MS; run.followed;) {
        const now = await ask(`/prompt?login=${id}`).then((told) => Step.parse(told), (error: unknown) => {
          misses += 1;
          if (misses > 2 || error instanceof Refused && error.status === 404) throw error instanceof Refused ? error : new Error(t.signInLost);
          return null;
        });
        if (!run.followed) return;
        if (now) {
          misses = 0;
          if (!now.wants_code) code.current.taken = true;
          else if (code.current.sent && (code.current.taken || (code.current.looks += 1) > LOOKS)) { code.current.sent = false; setSent(false); setWrong(t.codeAgain); }
          setStep(now);
          if (now.ended) { Object.assign(run, { login: null, followed: false }); if (now.succeeded) done(); return; }
        }
        if (Date.now() > until) throw new Error(t.signInSlow);
        await new Promise((next) => setTimeout(next, LOOK_MS));
      }
    };
    // React runs this twice while the client is written: only the one that stays may start
    const start = setTimeout(() => void follow().catch((error: unknown) => {
      if (!run.followed) return;
      void stop();
      setFailed(error instanceof Refused || error instanceof Error && [t.signInLost, t.signInSlow].includes(error.message) ? error.message : t.signInFailed);
    }));
    // the browser may bring the page back as it was
    const leave = (): void => { if (run.followed) setFailed(t.signInLost); void stop(); };
    addEventListener("pagehide", leave);
    return () => { clearTimeout(start); removeEventListener("pagehide", leave); run.closed = true; void stop(); };
  }, []);

  /** The same sign-in in a terminal, which everybody sees who sees this PC's terminals. */
  const inTerminal = async (): Promise<void> => {
    run.followed = false;
    setMoving(true);
    try {
      // two of them would write to one place
      if (run.login && !await end(run.login)) throw new Refused(t.signInLost, 0, "");
      run.login = null;
      if (run.closed) return;
      const { pane_id: pane } = z.object({ pane_id: z.string() }).parse(await ask("", { provider: agent, ...whose }));
      if (run.closed) return;
      close();
      go(`${HOME}${ownAddress()}/pane/${encodeURIComponent(pane)}/terminal`);
    } catch (error) { setMoving(false); setFailed(error instanceof Refused ? error.message : t.signInFailed); }
  };
  const send = async (field: HTMLInputElement): Promise<void> => {
    const { value } = field;
    // nothing keeps it, also where it is not known whether it came
    field.value = "";
    setSending(true);
    setWrong(null);
    try {
      Object.assign(code.current, { taken: false, looks: 0 });
      await ask("/code", { login: run.login, code: value.trim() });
      code.current.sent = true;
      setSent(true);
    } catch (error) { setWrong(error instanceof Refused ? error.message : t.codeFailed); }
    setSending(false);
  };

  const over = failed !== null || step?.ended === true, main = "flex min-h-8.5 items-center gap-2 self-start rounded-md bg-primary px-4 font-medium text-on-primary disabled:opacity-50 touch:min-h-11";
  const body = (): ReactNode => {
    if (moving) return <p>{t.signInStarts}</p>;
    if (failed !== null) return <p className="text-blocked">{failed}</p>;
    if (step?.ended) return step.succeeded ? <p>{t.signedIn(step.account ?? null)}</p> : <p className="text-blocked">{t.notSignedIn}</p>;
    if (!step?.url) return <p>{step ? t.signInPage(name) : t.signInStarts}</p>;
    return <>
      <p>{step.user_code !== null && "1. "}{t.openAndSignIn}</p>
      <div className="flex flex-col gap-1.5"><a {...use("signin_open_page")} className={main} href={step.url} target="_blank" rel="noreferrer"><ExternalLink size={16} />{t.openSignInPage}</a><small className="text-xs text-dim">{new URL(step.url).host}</small></div>
      {step.user_code !== null && <>
        <p>{`2. ${t.enterCode}`}</p>
        <p className="flex items-center gap-2"><code className="rounded-md border border-hair bg-input px-3 py-2 font-mono text-lg tracking-widest select-all">{step.user_code}</code>
          <button type="button" {...use("signin_copy_code")} className={TOOL} aria-label={copied === step.user_code ? t.copied : t.copyCode} title={t.copyCode} onClick={() => { const text = step.user_code!; void copy(text).then((done) => setCopied(done ? text : null)); }}>{copied === step.user_code ? <Check size={16} className="text-done" /> : <Copy size={16} />}</button></p>
        <p className="text-dim">{t.waitsForPage}</p></>}
      {step.wants_code && !sent && <form className="flex flex-col gap-2.5" onSubmit={(event) => { event.preventDefault(); if (!sending) void send(event.currentTarget.elements.namedItem("code") as HTMLInputElement); }}>
        <label className="flex flex-col gap-1.5">{t.pasteCode}<input name="code" required readOnly={sending} maxLength={2048} autoComplete="off" spellCheck={false} className="h-8.5 w-full rounded-md border border-line-strong bg-input px-3 text-text outline-none focus:border-accent touch:h-11 touch:text-field" /></label>
        {wrong && <p className="text-blocked">{wrong}</p>}
        <button {...use("signin_send_code")} className={main} disabled={sending}>{sending ? t.sending : t.sendCode}</button></form>}
      {(sent || step.user_code === null && !step.wants_code) && <p className="text-dim">{t.signInEnds}</p>}
    </>;
  };
  return (
    <Window title={t.signInTo(name)} onClose={close} foot={!moving && (over || step) && <>
      {!step?.ended && <button type="button" {...use("signin_in_terminal")} className="flex min-h-8.5 items-center gap-2 rounded-md px-3 text-dim hover:bg-hover touch:min-h-11" onClick={() => void inTerminal()}><SquareTerminal size={16} />{t.inTerminal}</button>}
      {over && <Drawer.Close className={main}>{t.finish}</Drawer.Close>}</>}>
      <div className="flex min-h-0 flex-col gap-3.5 overflow-y-auto overscroll-contain border-t border-hair px-5 py-4" aria-live="polite">{body()}</div>
    </Window>
  );
}
