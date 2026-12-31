/**
 * Builds the desktop app for the PC it runs on: `bun scripts/build.ts <step>`.
 *
 *   stage    puts together in stage/ what the app carries of a release (carry.ts)
 *   bundle   its own code, in out/
 *   dist     both, and the installers in dist/
 *
 * OVIS_RELEASE_FILES names a folder with all files of a release, whose Ovis the app carries then. Without it the app gets one
 * of this checkout, signed by a key that is made for it: that one is for trying out.
 * OVIS_UPDATE_FEED is where the app looks for a newer one of itself; without it, it does not look.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { carryCore, carryRelease, ownRelease } from "./carry.ts";
import { hostTarget, serverPlatform } from "./runtimes.ts";
import { thirdPartyLicenses } from "./third-party.ts";

const here = resolve(import.meta.dir, ".."), repo = resolve(here, "..", "..");
/** The sheep, as the client has it too. */
const brand = join(repo, "apps", "web", "brand");
const target = hostTarget(), windows = target === "win32-x64", cache = join(here, ".cache", target), stage = join(here, "stage"), out = join(here, "out");
const version = (): string => (JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { version: string }).version;

async function run(words: string[], cwd: string): Promise<void> {
  const child = Bun.spawn(words, { cwd, stdout: "inherit", stderr: "inherit" });
  if (await child.exited !== 0) throw new Error(`${words.join(" ")} failed in ${cwd}`);
}

async function putTogether(): Promise<void> {
  // a workflow has both of these empty where it has none
  const files = process.env["OVIS_RELEASE_FILES"] || undefined, own = files ? null : mkdtempSync(join(tmpdir(), "ovis-release-")), carried = join(stage, "carried");
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(carried, { recursive: true });
  try {
    let key: string | undefined;
    if (own) {
      await run(["bun", "run", "build"], repo);
      // the terminals' host and the launcher of the last release that had them; without them Ovis runs all the same
      if (!windows) await run(["bun", "scripts/pty-sidecar.ts", "install"], repo).catch((error: unknown) => { console.warn(String(error)); });
      key = await ownRelease(own, serverPlatform(target), join(repo, "bin"));
    }
    const made = carryRelease(resolve(files ?? own!), join(carried, "release"), serverPlatform(target), key);
    if (made.version !== version()) throw new Error(`The release files are of ${made.version}, and this checkout is ${version()}`);
    await carryCore(join(carried, "hc"), cache);
    writeFileSync(join(carried, "carried.json"), `${JSON.stringify(made)}\n`);
    for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) copyFileSync(join(repo, name), join(stage, name));
    console.log(`The app carries Ovis ${made.version} for ${target}${own ? ", of this checkout" : ""}.`);
  } finally { if (own) rmSync(own, { recursive: true, force: true }); }
}

async function bundle(): Promise<void> {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(cache, { recursive: true });
  // beside out/ and not in it, as all of that goes into the app
  const meta = join(cache, "bundle.json");
  await run(["bun", "build", "src/main.ts", "src/preload.ts", "--target=node", "--format=cjs", "--outdir=out", "--external=electron", `--metafile=${meta}`], here);
  await run(["bun", "build", "src/start-page.ts", "--target=browser", "--format=iife", "--outdir=out"], here);
  const { names, text } = thirdPartyLicenses(JSON.parse(readFileSync(meta, "utf8")), here, ["electron-updater"]);
  writeFileSync(join(out, "THIRD_PARTY_LICENSES.txt"), text);
  await Bun.write(join(out, "sheep.png"), await Bun.file(join(brand, "icon-only.png")).image().resize(168, 168).png({ compressionLevel: 9 }).bytes());
  for (const [name, from] of [["icon.png", join(brand, "icon-only.png")], ["icon-mono-light.png", join(brand, "icon-mono-light.png")], ["icon-mono-dark.png", join(here, "assets", "icon-mono-dark.png")]] as const) copyFileSync(from, join(out, name));
  console.log(`The app's own code has ${names.length} packages in it.`);
}

const sized = async (size: number): Promise<Uint8Array> => new Uint8Array(await Bun.file(join(brand, "icon-only.png")).image().resize(size, size).png().bytes());
/** An .ico of PNGs. electron-builder makes one itself, by a tool that takes minutes for it under Bun's node. */
async function windowsIcon(): Promise<void> {
  const sizes = [16, 24, 32, 48, 64, 128, 256], images = await Promise.all(sizes.map(sized)), header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let at = header.length;
  for (const [i, size] of sizes.entries()) {
    const entry = 6 + 16 * i;
    // 0 is 256 there
    header.writeUInt8(size % 256, entry);
    header.writeUInt8(size % 256, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(images[i]!.length, entry + 8);
    header.writeUInt32LE(at, entry + 12);
    at += images[i]!.length;
  }
  writeFileSync(join(here, ".cache", "icon.ico"), Buffer.concat([header, ...images]));
}
/** One of each size that the usual theme of a Linux desktop has a folder for: one that looks only there finds none of 1024. */
async function linuxIcons(): Promise<void> {
  const folder = join(here, ".cache", "linux-icons");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  await Promise.all([16, 24, 32, 48, 64, 128, 256, 512].map(async (size) => writeFileSync(join(folder, `${size}x${size}.png`), await sized(size))));
}

async function installers(): Promise<void> {
  const [os, cpu] = target.split("-") as [string, string], platform = os === "darwin" ? "mac" : windows ? "win" : "linux", feed = process.env["OVIS_UPDATE_FEED"];
  if (!existsSync(join(stage, "carried", "carried.json"))) throw new Error("There is nothing for the app to carry: run `bun scripts/build.ts stage` first");
  if (windows) await windowsIcon(); else if (platform === "linux") await linuxIcons();
  if (feed && new URL(feed).protocol !== "https:") throw new Error("OVIS_UPDATE_FEED must be an https address");
  // the CPU by the name that the downloads have for it: electron-builder calls it another way in each kind of file
  await run([join(repo, "node_modules", ".bin", `electron-builder${windows ? ".exe" : ""}`), `--${platform}`, `--${cpu}`, "--publish", "never", `-c.extraMetadata.version=${version()}`, `-c.${platform}.artifactName=Ovis-${platform}-${cpu}.\${ext}`,
    // GitHub gives one part of a file at a time, and refuses several at once: an update would fetch all of it, where less than half is another
    ...feed ? ["-c.publish.provider=generic", `-c.publish.url=${feed}`, "-c.publish.useMultipleRangeRequest=false"] : []], here);
}

const step = process.argv[2];
if (step === "stage" || step === "dist") await putTogether();
if (step === "bundle" || step === "dist") await bundle();
if (step === "package" || step === "dist") await installers();
if (!["stage", "bundle", "package", "dist"].includes(step ?? "")) throw new Error("usage: bun scripts/build.ts <stage|bundle|package|dist>");
