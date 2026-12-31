export { deviceOs } from "../../../../packages/protocol/account-asker.ts";
export { tailnetHost } from "../../../../packages/protocol/pc-address.ts";
import { deviceKindFromUserAgent, type DeviceKind } from "../../../../packages/protocol/access.ts";
import { t } from "./i18n/translate.ts";
import { inNativeApp } from "./nativeApp.ts";

/**
 * The name a device pairs under: the Ovis app as the app (`inApp`: the phone app's Capacitor bridge;
 * the desktop app says so in its user agent), since its WebView's user agent reads as Chrome on Android; else the
 * browser, then the device.
 */
export function deviceLabel(userAgent: string, maxTouchPoints = 0, inApp = false): string {
  const ua = userAgent;
  const device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1) ? "iPad" : /Android/.test(ua) ? "Android" : /Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "Chromebook" : /Linux/.test(ua) ? "Linux" : "Device";
  if (inApp || /\bOvis(?:Mac|App)\//.test(ua)) return t("Ovis app ({device})", { device });
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\/|Chromium\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : null;
  return browser ? `${browser} (${device})` : device;
}

/** This device's {@link deviceLabel}. */
export function thisDeviceLabel(): string {
  return deviceLabel(navigator.userAgent, navigator.maxTouchPoints ?? 0, inNativeApp());
}

/** Whether this browser/app is a phone/tablet or another computer. */
export function thisDeviceKind(): DeviceKind | undefined {
  if (inNativeApp()) return "phone";
  if (typeof navigator === "undefined") return undefined;
  return deviceKindFromUserAgent(navigator.userAgent, navigator.maxTouchPoints ?? 0);
}
