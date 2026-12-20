/** Dictated text is only inserted at the caret; nothing here ever sends. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Check, Mic, Square, X } from "lucide-react";

import "./VoiceInput.css";

import { cn } from "./ui/cn.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useSettings, wantsVoiceInput } from "../lib/settings.ts";
import { isMacPlatform, isVoiceShortcut } from "../lib/shortcuts.ts";
import { applyDictation, useVoiceInput, type InsertedSpan, type VoiceError, type VoiceInput, type VoiceText, type VoiceUnavailable } from "../lib/voice.ts";
import { VOICE_MAX_SECONDS, type VoiceMode } from "../../../../packages/protocol/voice.ts";

function errorNote(t: Translate, error: VoiceError | VoiceUnavailable): string | null {
  switch (error) {
    case "insecure": return t("Voice input needs HTTPS");
    case "permission": return t("Microphone access was denied; allow it in the browser's site settings (the icon beside the address bar), or type your message instead.");
    case "no_mic": return t("No microphone found");
    case "speech_unavailable": return t("Speech recognition is off or unavailable on this device");
    case "not_configured": return t("Add an OpenAI API key in Settings > Voice input");
    case "provider_auth": return t("The OpenAI key was refused");
    case "provider":
    case "network": return t("Transcription failed");
    case "too_large": return t("Recording is too long");
    case "no_speech": return t("No speech was heard");
    case "unsupported": return t("This browser cannot record audio");
    case "disabled": return null;
  }
}

const BAR_COUNT = 7;

interface VoiceTarget { mode: VoiceMode; box: RefObject<HTMLTextAreaElement | null>; voice: () => VoiceInput; press: () => void; shortcutEnabled: () => boolean }
const targets = new Set<VoiceTarget>();
let held: VoiceTarget | null = null;

function shortcutTarget(): VoiceTarget | null {
  const usable = [...targets].filter((target) => target.shortcutEnabled() && target.voice().available && target.box.current !== null && target.box.current.getClientRects().length > 0);
  return usable.find((target) => target.box.current === document.activeElement)
    ?? usable.find((target) => target.mode === "chat")
    ?? usable[0] ?? null;
}

function releaseHeld(): void {
  const target = held;
  held = null;
  target?.voice().release();
}

function onShortcutDown(event: KeyboardEvent): void {
  if (!isVoiceShortcut(event, isMacPlatform())) return;
  const target = shortcutTarget();
  if (!target) return;
  // a focused terminal must not also get the key (xterm would send ^@ for it)
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat || held) return;
  held = target;
  target.press();
}

function onShortcutUp(event: KeyboardEvent): void {
  if (held && (event.code === "Space" || event.key === " " || event.key === "Shift" || event.key === "Meta" || event.key === "Control")) releaseHeld();
}

function registerTarget(target: VoiceTarget): () => void {
  if (targets.size === 0) {
    window.addEventListener("keydown", onShortcutDown, true);
    window.addEventListener("keyup", onShortcutUp, true);
    window.addEventListener("blur", releaseHeld);
  }
  targets.add(target);
  return () => {
    targets.delete(target);
    if (held === target) held = null;
    if (targets.size > 0) return;
    window.removeEventListener("keydown", onShortcutDown, true);
    window.removeEventListener("keyup", onShortcutUp, true);
    window.removeEventListener("blur", releaseHeld);
  };
}

export interface DictationOptions {
  /** A mounted sibling must not own the global shortcut or retain a recording after selection leaves. */
  active?: boolean;
  onDictating?: ((active: boolean) => void) | undefined;
  mode: VoiceMode;
  connected: boolean;
  polish: boolean;
  phone?: boolean;
  keywords?: () => string[];
  box: RefObject<HTMLTextAreaElement | null>;
  read: () => string;
  write: (value: string, caret: number) => void;
  maxLength?: number;
  onNote: (note: string | null) => void;
}

export interface Dictation {
  shown: boolean;
  connected: boolean;
  voice: VoiceInput;
  forget: () => void;
  partial: string;
  press: () => void;
}

