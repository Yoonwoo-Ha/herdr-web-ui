import { useCallback, useEffect, useState } from "react";
import type { UpdateChannel } from "../../shared/update.ts";
import { readAppUpdate, type AppUpdate, type DesktopAppUpdate } from "./desktopUpdate.ts";
import { callNative, hasNativeMethod } from "./nativeApp.ts";

type PreviewAction = "state" | "check" | "install" | "channel";

export interface PhoneAppUpdate extends DesktopAppUpdate {
  /** the app's own name (Ovis Preview, Ovis Nightly) */
  name: string;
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
    ? { state, name, installing: false, check, install, setChannel: state.channel === null ? null : setChannel }
    : null;
}
