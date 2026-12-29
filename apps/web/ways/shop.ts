import type { Entity, Entry, Limit, Pane, Question, Workspace } from "../../../packages/wire/v1.ts";
import { ScriptedPc } from "./server.ts";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const claude = { id: "claude", name: "Claude Code" }, codex = { id: "codex", name: "Codex" }, pi = { id: "pi", name: "Pi" }, agy = { id: "agy", name: "Antigravity" };

const pane = (id: string, agent: Pane["agent"], status: Pane["status"], title: string, more: Partial<Pane> = {}): Pane => ({ kind: "pane", id, agent, status, title, folder: "/home/me/shop", ...more });

/** A workspace with a tab for each of its panes. */
const workspace = (id: string, name: string, panes: string[], more: Partial<Workspace> = {}): Entity[] => [
  { kind: "workspace", id, name, panes, tabs: panes.map((pane) => `${pane}-tab`), ...more },
  ...panes.map((pane): Entity => ({ kind: "tab", id: `${pane}-tab`, name: null, shape: { pane }, alone: null })),
];

type Span = Limit["windows"][number]["span"];
/** An account, and of each window what is used and in how many hours it comes back. */
const limit = (agent: string, account: string, plan: string | null, windows: [span: Span, used: number, hours: number, of?: string][], more: Partial<Limit> = {}): Limit =>
  ({ kind: "limit", id: `${agent}|${account}|`, agent, account, plan, read: Date.now(), windows: windows.map(([span, used, hours, of = null]) => ({ span, of, used, resets: Date.now() + hours * HOUR })), extra: null, problem: null, ...more });

export const push = (id = "q1"): Question => ({
  kind: "question", id, pane: "pay", asked: Date.now() - 20_000, text: "Do you want to proceed?", about: "git push origin feat/idempotency",
  options: [{ id: "1", label: "Yes", detail: null }, { id: "2", label: "Yes, and don't ask again for git push commands", detail: null }, { id: "3", label: "No", detail: null }], many: false, write: false,
});

/** Entries of a conversation, a minute after each other, the last of them now. */
export function talk(...entries: (Record<string, unknown> & { type: Entry["type"] })[]): Entry[] {
  const start = Date.now() - entries.length * MINUTE;
  return entries.map((entry, i) => ({ id: `e${i}`, at: start + i * MINUTE, ...entry.type === "user" ? { files: [] } : {}, ...entry.type === "tool" ? { ok: true, detail: true } : {}, ...entry }) as unknown as Entry);
}

const FILES = {
  "README.md": "# checkout-api\n\n결제를 받는 서버입니다. 같은 키로 다시 온 요청은 [처음 답](src/lib/idempotency.ts)을 돌려줍니다.\n\n- `src/routes/payments.ts`: 결제\n- [명세](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/)\n",
  "package.json": '{\n  "name": "checkout-api",\n  "private": true\n}\n',
  "src/lib/idempotency.ts": `import { db } from "./db";

// Keep the first answer for 24 hours.
const KEEP_MS = 24 * 60 * 60_000;

export async function lookup(
  client: string, key: string, body: Body,
): Promise<Saved | null> {
  const row = await db.keys.find(client, key);
  if (!row) return null;
  if (row.hash !== hash(body)) {
    throw new KeyReused(key);
  }
  return row;
}

export async function sweep() {
  await db.keys.deleteBefore(Date.now());
}
`,
  "src/routes/payments.ts": "export const pay = async (request) => {\n  const key = request.headers.get(\"idempotency-key\");\n};\n",
};
const PATCH = `diff --git a/src/routes/payments.ts b/src/routes/payments.ts
index 4a1c9e0..9b2d7f1 100644
--- a/src/routes/payments.ts
+++ b/src/routes/payments.ts
@@ -12,7 +12,9 @@ export const pay = async (request) => {
   const key = request.headers.get("idempotency-key");
-  const payment = await charge(body);
+  const cached = await lookup(client.id, key, body);
+  if (cached) return cached.response;
+  const payment = await charge(body);
   return json(payment);
`;

