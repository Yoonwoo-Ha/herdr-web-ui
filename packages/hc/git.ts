/** macOS has a file here without git as well. That one, once run, opens a window which offers to install the developer tools. */
const MAC_GIT = "/usr/bin/git";
/** So long a no holds: many folders may be read at once. */
const NO_MS = 5_000;

/** `select`: tells whether the developer tools are there; a test stands in for it. */
export function gitLook(platform: NodeJS.Platform = process.platform, select = "/usr/bin/xcode-select"): (git?: string | null, now?: number) => boolean {
  let hasTools = false, asked = -Infinity;
  return (git = Bun.which("git"), now = performance.now()) => {
    if (platform !== "darwin" || git !== MAC_GIT) return git !== null;
    if (!hasTools && now - asked >= NO_MS) {
      asked = now;
      hasTools = Bun.spawnSync([select, "-p"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).success;
    }
    return hasTools;
  };
}

/** Whether this PC has git, found out without running it. */
export const hasGit = gitLook();