export function useDictation(options: DictationOptions): Dictation {
  const t = useT();
  const { settings } = useSettings();
  const wanted = wantsVoiceInput(settings.voiceInput, options.mode, options.phone === true);
  const [partial, setPartial] = useState("");
  const latest = useRef(options);
  latest.current = options;
  const spans = useRef(new Map<number, InsertedSpan>());

  const apply = useCallback((result: VoiceText): void => {
    if (latest.current.active === false) return;
    const { box, read, write, maxLength, onNote } = latest.current;
    const value = read();
    const element = box.current;
    const live = element !== null && element.value === value;
    const selection = live ? { start: element.selectionStart, end: element.selectionEnd } : { start: value.length, end: value.length };
    const next = applyDictation(value, selection, spans.current, result, maxLength);
    if (next === "too_long") onNote(t("The dictation does not fit in the box"));
    else if (next) write(next.value, next.caret);
  }, [t]);

  // An answer that lands while an IME is composing (a Hangul syllable half typed) would rewrite the
  // box under the composition and break it: it waits for compositionend, in arrival order. Only
  // a composition something was typed into holds it: Android keyboards (HeliBoard, Gboard) also
  // open one on the word at the caret with nothing typed, until the next key (#2488), and Chrome
  // raises compositionstart and compositionupdate for that but no input.
  const open = useRef(false);
  const composing = useRef(false);
  const held = useRef<VoiceText[]>([]);
  const onText = useCallback((result: VoiceText): void => {
    if (composing.current || held.current.length > 0) held.current.push(result);
    else apply(result);
  }, [apply]);

  useEffect(() => {
    const element = options.box.current;
    if (!element) return;
    const start = (): void => { open.current = true; };
    const typed = (): void => { if (open.current) composing.current = true; };
    const end = (): void => {
      open.current = false;
      composing.current = false;
      // after the input event that commits the syllable, so read() already holds it
      setTimeout(() => {
        if (composing.current) return;
        const waiting = held.current.splice(0);
        for (const result of waiting) apply(result);
      }, 0);
    };
    element.addEventListener("compositionstart", start);
    element.addEventListener("input", typed);
    element.addEventListener("compositionend", end);
    return () => {
      element.removeEventListener("compositionstart", start);
      element.removeEventListener("input", typed);
      element.removeEventListener("compositionend", end);
    };
  }, [options.box, apply]);
  useEffect(() => () => { held.current = []; }, []);

  const voice = useVoiceInput({
    mode: options.mode,
    enabled: wanted,
    polish: options.polish,
    keywords: options.keywords,
    onText,
    onPartial: setPartial,
  });
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const shown = wanted && (settings.voiceInput === "on" || voice.available);

  const engineCancel = voice.cancel;
  const cancel = useCallback((): void => { held.current = []; engineCancel(); }, [engineCancel]);
  const forget = useCallback((): void => { spans.current.clear(); held.current = held.current.filter((result) => result.phase === "raw"); }, []);

  const press = useCallback((): void => {
    if (voiceRef.current.state === "idle") { setPartial(""); latest.current.onNote(null); }
    voiceRef.current.press();
  }, []);

  useEffect(() => {
    if (voice.error) latest.current.onNote(errorNote(t, voice.error));
  }, [voice.error, t]);

  useEffect(() => {
    if (voice.state === "idle") setPartial("");
  }, [voice.state]);

  useEffect(() => {
    if (!options.connected || options.active === false) cancel();
  }, [options.connected, options.active, cancel]);

  const active = voice.state !== "idle";
  const { onDictating } = options;
  useLayoutEffect(() => {
    if (!active || !onDictating) return;
    onDictating(true);
    return () => onDictating(false);
  }, [active, onDictating]);

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, cancel]);

  const shortcutEnabled = useRef(true);
  shortcutEnabled.current = settings.shortcutOverrides.voice !== null;
  useEffect(() => {
    if (!shown || options.active === false) return;
    return registerTarget({ mode: latest.current.mode, box: latest.current.box, voice: () => voiceRef.current, press, shortcutEnabled: () => shortcutEnabled.current });
  }, [shown, press, options.active]);

  return { shown, connected: options.connected, voice: { ...voice, cancel }, forget, partial, press };
}

