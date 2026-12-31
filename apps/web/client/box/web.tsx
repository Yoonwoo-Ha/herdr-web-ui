import { ExternalLink, Globe, RotateCw } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Awaited } from "../awaited.tsx";
import { useBesideIt } from "../handed.ts";
import { later } from "../later.ts";
import { pcOf, showsPages } from "../pcs.ts";
import { touch } from "../settings.ts";
import { use } from "../used.ts";
import { SERVED } from "../way.ts";
import { t } from "./words.ts";
import { type BoxProps, Frame, Note, TOOL } from "./frame.tsx";
import { useGuarded } from "./keyboard.ts";
import { BROWSER, NO_PAGE, wanted } from "./open.ts";
import { pageTyped, reached } from "./pages.ts";

const useBrowser = later(() => import("./browser.tsx"));
/** The page in the browser of the PC, which comes with all that shows and drives it. */
function BrowserBox(given: BoxProps & { empty?: ReactNode }) {
  const browser = useBrowser();
  return browser ? <browser.Browser {...given} /> : <Frame icon={Globe} name={t.webPage} {...given.ends}><Note><Awaited part={useBrowser} /></Note></Frame>;
}

/** A page that a program on the PC serves, such as the site an agent works on; and where none is named, on a computer the one in the PC's browser. */
export function WebBox({ at, ...given }: BoxProps & { at: string }) {
  const { pc, pane, ends } = given, beside = useBesideIt(pc, pane.id), [loads, setLoads] = useState(0), [typed, setTyped] = useState(""), [wrong, setWrong] = useState(false), frame = useGuarded();
  // the servers of another PC are not reached from here
  const name = at === NO_PAGE ? t.webPage : at.replace(/^https?:\/\//i, "").replace(/\/$/, ""), near = SERVED && pc.address === "";
  if (at === NO_PAGE && !touch && !pc.watch) {
    if (pcOf(pc)?.browses) return <BrowserBox {...given} />;
    if (!near) return <Frame icon={Globe} name={name} {...ends}><Note><span className="block text-balance">{t.showsNoPage(pc.name)}</span></Note></Frame>;
  }
  const asks = at === NO_PAGE && <form className="m-auto w-80 max-w-full p-4" onSubmit={(event) => { event.preventDefault(); const page = pageTyped(typed); if (page) ends.show(`web/${encodeURIComponent(page)}`); else setWrong(true); }}>
      <label className="text-sm text-dim">{t.whichPage}<input className="mt-2 h-11 w-full rounded-md border border-hair-strong bg-panel px-3 font-mono text-text outline-none focus:border-accent touch:text-field" value={typed} onChange={({ target }) => { setTyped(target.value); setWrong(false); }} placeholder="localhost:5173" inputMode="url" autoFocus autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} aria-invalid={wrong} /></label>
      {wrong && <p role="alert" className="mt-2 text-sm text-blocked">{t.onlyLocalPages}</p>}
    </form>;
  // until its PC has said whether it shows one, nobody is asked, and no keyboard comes
  if (asks && touch && !pcOf(pc)) return <Frame icon={Globe} name={name} {...ends}>{null}</Frame>;
  if (asks) return showsPages(pc) ? <BrowserBox {...given} empty={asks} /> : <Frame icon={Globe} name={name} {...ends}>{asks}</Frame>;
  const page = near ? reached(at, location) : null;
  // the browser of the PC reaches it, where no page of the agent's is in its place
  const inBrowser = showsPages(pc) && !beside && !pane.page?.driven && <button type="button" {...use("web_in_browser")} className="mx-auto mt-3 block text-accent" onClick={() => { wanted.set(`${pc.address}|${pane.id}`, at); ends.show(BROWSER); }}>{t.inBrowserOf(pc.name)}</button>;
  const alone = page && <a {...use("web_open_alone")} href={page.url} target="_blank" rel="noreferrer" className="text-accent">{t.openAlone}</a>;
  return <Frame icon={Globe} name={name} is="web_page" {...ends} tools={page && <>
    {page.framed && <button type="button" {...use("web_reload")} className={TOOL} aria-label={t.reload} title={t.reload} onClick={() => setLoads(loads + 1)}><RotateCw size={16} /></button>}
    <a {...use("web_open_alone")} className={TOOL} href={page.url} target="_blank" rel="noreferrer" aria-label={t.openAlone} title={t.openAlone}><ExternalLink size={16} /></a>
  </>}>
    {page?.framed ? <iframe key={loads} ref={frame} className="min-h-0 w-full flex-1 bg-[#fff]" src={page.url} title={name} sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads" />
      : <Note>{page ? <>{t.notFramed}<br />{alone}</> : near ? t.onlyLocalPages : t.onOtherPc(pc.name)}{inBrowser}</Note>}
  </Frame>;
}
