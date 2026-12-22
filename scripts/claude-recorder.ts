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

// Claude shows a bracketed paste in its input box as soon as it has read the closing marker, in place of its dim
// suggestion, and takes it out on Enter or Ctrl+Enter. It does not draw a zero-width space. Without a screen file the box
// goes to the terminal, below what is there.
function echoClaudePaste(screenFile) {
  const fs = require("node:fs");
  const start = "\\x1b[200~", end = "\\x1b[201~";
  const box = text => {
    // Claude writes up to two columns short of its rule
    const rule = "─".repeat(Math.max(60, ...text.split("\\r\\n").map(row => row.length + 4)));
    return [rule, "❯ " + text, rule].join("\\r\\n");
  };
  let input = "", folded = 0, echoed = null;
  const show = text => {
    if (!screenFile) return void process.stdout.write("\\r\\n" + box(text) + "\\r\\n");
    const before = fs.readFileSync(screenFile, "utf8");
    const rows = before.split("\\n");
    const prompt = rows.findLastIndex(row => row.startsWith("❯"));
    if (prompt < 0) rows.push(box(text));
    else {
      // somebody's own words in the box stay
      const plain = rows[prompt].replace(/\\x1b\\[[0-9;]*m/g, "").slice(1).trim();
      if (plain && !rows[prompt].includes("\\x1b[2m")) return;
      rows[prompt] = "❯ " + text + (rows[prompt].endsWith("\\r") ? "\\r" : "");
    }
    echoed = { before, after: rows.join("\\n") };
    fs.writeFileSync(screenFile, echoed.after);
  };
  const clear = () => {
    if (!screenFile) return void process.stdout.write("\\r\\n" + box("") + "\\r\\n");
    if (echoed && fs.readFileSync(screenFile, "utf8") === echoed.after) fs.writeFileSync(screenFile, echoed.before);
    echoed = null;
  };
  process.stdin.on("data", chunk => {
    input += chunk.toString("utf8");
    for (let close; (close = input.indexOf(end)) >= 0;) {
      const open = input.lastIndexOf(start, close);
      const lines = input.slice(open + start.length, close).replace(/\\u200b/g, "").split(/\\r\\n?|\\n/);
      input = input.slice(close + end.length);
      if (open < 0) continue;
      const more = lines.length - 1;
      show(more > 2 ? "[Pasted text #" + ++folded + " +" + more + " lines]"
        : lines[0].length >= 800 ? "[Pasted text #" + ++folded + "]" : lines.join("\\r\\n  "));
    }
    if (!input.includes(start) && /\\r|\\x1b\\[27;5;13~/.test(input)) { input = ""; clear(); }
  });
}
`;
