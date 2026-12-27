import { useCallback, useEffect, useState } from "react";
import { readUpdateChannel, type UpdateChannel } from "../../../../packages/protocol/update.ts";
import { callNative, hasNativeMethod } from "../../../../next/bridge/lib/nativeApp.ts";

type PreviewAction = "state" | "check" | "install" | "channel";

/** The app's version and its own check, for Settings → About (PreviewUpdater.java state) */
interface AppUpdate {
  version: string;
  phase: "off" | "idle" | "checking" | "latest" | "downloading" | "ready" | "failed";
  update: string | null;
  percent: number | null;
  error: string | null;
  /** Get beta updates: the channel the app follows, null where it offers no choice */
  channel: UpdateChannel | null;
}

const APP_PHASES: ReadonlySet<string> = new Set<AppUpdate["phase"]>(["off", "idle", "checking", "latest", "downloading", "ready", "failed"]);

function readAppUpdate(value: unknown): AppUpdate | null {
  const state = value as Partial<Record<keyof AppUpdate, unknown>> | null;
  if (typeof state?.version !== "string" || state.version === "" || typeof state.phase !== "string" || !APP_PHASES.has(state.phase)) return null;
  const text = (field: unknown) => typeof field === "string" && field !== "" ? field : null;
  // a download and a held update name their version
  if ((state.phase === "downloading" || state.phase === "ready") && text(state.update) === null) return null;
  const percent = typeof state.percent === "number" && Number.isFinite(state.percent) ? Math.min(100, Math.max(0, Math.floor(state.percent))) : null;
  const channel = typeof state.channel === "string" ? readUpdateChannel(state.channel) : null;
  return { version: state.version, phase: state.phase as AppUpdate["phase"], update: text(state.update), percent, error: text(state.error), channel };
}

export interface PhoneAppUpdate {
  /** the app's own name (Ovis Preview, Ovis Nightly) */
  name: string;
  state: AppUpdate;
  check(): void;
  install(): void;
  /** writes the channel and checks it at once; null where the app has no Get beta updates */
  setChannel: ((channel: UpdateChannel) => void) | null;
}

/** An app from before the name was sent is a preview build: it was the only one with a feed */
export function readAppName(value: unknown): string {
  const name = (value as { name?: unknown } | null)?.name;
  return typeof name === "string" && name !== "" ? name : "Ovis Preview";
}

/**
 * Settings → About's row for the phone's preview app and the Nightly (the Android build types "preview" and "nightly",
 * PreviewUpdater): its version, a check that downloads a newer build, Restart to Update, which hands it to the system
 * installer, and in the Nightly, Get beta updates (channel "beta" on, "stable" off). Null in a browser, in every other
 * app build (they answer "off"), and in an app from before the method.
 */
export function usePreviewAppUpdate(): PhoneAppUpdate | null {
  const [native] = useState(() => hasNativeMethod("HerdrShell", "previewUpdate"));
  const [state, setState] = useState<AppUpdate | null>(null);
  const [name, setName] = useState("Ovis Preview");
  const ask = useCallback(async (action: PreviewAction, options: Record<string, unknown> = {}) => {
    const raw = await callNative<unknown>("HerdrShell", "previewUpdate", { action, ...options });
    const answer = readAppUpdate(raw);
    if (answer) {
      setState(answer);
      setName(readAppName(raw));
    }
    return answer;
  }, []);
  // a check already running (the one when the app opens) is joined, so the row hears when it ends
  useEffect(() => {
    if (!native) return;
    void ask("state").then((now) => {
      if (now?.phase === "checking" || now?.phase === "downloading") return ask("check");
    }).catch(() => {});
  }, [native, ask]);
  // the native check answers once it and any download are over: until then the row says it is checking
  const check = useCallback(() => {
    setState((now) => now && { ...now, phase: "checking", error: null });
    // a refused check ends the checking phase, so the row can be tried again
    void ask("check").catch((error: unknown) => {
      setState((now) => now && { ...now, phase: "failed", error: error instanceof Error ? error.message : String(error) });
    });
  }, [ask]);
  const install = useCallback(() => { void ask("install").catch(() => {}); }, [ask]);
  // the switch follows the app's answer, so a setting that was not saved leaves it as it was
  const setChannel = useCallback((channel: UpdateChannel) => { void ask("channel", { channel }).catch(() => {}); }, [ask]);
  return native && state && state.phase !== "off"
    ? { state, name, check, install, setChannel: state.channel === null ? null : setChannel }
    : null;
}