export function MicButton({ dictation, className = "", disabled = false }: { dictation: Dictation; className?: string; disabled?: boolean }) {
  const t = useT();
  const { voice, connected, press } = dictation;
  const recording = voice.state === "starting" || voice.state === "recording";
  const reason = voice.unavailableReason ? errorNote(t, voice.unavailableReason) : null;
  // a touch cannot hold the browser's recognition (below), so its label promises no hold
  const label = recording ? t("Insert dictation") : voice.engine === "browser" ? t("Dictate") : t("Dictate (hold)");
  // a pointer already acted on pointerdown, so the click that follows its release is skipped;
  // a touch tap's click has detail 0 like a keyboard's, so detail cannot tell them apart
  const pointerUpAt = useRef(-Infinity);
  // only the pointer that pressed may release a hold: another one's pointerup (a right-click) is not it
  const holding = useRef<number | null>(null);
  // iOS lets browser speech start only from a user activation, which a touch's pointerdown is not
  // (#2343): there the tap's click starts or finishes the take, as the take stood at its pointerdown,
  // so a take that ended on its own meanwhile is not started again; a touch hold is not push-to-talk
  const tap = useRef<"start" | "finish" | null>(null);
  // a touch hold ends with no click: its gesture is stale by the next click (Enter or Space)
  const tapUpAt = useRef(-Infinity);
  return (
    <span className={cn("group/mic voice-mic-wrap", className)} data-state={voice.state}>
      <span
        className="voice-mic-ring absolute inset-0 rounded-pill bg-accent opacity-0 pointer-events-none transition-opacity duration-[var(--dur-fast)] ease-out group-data-[state=starting]/mic:opacity-25 group-data-[state=recording]/mic:opacity-25 motion-reduce:hidden"
        ref={voice.bindRing}
        aria-hidden="true"
      />
      <button
        type="button"
        className="voice-mic disabled:opacity-70 disabled:cursor-default aria-pressed:bg-accent aria-pressed:border-accent aria-pressed:text-bg hover:[&:not(:disabled):not([aria-pressed=true])]:bg-hover motion-reduce:transition-none"
        aria-label={label}
        aria-pressed={recording}
        title={reason ?? label}
        disabled={disabled || !voice.available || !connected}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          // focus and the soft keyboard stay where they are
          event.preventDefault();
          if (event.pointerType !== "mouse" && voice.engine === "browser") {
            tap.current = recording ? "finish" : "start";
            return;
          }
          tap.current = null;
          holding.current = event.pointerId;
          event.currentTarget.setPointerCapture(event.pointerId);
          press();
        }}
        onPointerUp={(event) => {
          if (tap.current !== null) tapUpAt.current = performance.now();
          if (event.pointerId !== holding.current) return;
          holding.current = null;
          pointerUpAt.current = performance.now();
          voice.release();
        }}
        onPointerCancel={(event) => {
          tap.current = null;
          if (event.pointerId !== holding.current) return;
          holding.current = null;
          voice.release();
        }}
        onClick={() => {
          const gesture = performance.now() - tapUpAt.current < 500 ? tap.current : null;
          tap.current = null;
          if (gesture === "finish") voice.finish();
          else if (gesture === "start") press();
          else if (performance.now() - pointerUpAt.current > 500) press();
        }}
      >
        {recording ? <Square aria-hidden="true" /> : <Mic aria-hidden="true" />}
      </button>
    </span>
  );
}

