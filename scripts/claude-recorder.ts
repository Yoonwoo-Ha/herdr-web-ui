/** Run inside a stand-in Claude so the host can verify the foreground process against its own session record. */
export const CLAUDE_RECORDER = `
function recordClaudeSession(sessionId = crypto.randomUUID()) {
  const fs = require("node:fs");
  const procStart = process.platform === "linux"
    ? fs.readFileSync("/proc/self/stat", "utf8").split(") ").pop().split(" ")[19]
    : require("node:child_process").execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(process.pid)],
        { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, encoding: "utf8" }).trim();
  const sessions = process.env.CLAUDE_CONFIG_DIR + "/sessions";
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(sessions + "/" + process.pid + ".json",
    JSON.stringify({ pid: process.pid, sessionId, procStart, kind: "interactive" }));
}
`;
