export interface DeviceCornerInput {
  /** iOS phone (not iPad, not Android or desktop). */
  readonly iphone: boolean;
  /** Hardware screen dimensions in points (window.screen.width, window.screen.height). */
  readonly screenWidth: number;
  readonly screenHeight: number;
  /** window.devicePixelRatio (distinguishes 414x896 @2x XR/11 from @3x XS Max/11 Pro Max). */
  readonly dpr: number;
  /** Current safe-area insets in CSS pixels. */
  readonly safeAreaBottom: number;
  readonly safeAreaLeft: number;
  readonly safeAreaRight: number;
  /** Portrait orientation (window.innerWidth < window.innerHeight). */
  readonly portrait: boolean;
  /** Safari page zoom scale (1 when unzoomed or pinched). */
  readonly pageScale: number;
}

/**
 * Physical display corner radius (in points) for rounded-screen iPhones, keyed by portrait
 * logical dimensions (`short×long`). Square-screen iPhones map to 0.
 *
 * Safari and WKWebView expose no CSS `env()` for hardware corner radius, and Apple's
 * `UIScreen._displayCornerRadius` is a private API that App Store review rejects. Looking up
 * the hardware screen dimensions gives the exact bezel radius for every Face ID iPhone, with a
 * modern fallback for Display Zoom or future models that report a bottom safe-area inset.
 */
const IPHONE_CORNER_RADIUS_PT: Readonly<Record<string, number>> = {
  // Square-screen iPhones (Home button)
  "320x568": 0,
  "375x667": 0,
  "414x736": 0,
  // Face ID iPhones
  "360x780": 44, // iPhone 12 mini, 13 mini
  "375x812": 39, // iPhone X, XS, 11 Pro
  "390x844": 47.33, // iPhone 12, 12 Pro, 13, 13 Pro, 14, 16e
  "393x852": 55, // iPhone 14 Pro, 15, 15 Pro, 16
  "402x874": 62, // iPhone 16 Pro, 17, 17 Pro
  "420x912": 62, // iPhone Air
  "428x926": 53.33, // iPhone 12 Pro Max, 13 Pro Max, 14 Plus
  "430x932": 55, // iPhone 14 Pro Max, 15 Plus, 15 Pro Max, 16 Plus
  "440x956": 62, // iPhone 16 Pro Max, 17 Pro Max
};

const FALLBACK_FACE_ID_RADIUS_PT = 55;

/**
 * Returns the iPhone's display corner radius in CSS pixels when the viewport reaches the
 * device's physical bottom screen corners (portrait, bottom safe-area inset present, no
 * horizontal safe-area insets), or null when the composer does not sit in the screen's corners.
 */
export function iosDeviceCornerRadius(input: DeviceCornerInput): number | null {
  if (!input.iphone || !input.portrait) return null;
  if (!(input.safeAreaBottom > 0)) return null;
  if (input.safeAreaLeft > 0 || input.safeAreaRight > 0) return null;

  const shortSide = Math.round(Math.min(input.screenWidth, input.screenHeight));
  const longSide = Math.round(Math.max(input.screenWidth, input.screenHeight));
  if (!(shortSide > 0) || !(longSide > shortSide)) return null;

  const key = `${shortSide}x${longSide}`;
  let radiusPt: number;
  if (key === "414x896") {
    // 414x896 @2x is iPhone XR / 11 (41.5pt); @3x is iPhone XS Max / 11 Pro Max (39pt)
    radiusPt = input.dpr <= 2 ? 41.5 : 39;
  } else if (Object.prototype.hasOwnProperty.call(IPHONE_CORNER_RADIUS_PT, key)) {
    radiusPt = IPHONE_CORNER_RADIUS_PT[key]!;
  } else {
    radiusPt = FALLBACK_FACE_ID_RADIUS_PT;
  }

  if (radiusPt <= 0) return null;
  const scale = input.pageScale > 0 && Number.isFinite(input.pageScale) ? input.pageScale : 1;
  return Math.round((radiusPt / scale) * 100) / 100;
}