/** The three PCs of the approved pictures, and the conversation in the first pane. */
export function shop(): Map<string, ScriptedPc> {
  const now = Date.now();
  const desk = new ScriptedPc(), mini = new ScriptedPc(), hatch = new ScriptedPc();
  desk.put(
    { kind: "pc", name: "쓰래드리퍼", locks: true, runtime: "herdr", version: "1.0", run: "first", problem: null, workspaces: ["checkout", "stock", "refund"], others: [{ id: "mini", name: "맥미니", way: "address" }, { id: "hatch", name: "호스트해치", way: "address" }], usage: true },
    ...workspace("checkout", "checkout-api", ["pay", "export", "retry"], { folder: "/home/me/shop", repo: { id: "/home/me/shop/.git", linked: false, told: true }, branch: "main", pulls: [{ number: 484, url: "https://github.com/me/shop/pull/484", title: "Same key, same answer", state: "pending" }, { number: 479, url: "https://github.com/me/shop/pull/479", title: "A retry waits longer each time", state: "merged" }] }),
    ...workspace("stock", "worktree-brave-valley-7fc6", ["count", "log"], { front: "count", repo: { id: "/home/me/shop/.git", linked: true, told: true }, branch: "worktree/brave-valley-7fc6", pulls: [{ number: 471, url: "https://github.com/me/shop/pull/471", title: "Count the stock at night", state: "merged" }] }),
    ...workspace("refund", "환불 화면", ["refund"], { repo: { id: "/home/me/shop/.git", linked: true, told: true }, branch: "feat/refund-page", pulls: [{ number: 482, url: "https://github.com/me/shop/pull/482", title: "A page for refunds", state: "failing" }] }),
    // its pane has a name of its own
    { kind: "tab", id: "refund-tab", name: "영수증", shape: { pane: "refund" }, alone: null },
    pane("pay", claude, "blocked", "결제 중복 막기", { since: now - 20_000 }),
    pane("export", codex, "done", "내보내기 버튼", { since: now - 8 * MINUTE, said: "끝났어요. 테스트 6개가 통과했습니다." }),
    pane("retry", claude, "working", "재시도 테스트", { topic: "Backoff in the payment client", since: now - 4 * MINUTE }),
    pane("count", codex, "idle", "재고 세기", { since: now - 3 * 60 * MINUTE }),
    pane("log", null, "unknown", "로그"),
    pane("refund", pi, "working", "환불 단추 만들기", { since: now - 2 * MINUTE }),
    push(),
    limit("claude", "sam@example.com", "max", [["session", .38, 2.4], ["week", .61, 78], ["week", .12, 78, "Sonnet"]], { extra: { currency: "USD", used: 12.19, most: 15.39, left: null } }),
    limit("codex", "sam@work.example", "pro", [["session", .22, 1.2], ["week", .84, 97]], { extra: { currency: null, used: null, most: null, left: 1232 }, spare: { count: 1, ends: Date.now() + 52 * HOUR } }),
    limit("codex", "sam@example.com", "plus", [["session", .05, 3.1], ["week", .31, 140]]),
    limit("cursor", "sam@example.com", "pro", [["month", .27, 290], ["month", .19, 290, "Cursor models"], ["month", .08, 290, "Other models"]]),
  );
  mini.put(
    { kind: "pc", name: "맥미니", locks: true, runtime: "herdr-core", version: "0.9", run: "first", problem: null, workspaces: ["cli"] },
    ...workspace("cli", "cli-tools", ["flag"]),
    pane("flag", pi, "working", "--retry 옵션", { since: now - MINUTE }),
    // the first is an account of the other PC too, which read it later
    limit("codex", "sam@example.com", "plus", [["session", .01, 3.1]], { read: Date.now() - 60 * MINUTE }),
    limit("agy", "sam@example.com", null, [["session", .42, -.1], ["week", .67, 54]], { read: Date.now() - 90 * MINUTE, problem: "signed_out" }),
  );
  hatch.put(
    { kind: "pc", name: "호스트해치", runtime: "herdr", version: "1.0", run: "first", problem: null, workspaces: ["landing"] },
    ...workspace("landing", "landing", ["copy"]),
    pane("copy", agy, "idle", "첫 화면 문구", { since: now - 25 * 60 * MINUTE }),
  );
  desk.agents = [{ ...claude, permissions: ["acceptEdits", "plan", "bypassPermissions"], efforts: ["low", "high"] }, codex, agy, pi];
  desk.earlier.set("/home/me/shop", [
    { agent: claude, resume: "7f1c", title: "결제 중복 막기", at: now - MINUTE, pane: "pay" }, { agent: codex, resume: "a2b4", title: "환불 메일 문구", first: "환불이 끝났을 때 보내는 메일의 말을 더 짧게 고쳐 줘.", at: now - 26 * 60 * MINUTE, pane: null }, { agent: claude, resume: "c3d9", title: "결제 화면의 느린 첫 그림", at: now - 90 * 60 * MINUTE, pane: null },
  ]);
  desk.runs.set("pay", { model: { id: "claude-opus-5-6", name: "Opus 5.6" }, effort: "high" });
  desk.models.set("pay", { keeps: true, models: [
    ...[["claude-fable-5-2", "Fable 5.2"], ["claude-opus-5-6", "Opus 5.6"], ["claude-sonnet-5-6", "Sonnet 5.6"]].map(([id, name]) => ({ id: id!, name: name!, efforts: ["low", "medium", "high", "xhigh", "max"], usual: "high" })),
    { id: "claude-haiku-5-5", name: "Haiku 5.5", efforts: [], usual: null },
  ] });
  desk.commands = [{ name: "clear", about: "대화를 비우고 새로 시작" }, { name: "compact", about: "대화를 줄여 이어 가기" }, { name: "model", about: "모델 고르기" }, { name: "resume", about: "지난 대화 이어 가기" }];
  for (const [path, text] of Object.entries(FILES)) desk.files.set(`/home/me/shop/${path}`, text);
  desk.changes = { root: "/home/me/shop", branch: "feat/idempotency", main: null, from: "4a1c9e0", cut: false, files: [
    { path: "src/lib/idempotency.ts", was: null, what: "new", added: null, removed: null, now: "a1" }, { path: "src/routes/payments.ts", was: null, what: "changed", added: 3, removed: 1, now: "b1" }, { path: "src/routes/refund-old.ts", was: null, what: "deleted", added: 0, removed: 18, now: "gone" },
  ] };
  desk.patches.set("src/routes/payments.ts", PATCH);
  desk.chats.set("pay", talk(
    { type: "user", text: "결제가 두 번 되는 문제 고쳐 줘. 같은 키면 처음 답을 돌려주면 돼" },
    { type: "tool", name: "Read", summary: "src/routes/payments.ts" }, { type: "tool", name: "Edit", summary: "src/lib/idempotency.ts" }, { type: "tool", name: "Edit", summary: "src/routes/payments.ts" },
    { type: "tool", name: "Bash", summary: "bun test payments" }, { type: "tool", name: "Bash", summary: "bun test payments", ok: false }, { type: "tool", name: "Bash", summary: "bun test" },
    { type: "text", text: "원인은 재시도였습니다. 휴대폰이 답을 못 받으면 같은 요청을 한 번 더 보내는데, 서버가 그것을 새 결제로 처리했습니다.\n\n이제 같은 키로 다시 온 요청은 처음 답을 그대로 돌려줍니다." },
    { type: "files", changed: ["src/lib/idempotency.ts", "src/routes/payments.ts"], added: ["src/lib/idempotency.ts"], lines: [{ added: 24, removed: 0 }, { added: 3, removed: 1 }] },
    { type: "user", text: "테스트 통과하면 올려 줘" },
    { type: "text", text: "테스트 14개가 모두 통과했습니다. 브랜치를 올리겠습니다." },
    { type: "tool", name: "Bash", summary: "git push origin feat/idempotency", ok: null },
  ));
  return new Map([["", desk], ["mini", mini], ["hatch", hatch]]);
}
