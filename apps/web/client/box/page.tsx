import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";
import { use } from "../used.ts";
import { APP, drawsIn, fetch } from "../way.ts";
import { say } from "../spoken.tsx";
import { nameOf, urlOf } from "./files.ts";
import { Note } from "./frame.tsx";
import { givesBack, guards } from "./keyboard.ts";
import { t } from "./words.ts";

/** So long after the PC could not give it, it is asked again. */
const AGAIN_MS = 3_000;
/** The page with what stands beside it put into it by the PC, which `text` is without; null until it is here. `n` is another number for each. As a picture beside it may be another too, it is asked for again when an agent has done its work. */
function useWhole(pc: PcView, pane: Pane, path: string, text: string): { html: string; n: number } | null {
  const [whole, setWhole] = useState<{ html: string; tag: string; n: number } | null>(null), now = useRef(whole), [asked, again] = useState(0), url = urlOf(pc.address, pane.id, path, { page: "" });
  now.current = whole;
  useEffect(() => {
    const over = new AbortController(), before = now.current, show = (html: string, tag: string): void => { if (!over.signal.aborted) setWhole({ html, tag, n: (before?.n ?? 0) + 1 }); };
    let later: ReturnType<typeof setTimeout> | undefined, answered = false;
    fetch(url, { signal: over.signal, headers: before?.tag ? { "if-none-match": before.tag } : {} }).then(async (answer) => {
      answered = answer.status < 500;
      // an older PC sends the file itself, in whatever letters
      if (answer.ok) show(new TextDecoder("utf-8", { fatal: true }).decode(await answer.arrayBuffer()), answer.headers.get("etag") ?? ""); else if (answer.status !== 304) throw new Error(`${url}: ${answer.status}`);
    }).catch(() => {
      if (over.signal.aborted) return;
      // what was read of it is better than nothing
      if (!before) show(text, "");
      if (!answered) later = setTimeout(() => again((n) => n + 1), AGAIN_MS);
    });
    return () => { over.abort(); clearTimeout(later); };
  }, [url, text, pane.status === "working", pc.connection === "live", asked]);
  return whole;
}

/** Whether a page whose scripts run can send out what it reads, by the names of the servers it has the browser connect to. Chromium from 152 on lets it reach none but the one this page is from (`pageHeaders` in packages/wire/page.ts); no other browser can be told so, and an app that brings its own copy of this client may not. */
const SENDS = APP !== undefined || !(Number(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]) >= 152);

/**
 * Where such a page takes the keyboard while somebody types, `took` is called, which has to take the scripts away: as often as
 * it is taken back it would take it again, and where such a page `SENDS`, it can send out what was typed too.
 */
function useKeyboard(frame: RefObject<HTMLIFrameElement | null>, scripts: boolean, took: () => void): void {
  const back = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!scripts) {
      // the page that took it has just gone
      if (back.current) givesBack(back.current);
      back.current = null;
      return;
    }
    const gone = new AbortController();
    guards(frame, {
      // the document around it knows it of the last seconds. Not asked where that is plain: a page can keep the answer waiting
      pressed: (answer) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = ({ data }) => { port1.close(); answer(data !== false); };
        frame.current!.contentWindow!.postMessage({ type: "ovis-pressed" }, "*", [port2]);
      },
      takes: (field) => { back.current = field; say(t.tookKeyboard); took(); },
    }, gone.signal);
    return () => gone.abort();
  }, [scripts]);
}

/**
 * An HTML file as the page it is, in a frame that reaches nothing of Ovis (packages/wire/page.ts). It opens without its
 * scripts, and with them once somebody asks, until this part begins anew: a page that runs wild is put right by that.
 * `cut`: `text` is only its beginning.
 */
export function Page({ pc, pane, path, text, cut }: { pc: PcView; pane: Pane; path: string; text: string; cut: boolean }) {
  const whole = useWhole(pc, pane, path, text), [scripts, setScripts] = useState<"off" | "on" | "took">("off"), frame = useRef<HTMLIFrameElement>(null), sent = useRef("");
  const all = cut ? whole?.html ?? "" : text, runs = useMemo(() => /<script|[\s"'/]on[a-z]+\s*=/i.test(all), [all]), on = scripts === "on", key = `${on} ${whole?.n}`;
  useKeyboard(frame, on, () => setScripts("took"));
  // the button that was pressed is gone
  useLayoutEffect(() => { if (on) frame.current?.focus({ preventScroll: true }); }, [on]);
  return <>
    {runs && !on && <div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-hair px-safe-3 py-1 text-sm text-dim">
      <p className="min-w-[min(100%,11rem)] flex-1">{scripts === "took" ? t.tookKeyboard : t.scriptsOff}{SENDS && ` ${t.scriptsSend}`}</p>
      <button type="button" {...use("file_run_scripts")} className="ml-auto min-h-8.5 flex-none rounded-md px-2 font-semibold text-accent hover:bg-hover touch:min-h-11" onClick={() => setScripts("on")}>{t.runScripts}</button>
    </div>}
    {whole ? <iframe key={key} ref={frame} className="min-h-0 w-full flex-1 bg-[#fff]" src={drawsIn} sandbox="allow-scripts" referrerPolicy="no-referrer" title={nameOf(path)}
      onLoad={({ currentTarget }) => { if (sent.current !== key) currentTarget.contentWindow!.postMessage({ type: "ovis-page", html: whole.html, scripts: on }, "*"); sent.current = key; }} /> : <Note>{t.opening}</Note>}
  </>;
}