function clock(totalSeconds: number): string {
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

const PILL_BUTTON_CLASS =
  "voice-pill-button inline-flex flex-none items-center justify-center w-[calc(var(--control-h)-var(--space-1))] h-[calc(var(--control-h)-var(--space-1))] p-0 border-0 rounded-pill cursor-pointer touch-manipulation disabled:opacity-50 disabled:cursor-default [&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)] [@media(pointer:coarse)]:relative [@media(pointer:coarse)]:before:content-[''] [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:inset-[min(0px,calc((100%-var(--touch-target))/2))]";

/**
 * Always mounted, so CSS transitions carry both ways (a cancel mid-entrance reverses) and the
 * live region exists before it speaks.
 */
export function VoiceRecordingPill({ dictation, align }: { dictation: Dictation; align: "start" | "end" }) {
  const t = useT();
  const { voice, partial } = dictation;
  const { state } = voice;
  const open = state !== "idle";
  const seconds = Math.floor(voice.elapsedMs / 1000);
  const left = VOICE_MAX_SECONDS - seconds;
  const ending = state === "recording" && left <= 10;
  const label = state === "transcribing" ? t("Transcribing…")
    : state === "starting" ? t("Ready…")
    : voice.silent ? t("No microphone input")
    : t("Recording");
  return (
    <div
      className={cn(
        "voice-pill absolute bottom-[calc(100%+var(--space-2))] z-[var(--z-popover)] flex items-center gap-[var(--space-2)] max-w-[calc(100%-var(--space-4))] h-[calc(var(--control-h)+var(--space-1))] px-[var(--space-1)] py-0 border [border-width:var(--hairline)] border-border-hairline-active rounded-pill bg-surface-overlay shadow-menu text-text-strong text-sm whitespace-nowrap motion-reduce:transition-none motion-reduce:transform-none",
        align === "start" ? "origin-bottom-left" : "right-[var(--space-2)] origin-bottom-right",
        open
          ? "is-open opacity-100 transform-none visible pointer-events-auto [transition:opacity_var(--dur-base)_var(--ease-spring),transform_var(--dur-base)_var(--ease-spring),visibility_0s]"
          : "opacity-0 [transform:scale(0.96)] invisible pointer-events-none [transition:opacity_var(--dur-fast)_var(--ease-out),transform_var(--dur-fast)_var(--ease-out),visibility_0s_linear_var(--dur-fast)]",
      )}
      data-state={state}
      data-align={align}
      aria-hidden={!open}
    >
      <button type="button" className={cn(PILL_BUTTON_CLASS, "voice-cancel bg-transparent text-text-dim hover:bg-hover hover:text-text-strong")} aria-label={t("Cancel dictation")} title={t("Cancel dictation")}
        tabIndex={open ? 0 : -1} onPointerDown={(event) => event.preventDefault()} onClick={() => voice.cancel()}>
        <X aria-hidden="true" />
      </button>
      <span
        className={cn(
          "voice-pill-dot flex-none w-[var(--dot-size)] h-[var(--dot-size)] rounded-pill bg-accent transition-opacity duration-[var(--dur-fast)] ease-out",
          state === "starting" && "opacity-40",
          state === "transcribing" && "[animation:pulse_var(--dur-pulse)_var(--ease-pulse)_infinite] motion-reduce:animate-none",
        )}
        aria-hidden="true"
      />
      <span className="voice-pill-label flex-none font-semibold" role="status" aria-live="polite">{open ? label : ""}</span>
      {partial !== "" && <span className="voice-pill-partial flex-[0_1_auto] min-w-0 max-w-[18em] overflow-hidden text-text-dim text-ellipsis" title={partial}>{partial}</span>}
      <span
        className={cn(
          "voice-bars flex flex-none items-center gap-[var(--space-px-3)] h-[var(--voice-wave-h)] origin-center [transition:transform_var(--dur-base)_var(--ease-spring),opacity_var(--dur-base)_var(--ease-out)] motion-reduce:transition-none motion-reduce:hidden",
          state === "transcribing" && "opacity-0 [transform:scaleX(0)]",
        )}
        ref={voice.bindBars}
        aria-hidden="true"
      >
        {Array.from({ length: BAR_COUNT }, (_, index) => <span key={index} data-voice-bar="" className="w-[var(--space-px-3)] h-full rounded-pill bg-accent origin-center [transform:scaleY(0.12)] will-change-transform" />)}
      </span>
      <span className="voice-meter hidden motion-reduce:block flex-none w-[var(--thumb-w)] h-[var(--space-1)] overflow-hidden rounded-pill bg-switch-track shadow-inset" aria-hidden="true">
        <span ref={voice.bindMeter} className="block w-full h-full bg-accent [transform-origin:left_center] [transform:scaleX(0)]" />
      </span>
      <span className={cn("voice-timer flex-none min-w-[4ch] font-mono text-meta tabular-nums text-right", ending ? "is-ending text-accent font-semibold" : "text-text-dim")} aria-hidden="true">
        {clock(ending ? Math.max(0, left) : seconds)}
      </span>
      <button type="button" className={cn(PILL_BUTTON_CLASS, "voice-done bg-primary text-primary-text hover-fine:hover:enabled:bg-primary-hover")} aria-label={t("Insert dictation")} title={t("Insert dictation")}
        tabIndex={open ? 0 : -1} disabled={state === "transcribing"} onPointerDown={(event) => event.preventDefault()} onClick={() => voice.finish()}>
        <Check aria-hidden="true" />
      </button>
    </div>
  );
}
