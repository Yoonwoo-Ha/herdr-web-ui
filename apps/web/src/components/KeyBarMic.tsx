import { useCallback, useEffect, useMemo, useRef } from "react";

import { MicButton, VoiceRecordingPill, useDictation } from "./VoiceInput.tsx";
import { useSettingsSelector } from "../lib/settingsSelectors.ts";

/**
 * The floating key bar's mic while typing goes straight to the terminal. A dictation may still
 * revise its words while the take runs, and a terminal cannot take typed text back, so what is said
 * is held here and typed in once the take ends. Text the pane cannot take then (a lost connection,
 * a held draft) waits in the input line's draft instead of being sent later.
 */
export function KeyBarMic({ owner, active, connected, onInsert, onHold, onNote, onDictating }: {
  /** the pane this terminal shows now (paneStorageId): a take is typed only into the pane it began in */
  owner: string;
  active: boolean;
  connected: boolean;
  onInsert: (text: string) => false | Promise<true | string>;
  onHold: (text: string, owner: string) => void;
  onNote: (note: string | null) => void;
  onDictating?: (active: boolean) => void;
}) {
  const voicePolishTerminal = useSettingsSelector((s) => s.voicePolishTerminal);
  const box = useRef<HTMLTextAreaElement>(null);
  const said = useRef("");
  const recording = useRef(false);
  // a cancelled take types nothing, not even a transcript that answers after the cancel
  const cancelled = useRef(false);
  const ownerNow = useRef(owner);
  ownerNow.current = owner;
  const activeNow = useRef(active);
  activeNow.current = active;
  const takeOwner = useRef(owner);
  const flush = useCallback((): void => {
    const text = said.current;
    said.current = "";
    if (text.trim() === "") return;
    const from = takeOwner.current;
    if (from !== ownerNow.current || !activeNow.current) {
      onHold(text, from);
      return;
    }
    const sent = onInsert(text);
    if (sent === false) onHold(text, from);
    else void sent.then((result) => { if (result !== true) { onHold(text, from); onNote(result); } });
  }, [onHold, onInsert, onNote]);
  const dictation = useDictation({
    mode: "terminal",
    onDictating,
    active,
    connected,
    polish: voicePolishTerminal,
    box,
    read: () => said.current,
    write: (value) => {
      if (cancelled.current) return;
      said.current = value;
      if (!recording.current) flush();
    },
    onNote,
  });
  const state = dictation.voice.state;
  recording.current = state !== "idle";
  useEffect(() => {
    if (state === "starting") {
      cancelled.current = false;
      takeOwner.current = ownerNow.current;
    }
    if (state === "idle" && !cancelled.current) flush();
  }, [state, flush]);
  const engineCancel = dictation.voice.cancel;
  const withCancel = useMemo(() => ({
    ...dictation,
    voice: { ...dictation.voice, cancel: () => { cancelled.current = true; said.current = ""; engineCancel(); } },
  }), [dictation, engineCancel]);
  // the bar has no room for a mic that cannot record here (dictation off, an http page, no engine)
  if (!dictation.shown || !dictation.voice.available) return null;
  return (
    <span className="key-bar-mic">
      <MicButton dictation={withCancel} disabled={!connected} />
      <VoiceRecordingPill dictation={withCancel} align="end" />
    </span>
  );
}
