import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = new URL("..", import.meta.url).pathname;
const icon = join(root, "apps", "desktop", "assets", "icon-only.png");
const mono = join(root, "apps", "desktop", "assets", "icon-mono-light.png");
const preview = join(root, "ovis-site/assets/og-icon.png");
const NAVY = "0x2e3a59";
mkdirSync(join(root, "apps", "web", "public", "icons"), { recursive: true });

function exportImage(source: string, path: string, filter: string, extra: string[] = []): void {
  const result = spawnSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y", "-i", source,
    "-vf", filter, "-frames:v", "1", "-threads", "1", ...extra, join(root, path),
  ], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Could not export ${path}`);
  console.log(path);
}

/** Multi-size PNG-in-ICO (16 and 32 px) so alpha transparency survives in browsers and Windows shortcuts. */
async function exportFaviconIco(source: string, path: string): Promise<void> {
  const sizes = [16, 32];
  const images = await Promise.all(sizes.map(async (size) => new Uint8Array(await Bun.file(source).image().resize(size, size).png().bytes())));
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, index) => {
    const entry = 6 + 16 * index;
    header.writeUInt8(size % 256, entry);
    header.writeUInt8(size % 256, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(images[index]!.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += images[index]!.length;
  });
  writeFileSync(join(root, path), Buffer.concat([header, ...images]));
  console.log(path);
}

for (const size of [192, 512]) {
  exportImage(icon, `apps/web/public/icons/icon-${size}.png`, `scale=${size}:${size}:flags=lanczos`);
  const inset = Math.round(size * 0.76);
  exportImage(icon, `apps/web/public/icons/icon-maskable-${size}.png`,
    `scale=${inset}:${inset}:flags=lanczos,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=${NAVY}`);
}
// Android draws a notification's small icon from its alpha alone: pure white silhouette on
// transparent, using the monochrome sheep's cutout face so it stays crisp at small badge sizes.
exportImage(mono, "apps/web/public/icons/badge-96.png",
  "scale=96:96:flags=lanczos,format=rgba,geq=r=255:g=255:b=255:a='alpha(X,Y)'");
exportImage(icon, "apps/web/public/apple-touch-icon.png", "scale=180:180:flags=lanczos");
exportImage(icon, "apps/web/public/favicon.png", "scale=64:64:flags=lanczos");
await exportFaviconIco(icon, "apps/web/public/favicon.ico");
// GitHub and the chat apps want 1280 × 640: scaled to that width, the empty band above and below
// the icon is trimmed evenly
exportImage(preview, "apps/web/public/social-preview.png", "scale=1280:672:flags=lanczos,crop=1280:640:0:16");
