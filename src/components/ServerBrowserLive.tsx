import { useEffect, useRef, type ReactNode } from "react";
import { Bot, X } from "lucide-react";

import "./BrowserPanel.css";

import { useT } from "../lib/i18n.ts";
import { agentName } from "../lib/runtimeMove.ts";
import { useServerBrowserLive, type LiveEnd, type ServerBrowserTab } from "../lib/serverBrowser.ts";
import { useServerBrowserControl, type BrowserControlProblem } from "../lib/serverBrowserControl.ts";
import { BrowserPopup } from "./BrowserPopup.tsx";
import { ServerBrowserInput } from "./ServerBrowserInput.tsx";

/**
 * An agent's tab of the browser a PC's server runs (server/browser-host/host.ts) in the file panel's place, as it
 * changes: pictures the PC sends while this shows (server/browser-host/live.ts). The agent goes on meanwhile, until a
 * person takes the tab, as the desktop app's agent tab is taken: then its commands wait, and this device's clicks, keys
 * and typing go to the tab, until it is given back, left, or a minute passes without input. A narrow window shows it
 * over the whole screen (`docked` false).
 */
export function ServerBrowserLive({ machineId, pcName, tab, onClose, panelStart, docked = true }: { machineId: string; pcName: string | null; tab: ServerBrowserTab; onClose: () => void; panelStart?: ReactNode; docked?: boolean }) {
  const t = useT();
  const live = useServerBrowserLive(machineId, tab.id);
  const control = useServerBrowserControl(machineId, tab.id);
  const picture = useRef<HTMLImageElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const title = tab.title || tab.address;
  const ended: Record<LiveEnd, string> = {
    closed: t("This tab was closed."),
    none: t("This tab is gone."),
    busy: t("Too many devices are watching this tab."),
    time: t("Watching stopped after 30 minutes."),
    large: t("This page is too large to show through the relay."),
    lost: t("The connection to this tab was lost."),
  };
  const problems: Record<BrowserControlProblem, string> = {
    busy: t("Someone else has control of this tab."),
    gone: t("This tab is gone."),
    refused: t("This device can only watch."),
    copy: t("The selection could not be copied to this device."),
    too_large: t("At most 200 MB of files can be sent."),
    paste_too_large: t("At most 1 MB of text can be pasted."),
    not_sent: t("The files were not sent. Try again."),
  };
  const holding = control.holder === "you";
  // a page's file chooser asks this device for files: its picker opens where the browser still lets it, else on Choose files
  useEffect(() => {
    if (control.chooser !== null) files.current?.click();
  }, [control.chooser]);
  const content = <>
    <header className="file-viewer-header file-viewer-header-docked">
      <Bot aria-hidden="true" className="file-viewer-glyph" />
      <div className="browser-panel-address">
        <input className="input" value={tab.address} readOnly aria-label={t("Address")} />
      </div>
      <button type="button" className="icon-button file-viewer-action file-viewer-close" aria-label={t("Close")} title={t("Close")} onClick={onClose}><X aria-hidden="true" /></button>
    </header>
    <div className={`browser-panel-holder${holding ? " is-held" : ""}`}>
      <span>{holding ? t("You have control · the agent waits")
        : control.holder === "other" ? t("Someone else has control of this tab.")
        : [tab.agent ? t("{agent} is using it", { agent: agentName(tab.agent) }) : t("An agent is using this tab"), pcName].filter(Boolean).join(" · ")}</span>
      {live.paused === "idle" && live.ended === null && <button type="button" className="btn btn-sm btn-primary" onClick={live.resume}>{t("Keep watching")}</button>}
      {control.available && live.ended === null && <button type="button" className={`btn btn-sm${holding ? " btn-primary" : ""}`} disabled={control.holder === "other"}
        onClick={holding ? control.give : control.take}>{holding ? t("Stop") : t("Take control")}</button>}
    </div>
    {holding && control.chooser !== null && <div className="browser-panel-holder is-held">
      <span>{control.sending === null ? t("The page asks for files.") : t("Sending files… {percent}%", { percent: control.sending })}</span>
      <input ref={files} type="file" hidden multiple={control.chooser.multiple} onChange={(event) => { void control.send([...(event.currentTarget.files ?? [])]); event.currentTarget.value = ""; }} />
      {control.sending === null && <span className="browser-panel-actions">
        <button type="button" className="btn btn-sm" onClick={control.dismiss}>{t("Cancel")}</button>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => files.current?.click()}>{t("Choose files")}</button>
      </span>}
    </div>}
    {live.ended !== null && <p className="browser-panel-refused" role="status">{ended[live.ended]}</p>}
    {control.problem !== null && <p className="browser-panel-refused" role="alert">{problems[control.problem]}</p>}
    <div className="file-viewer-body browser-panel-body">
      {live.picture !== null && <img ref={picture} className="browser-panel-live" src={live.picture} alt={title} draggable={false} onLoad={live.drawn} />}
      {holding && <ServerBrowserInput picture={picture} onInput={control.input} />}
    </div>
  </>;
  if (!docked) return <BrowserPopup label={title} whole className="browser-panel-popup" keysToPage={holding} onClose={onClose}>{content}</BrowserPopup>;
  return (
    <div className="file-panel web-panel browser-panel">
      {panelStart}
      <section className="file-viewer file-viewer-docked" aria-label={title}>{content}</section>
    </div>
  );
}
