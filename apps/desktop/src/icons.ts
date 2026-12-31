import { execFile } from "node:child_process";
import { join } from "node:path";
import { nativeImage, nativeTheme, type NativeImage } from "electron";

/** The sheep for a dark bar, and for a light one, which a Mac turns itself. */
export type Tone = "light" | "dark";

/** What Windows says of its taskbar, whose colours are not those of its windows: `reg query …\Themes\Personalize /v SystemUsesLightTheme`. */
export function lightBar(out: string): boolean | null {
  const said = /\bSystemUsesLightTheme\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)/i.exec(out)?.[1];
  return said === undefined ? null : Number(said) !== 0;
}
export async function toneNow(): Promise<Tone> {
  if (process.platform === "darwin") return "dark";
  const light = process.platform === "win32" ? await new Promise<boolean | null>((done) => {
    execFile("reg.exe", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", "/v", "SystemUsesLightTheme"], { windowsHide: true, timeout: 3_000 }, (error, out) => done(error ? null : lightBar(out)));
  }) : null;
  return light ?? !nativeTheme.shouldUseDarkColors ? "dark" : "light";
}

/** A round red mark at the upper right of `image`, `size` pixels wide: somebody is waited for, where no number has room beside it. */
function marked(image: NativeImage, size: number): NativeImage {
  const pixels = Buffer.from(image.toBitmap()), radius = size * .23, center = { x: size - radius - .5, y: radius + .5 };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const far = Math.hypot(x + .5 - center.x, y + .5 - center.y), at = (y * size + x) * 4;
    // its edge is as soft as that of the sheep, with a gap around it
    const inside = Math.min(1, Math.max(0, radius + .5 - far)), gap = Math.min(1, Math.max(0, radius + size * .07 + .5 - far));
    for (const [i, part] of [0x3b, 0x3b, 0xe0, 0xff].entries()) pixels[at + i] = Math.round(pixels[at + i]! * (1 - gap) + part * inside);
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size });
}

/** The sign in the tray. A Mac has the number beside it (`Tray.setTitle`). */
export function trayIcon(folder: string, tone: Tone, waits: boolean): NativeImage {
  const mac = process.platform === "darwin", size = mac ? 18 : process.platform === "win32" ? 16 : 24, whole = nativeImage.createFromPath(join(folder, `icon-mono-${tone}.png`)), made = nativeImage.createEmpty();
  for (const scale of [1, 1.25, 1.5, 2, 3]) {
    const pixels = Math.round(size * scale), drawn = whole.resize({ width: pixels, height: pixels, quality: "best" }), image = waits && !mac ? marked(drawn, pixels) : drawn;
    made.addRepresentation({ scaleFactor: scale, width: pixels, height: pixels, buffer: image.toPNG() });
  }
  if (mac) made.setTemplateImage(true);
  return made;
}
