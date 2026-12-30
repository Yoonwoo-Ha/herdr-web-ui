import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

// Keys are library names, never text to run from Chrome or ldd.
const packages = {
  "libnss3.so": ["libnss3", "nss", "nss"],
  "libnssutil3.so": ["libnss3", "nss", "nss"],
  "libnspr4.so": ["libnspr4", "nspr", "nspr"],
  "libgbm.so.1": ["libgbm1", "mesa-libgbm", "mesa"],
  "libatk-1.0.so.0": ["libatk1.0-0", "atk", "at-spi2-core"],
  "libatk-bridge-2.0.so.0": ["libatk-bridge2.0-0", "at-spi2-atk", "at-spi2-core"],
  "libatspi.so.0": ["libatspi2.0-0", "at-spi2-core", "at-spi2-core"],
  "libasound.so.2": ["libasound2", "alsa-lib", "alsa-lib"],
  "libcups.so.2": ["libcups2", "cups-libs", "libcups"],
  "libXcomposite.so.1": ["libxcomposite1", "libXcomposite", "libxcomposite"],
  "libXdamage.so.1": ["libxdamage1", "libXdamage", "libxdamage"],
  "libXrandr.so.2": ["libxrandr2", "libXrandr", "libxrandr"],
  "libxkbcommon.so.0": ["libxkbcommon0", "libxkbcommon", "libxkbcommon"],
  "libpango-1.0.so.0": ["libpango-1.0-0", "pango", "pango"],
  "libcairo.so.2": ["libcairo2", "cairo", "cairo"],
} as const;

function systemFile(path: string): string {
  try { return readFileSync(path, "utf8").trim(); } catch { return ""; }
}

export function missingLibraries(output: string): string[] {
  return [...new Set(Array.from(output.matchAll(/^\s*([\w.+-]+)\s+=>\s+not found\b|error while loading shared libraries:\s*([\w.+-]+):/gmu), (match) => match[1] ?? match[2]!))];
}

export function libraryHint(missing: string[], release = systemFile("/etc/os-release")): string {
  const field = (name: string): string => new RegExp('^' + name + '="?([^"\\n]+)', "mu").exec(release)?.[1] ?? "";
  const id = field("ID"), family = [id, ...field("ID_LIKE").split(" ")], major = Number.parseInt(field("VERSION_ID"), 10);
  const tool = family.some((name) => ["debian", "ubuntu"].includes(name)) ? 0
    : family.some((name) => ["rhel", "centos", "fedora"].includes(name)) ? 1 : family.includes("arch") ? 2 : undefined;
  const hints = new Set<string>();
  if (tool !== undefined) for (const library of missing) {
    if (!Object.hasOwn(packages, library)) continue;
    const name = packages[library as keyof typeof packages][tool];
    const t64 = tool === 0 && ((id === "ubuntu" && major >= 24) || (id === "debian" && major >= 13))
      && ["libasound2", "libcups2", "libatk1.0-0", "libatk-bridge2.0-0", "libatspi2.0-0"].includes(name);
    hints.add(name + (t64 ? "t64" : ""));
  }
  const command = tool === undefined || !hints.size ? "" : " Try " + ["apt install", "dnf install", "pacman -S"][tool] + " " + [...hints].join(" ");
  return "Missing Chrome libraries: " + missing.join(", ") + "." + command;
}

export function sandboxHint(restricted = systemFile("/proc/sys/kernel/apparmor_restrict_unprivileged_userns") === "1"): string {
  return "Chrome has no usable sandbox here. " + (restricted
    ? "AppArmor restricts unprivileged user namespaces. Use a distribution browser with a sandbox profile or ask your administrator to allow userns for this Chrome executable. "
    : "Check your Linux user namespace and sandbox settings. ")
    + "OVIS_BROWSER_NO_SANDBOX=1 explicitly disables protection and is unsafe for untrusted pages.";
}

/** Inspect a local browser without launching it. Installed Chrome commonly uses a shell wrapper. */
export function chromeDiagnostics(program: string, managed = false): string[] {
  if (process.platform !== "linux") return [];
  const notes: string[] = [];
  if (managed && systemFile("/proc/sys/kernel/apparmor_restrict_unprivileged_userns") === "1") {
    notes.push("AppArmor restricts user namespaces. If Chrome reports a sandbox error, ask your administrator for a userns profile for this executable or use a system Chrome with its own profile.");
  }
  try {
    const path = realpathSync(program), chrome = join(dirname(path), "chrome");
    const binary = existsSync(chrome) ? chrome : path;
    const result = Bun.spawnSync(["/usr/bin/ldd", binary], { env: { ...process.env, LC_ALL: "C" }, timeout: 5_000, stdin: "ignore" });
    const missing = missingLibraries(result.stdout.toString() + "\n" + result.stderr.toString());
    if (missing.length) notes.push(libraryHint(missing));
    else if (result.exitCode !== 0) notes.push("ldd could not inspect this browser. Check whether its path is a launcher script.");
  } catch { notes.push("Could not run ldd to check Chrome libraries."); }
  return notes;
}
