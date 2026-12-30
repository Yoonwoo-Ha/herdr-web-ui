import { mkdirSync } from "node:fs";
import { refuseStateSettings, stateFolderEntry } from "../host/platform/state-folder.ts";
import { chromeDiagnostics } from "../host/services/browser/chrome-diagnostics.ts";
import { findChrome } from "../host/services/browser/headless-page.ts";
import { ensureManagedChrome, managedChromeInfo, removeManagedChrome } from "../host/services/browser/managed-chrome.ts";

export async function runBrowserCommand(args: readonly string[], given: string, env: NodeJS.ProcessEnv): Promise<number> {
  const words = args.filter((word) => word !== "--json"), action = words[0] ?? "status";
  if (words.length > 1 || !["status", "install", "update", "remove"].includes(action)) {
    process.stderr.write("Run ovis browser --help for the supported commands.\n");
    return 2;
  }
  try {
    refuseStateSettings(env);
    const dir = stateFolderEntry(given);
    if (action === "install" || action === "update") {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      await ensureManagedChrome(dir, { update: action === "update" });
    } else if (action === "remove") await removeManagedChrome(dir);
    const managed = managedChromeInfo(dir), system = findChrome(env), automatic = !env["OVIS_CHROME_PATH"] && env["OVIS_MANAGED_CHROME"] !== "0";
    const selected = system ?? (automatic && managed ? managed.executable : null);
    const diagnostics: string[] = [];
    if (env["OVIS_CHROME_PATH"] && !system) diagnostics.push("OVIS_CHROME_PATH points to a missing file.");
    for (const path of new Set([selected, managed?.executable])) {
      if (path) for (const note of chromeDiagnostics(path, path === managed?.executable)) diagnostics.push(path + ": " + note);
    }
    const lines = [
      "Browser: " + (selected ?? (automatic ? "download on first use" : "none")),
      "Managed Chrome: " + (managed ? managed.version + " (" + managed.executable + ")" : "not installed"),
      "Automatic fallback: " + (automatic ? "on" : "off"),
      ...diagnostics,
    ];
    process.stdout.write((args.includes("--json") ? JSON.stringify({ selected, managed, automatic, diagnostics }) : lines.join("\n")) + "\n");
    return 0;
  } catch (error) {
    process.stderr.write("ovis browser " + action + ": " + (error instanceof Error ? error.message : String(error)) + "\n");
    return 1;
  }
}
