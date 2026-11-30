import { createInterface } from "node:readline";

const tell = (type: string, fields: object) => console.log(JSON.stringify({ type, ...fields }));
const env = process.env;
let held = false;
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  switch (frame.type) {
    case "hello":
      if (env.FIXTURE_START === "broken") { console.error(`fixture cannot open its model with key ${env.FIXTURE_KEY ?? "none"}`); process.exit(19); }
      if (frame.fap === 1) tell("ready", { id: frame.id });
      break;
    case "prompt": {
      const task = frame.message.split("\n\n").at(-1);
      if (task === "refuse") { tell("ack", { id: frame.id, status: "rejected", reason: "fixture refused input" }); break; }
      tell("ack", { id: frame.id, status: "active" });
      console.log("not a JSON frame");
      tell("session", { id: `saved-${env.FAP_THREAD}`, file: "conversation.log" });
      if (task === "hold") { held = true; break; }
      if (task === "fail") { tell("turn_ended", { status: "error", error: "fixture quota exhausted" }); break; }
      if (task === "crash") { console.error("fixture lost its model"); process.exit(23); }
      tell("assistant", { text: JSON.stringify({ task, pid: process.pid, preface: frame.message !== task, thread: env.FAP_THREAD,
        version: env.FAP_VERSION, session: env.FAP_SESSION, file: env.FAP_SESSION_FILE, model: env.FAP_MODEL, preset: env.FAP_PRESET, reasoning: env.FAP_REASONING }) });
      tell("usage", { input_tokens: 11, output_tokens: 6, cost_usd: 0.004 });
      tell("turn_ended", { status: "success" });
      break;
    }
    case "steer": tell("ack", { id: frame.id, status: held && frame.message !== "decline" ? "applied" : "not_applied" }); break;
    case "abort": if (held) { held = false; tell("turn_ended", { status: "interrupted" }); } break;
  }
}
