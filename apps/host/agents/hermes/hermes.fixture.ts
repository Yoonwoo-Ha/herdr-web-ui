import { Database } from "bun:sqlite";

export function createHermesStore(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        model TEXT,
        model_config TEXT,
        started_at REAL NOT NULL,
        input_tokens INTEGER DEFAULT 0,
        output_tokens INTEGER DEFAULT 0,
        reasoning_tokens INTEGER DEFAULT 0
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT,
        tool_call_id TEXT,
        tool_calls TEXT,
        tool_name TEXT,
        reasoning TEXT,
        timestamp REAL NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        compacted INTEGER NOT NULL DEFAULT 0
      );
    `);
  } finally { db.close(); }
}

/** Two sessions use the same tool call ID for different outputs. */
export function reuseToolCall(dbPath: string, callId: string, first: [string, string], second: [string, string]): void {
  const db = new Database(dbPath);
  try {
    const calls = JSON.stringify([{ id: callId, function: { name: "bash", arguments: "{}" } }]);
    for (const [index, [session, output]] of [first, second].entries()) {
      const start = 1700000100 + index * 100;
      db.query("INSERT INTO sessions (id, model, started_at) VALUES (?, 'm', ?)").run(session, start);
      db.query("INSERT INTO messages (session_id, role, tool_calls, timestamp) VALUES (?, 'assistant', ?, ?)").run(session, calls, start + 1);
      db.query("INSERT INTO messages (session_id, role, content, tool_call_id, tool_name, timestamp) VALUES (?, 'tool', ?, ?, 'bash', ?)")
        .run(session, output, callId, start + 2);
    }
  } finally { db.close(); }
}
