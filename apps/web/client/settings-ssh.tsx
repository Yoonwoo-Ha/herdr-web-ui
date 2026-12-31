import { ExternalLink, LoaderCircle, Server } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Command, MACHINE_HEADERS } from "./settings-connect.tsx";
import { dw } from "./settings-devices-words.ts";
import { BTN, BTN_PRIMARY, INPUT } from "./settings-parts.tsx";
import { ssh } from "./ssh-words.ts";
import { use } from "./used.ts";
import { fetch } from "./way.ts";

interface Known { name: string; destination: string; detail: string | null }
interface Trouble { why: string; said?: string | undefined; command?: string | undefined }
/** Where Tailscale has a login over SSH approved: the only address of what a PC or ssh says that is made a link. */
const APPROVES = /https:\/\/login\.tailscale\.com\/[\w/.-]+/;

/** What ends it, or what is known of it: the words for `why`, the command for a terminal, and what ssh said itself. */
export function SshTrouble({ why, said, command, children }: Trouble & { /** What a press does about it, before what is done by hand. */ children?: ReactNode }) {
  const link = why === "approval" && said && APPROVES.exec(said)?.[0];
  return <div className="flex flex-col items-start gap-2">
    <p role="alert" className="text-xs text-blocked">{ssh.why[why] ?? ssh.failed}</p>
    {link && <a {...use("connect_ssh")} className={BTN} href={link} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" />{ssh.approve}</a>}
    {children}
    {command && <><p className="text-xs text-dim">{why === "no_ovis" || why === "install" ? ssh.runThere : ssh.run}</p><Command text={command} /></>}
    {said && !link && <Said text={said} />}
  </div>;
}
const Said = ({ text }: { text: string }) => <pre className="scrolls max-h-32 self-stretch rounded-md border border-hair bg-well px-3 py-2 font-mono text-xs whitespace-pre-wrap text-dim wrap-anywhere">{text}</pre>;

/** Add PC over SSH: one of those this PC knows, or where ssh is to go. The PC goes on with it by itself, and is asked again until it is done. `form`: the name by which the button of the window sends it. */
export function SshWay({ form, onAdding }: { form: string; onAdding: (now: { busy: boolean; may: boolean }) => void }) {
  const [known, setKnown] = useState<readonly Known[]>([]), [to, setTo] = useState("");
  const [now, setNow] = useState<{ to: string; installs: boolean; said?: string | undefined } | null>(null), [trouble, setTrouble] = useState<Trouble & { to: string } | null>(null), [done, setDone] = useState<string | null>(null);
  const isHere = useRef(true);
  useEffect(() => { onAdding({ busy: now !== null, may: to.trim() !== "" }); }, [now, to, onAdding]);
  useEffect(() => {
    isHere.current = true;
    void fetch("/api/machines/ssh-candidates", { cache: "no-store" }).then(async (r) => { if (r.ok) { const { pcs } = await r.json() as { pcs?: Known[] }; if (isHere.current && Array.isArray(pcs)) setKnown(pcs); } }).catch(() => {});
    return () => { isHere.current = false; };
  }, []);
  const connect = async (destination: string, installs = false): Promise<void> => {
    if (now || !destination) return;
    setTrouble(null); setDone(null); setNow({ to: destination, installs });
    try {
      for (;;) {
        const r = await fetch("/api/machines/ssh", { method: "POST", headers: MACHINE_HEADERS, body: JSON.stringify({ destination, ...(installs ? { install: true } : {}) }) });
        const answer = await r.json() as { machine?: { name: string }; said?: string; error?: { code?: string; said?: string; command?: string } };
        // the PC is added all the same: whoever asks for it again hears of it
        if (!isHere.current) return;
        if (r.status === 202) { setNow({ to: destination, installs, said: answer.said }); continue; }
        if (answer.machine) { setTo(""); setDone(dw.devices.pcAdded(answer.machine.name)); }
        else setTrouble({ to: destination, why: answer.error?.code?.replace(/^ssh_pc_/, "") ?? "", said: answer.error?.said, command: answer.error?.command });
        break;
      }
    } catch { if (isHere.current) setTrouble({ to: destination, why: "" }); }
    if (isHere.current) setNow(null);
  };
  const approves = now?.said && APPROVES.exec(now.said)?.[0];
  return <>
    {known.length > 0 && <section className="flex flex-col gap-2">
      <h3 className="text-xs font-medium text-dim">{ssh.known}</h3>
      <ul className="flex max-h-56 flex-col gap-1.5 overflow-y-auto rounded-lg bg-well p-1.5 shadow-sunk">{known.map(({ name, destination, detail }) => <li key={destination} className="flex flex-none items-center gap-3 rounded-md bg-frame py-2 pr-2 pl-3">
        <Server size={16} className="flex-none text-dim" aria-hidden="true" /><div className="min-w-0 flex-1"><p className="text-sm font-medium text-strong wrap-anywhere">{name}</p>{detail && detail !== name && <p className="font-mono text-2xs text-dim wrap-anywhere">{detail}</p>}</div>
        <button type="button" {...use("connect_ssh")} className={`${BTN} flex-none`} disabled={now !== null} aria-label={dw.devices.addFound(name)} onClick={() => { setTo(destination); void connect(destination); }}>{now?.to === destination ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : dw.devices.add}</button>
      </li>)}</ul>
    </section>}
    <form id={form} className="flex flex-col gap-3 rounded-lg border border-hair bg-frame p-4 shadow-edge" onSubmit={(e: FormEvent) => { e.preventDefault(); void connect(to.trim()); }}>
      <label className="flex flex-col gap-1.5"><span className="text-xs font-medium text-dim">{ssh.to}</span><input className={`${INPUT} w-full font-mono`} type="text" aria-label={ssh.to} value={to} placeholder={ssh.such} disabled={now !== null} autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => { setTrouble(null); setDone(null); setTo(e.target.value); }} /></label>
      {!now && !done && !trouble && <p className="text-xs text-dim">{ssh.desc}</p>}
      {now && <div className="flex flex-col items-start gap-2" role="status">
        <p className="flex items-center gap-2 text-xs text-strong"><LoaderCircle size={14} className="flex-none animate-spin text-accent" aria-hidden="true" />{(now.installs ? ssh.installs : ssh.connects)(now.to)}</p>
        {approves ? <><p className="text-xs text-dim">{ssh.why["approval"]}</p><a {...use("connect_ssh")} className={BTN} href={approves} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" />{ssh.approve}</a></> : now.said && <Said text={now.said} />}
      </div>}
      {done && <p role="status" className="text-xs text-done">{done}</p>}
      {trouble && <SshTrouble why={trouble.why} said={trouble.said} command={trouble.command}>
        {trouble.why === "no_ovis" && <><button type="button" {...use("connect_ssh")} className={BTN_PRIMARY} onClick={() => void connect(trouble.to, true)}>{ssh.install}</button><p className="text-xs text-dim">{ssh.installNote}</p></>}
      </SshTrouble>}
    </form>
  </>;
}
