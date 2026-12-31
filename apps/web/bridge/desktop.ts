import type { OvisApp } from "../../../packages/wire/desktop-app.ts";
import { LANGUAGE_SETTINGS, resolveLanguage } from "./lib/i18n/language.ts";
import { fields, kept } from "./shown.ts";
import { SETTINGS_STORAGE_KEY } from "./lib/settingsKey.ts";
import type { Way } from "../client/way.ts";

/** The desktop app around this page (apps/desktop), where there is one. */
export const desktopApp = (): OvisApp | undefined => (globalThis as { readonly ovisApp?: OvisApp }).ovisApp;

const TRIED = { en: "Alerts are on for this device", ko: "이 기기의 알림이 켜져 있어요", ja: "このデバイスの通知はオンです", zh: "此设备的提醒已开启" };

/** The switch of this device's alerts where the desktop app shows them: it needs no address at a push service, and is asked for nothing before. */
export function appAlerts(app: OvisApp): Required<Pick<Way, "alerts" | "troubled">> {
  const isOn = async (): Promise<boolean> => true, nothing = async (): Promise<void> => {};
  return {
    troubled: async () => null,
    alerts: {
      can: true, phone: { now: () => "granted", ask: async () => "granted" }, on: isOn, anew: isOn, off: nothing, stay: nothing,
      test: async () => {
        const { language } = fields(kept(SETTINGS_STORAGE_KEY)), text = TRIED[resolveLanguage(LANGUAGE_SETTINGS.find((one) => one === language) ?? "system")];
        return await app.alert({ tag: "ovis-test", title: "Ovis", text, open: "/settings/alerts", silent: false }) ? "sent" : "failed";
      },
    },
  };
}
