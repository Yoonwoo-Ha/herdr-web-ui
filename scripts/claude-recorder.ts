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

// Claude replaces its dim suggestion with the bracketed paste as soon as it has read the closing marker.
function echoClaudePaste(screenFile) {
  const fs = require("node:fs");
  const start = "\\x1b[200~", end = "\\x1b[201~";
  let input = "";
  process.stdin.on("data", chunk => {
    input += chunk.toString("utf8");
    const close = input.indexOf(end);
    if (close < 0) return;
    const open = input.lastIndexOf(start, close);
    const text = input.slice(open + start.length, close);
    input = input.slice(close + end.length);
    if (open < 0) return;
    const rows = fs.readFileSync(screenFile, "utf8").split("\\n");
    const prompt = rows.findLastIndex(row => row.startsWith("❯"));
    if (prompt < 0 || !rows[prompt].includes("\\x1b[2m")) return;
    rows[prompt] = "❯ " + text + (rows[prompt].endsWith("\\r") ? "\\r" : "");
    fs.writeFileSync(screenFile, rows.join("\\n"));
  });
}
`;
