import { expect, it } from "bun:test";
import type { Entry } from "../../../../packages/wire/v1.ts";
import { didOf, isNoted, kindOf, ownName, pathsOf, serverOf, type Did, workOf } from "./did.ts";

type Tool = Extract<Entry, { type: "tool" }>;
const step = (name: string, summary = name, ok: boolean | null = true): Tool => ({ type: "tool", id: summary, at: 1, name, summary, ok, detail: true });
/** Only what there was of each. */
const didBy = (steps: readonly Tool[]): Partial<Did> => Object.fromEntries(Object.entries(didOf(steps)).filter(([, what]) => Array.isArray(what) ? what.length > 0 : what));
const did = (...steps: (readonly [string, string?])[]): Partial<Did> => didBy(steps.map(([name, summary]) => step(name, summary)));

it("knows by its own name what sort of work a tool does", () => {
  const all = {
    edit: ["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch", "patch", "write_file", "search_replace", "edit_file"], read: ["Read", "read_file", "view_file", "view_image", "mcp__shell-tools__read_file"],
    search: ["Grep", "Glob", "LS", "ls", "list_dir", "find", "search_files", "codebase_search"], web: ["WebSearch", "WebFetch", "web_search", "search_web", "read_url_content", "web_extract", "fetch"],
    command: ["Bash", "exec_command", "shell", "exec", "run_command", "terminal", "write_stdin", "wait", "BashOutput", "command_status", "mcp__files__run_command"],
    plan: ["TodoWrite", "todowrite", "manage_todo_list", "update_plan", "TaskCreate", "TaskUpdate"], ask: ["AskUserQuestion", "ask_user_question", "ask_question", "ask_user", "ask", "clarify", "question", "request_user_input", "ExitPlanMode"],
    other: ["Task", "Agent", "Skill", "ToolSearch", "KillShell", "TaskStop", "TaskList", "TaskGet", "browser_click", "mcp__brave__navigate_page", "mcp__github__dispatch_event", "mcp__shop__list_orders", "mcp__wiki__ask_question"],
  };
  for (const [kind, names] of Object.entries(all)) expect(names.map((name) => [name, kindOf(name)])).toEqual(names.map((name) => [name, kind]));
  // what somebody brought along says by its name what it does, unless it works on a file
  expect([step("mcp__linear__search_issues", "refund"), step("mcp__supabase__execute_sql", "SELECT 1"), step("mcp__slack__read_channel"), step("mcp__fs__read_file", "/shop/a.ts")].map(workOf)).toEqual(["other", "other", "other", "read"]);
});

it("counts files and not how often they were read or changed", () => {
  expect(did(["Edit", "/shop/src/a.ts"], ["Edit", "/shop/src/a.ts"], ["Edit", "/shop/src/b.ts"], ["Read", "/shop/src/a.ts"], ["Read", "/shop/README.md"], ["Read", "README.md"], ["Read", "./README.md"])).toEqual({ edited: 2, read: 1 + 1 });
  // the same name in two folders are two files, and a patch names all of its files at once
  expect(did(["read", "README.md"], ["read", "docs/README.md"], ["apply_patch", "api/index.ts, web/index.ts, a.ts"], ["apply_patch", "/shop/a.ts"])).toEqual({ read: 2, edited: 3 });
  // whoever looks for something reads no file, and nobody knows how many a listed folder has
  expect(did(["Grep", "src/a.ts"], ["Glob", "src/**/*.ts"], ["LS", "/shop/src"], ["WebSearch", "bun test"], ["WebFetch", "https://example.com/a.ts"])).toEqual({ searched: 3, looked: 2 });
});

it("counts no file that is not read or changed yet, or could not be, but a command that failed, for that ran", () => {
  expect(didBy([step("Edit", "/shop/a.ts", false), step("Read", "/shop/a.ts"), step("Read", "/shop/b.ts", false), step("Write", "/shop/c.ts", null), step("Bash", "bun test", false)])).toEqual({ read: 1, ran: 1 });
  expect(didBy([step("Edit", "/shop/a.ts", false), step("Edit", "/shop/a.ts")])).toEqual({ edited: 1 });
});

it("counts a command once, however often its agent waits for it", () => {
  expect(did(["exec_command", "bun test"], ["write_stdin"], ["write_stdin"], ["exec_command", "ls"])).toEqual({ ran: 2 });
  expect(did(["write_stdin"], ["write_stdin"])).toEqual({ ran: 1 });
});

it("tells the others by their names, and all of a server by that of it", () => {
  expect(did(["Skill", "review"], ["Skill", "verify"], ["mcp__brave__navigate_page"], ["mcp__brave__click", "e12"], ["browser_click"], ["browser_type"])).toEqual({ others: [["Skill", 2], ["brave", 2], ["browser", 2]] });
  // what it read is no file that one could count
  expect(did(["mcp__shop__read_order", "42"], ["Read", "/shop/a.ts"], ["skill_view"])).toEqual({ read: 1, others: [["shop", 1], ["skill_view", 1]] });
  // whoever helps is counted apart, and a server that is called so is no helper
  expect(did(["Agent", "Find the total"], ["Task", "Find the coupon"], ["mcp__agent__read_order", "42"], ["mcp__shop__Task", "7"], ["mcp__ovis__hand_on", "Homepage"])).toEqual({ helped: 3, others: [["agent", 1], ["shop", 1]] });
  expect(did(["TaskUpdate"], ["TaskUpdate"], ["AskUserQuestion", "Which store?"])).toEqual({ asked: true, planned: true });
});

it("finds the files of a step, and none in what it looks for or says it is for", () => {
  expect([step("Read", "/shop/Makefile"), step("Write", "~/결제 메모.md"), step("Read", "/shop/My Files/a copy"), step("list_dir", "/shop/src"), step("apply_patch", "src/a.ts, src/b.ts"), step("edit", "src/a.ts, src/b.ts"), step("Edit", "/shop/a, b.ts"), step("mcp__fs__read_file", "src/a.ts")].map(pathsOf))
    .toEqual([["/shop/Makefile"], ["~/결제 메모.md"], ["/shop/My Files/a copy"], ["/shop/src"], ["src/a.ts", "src/b.ts"], ["src/a.ts", "src/b.ts"], ["/shop/a, b.ts"], ["src/a.ts"]]);
  expect([step("Grep", "src/a.ts"), step("apply_patch"), step("edit", "Fixing the total in cart.ts"), step("Read", "https://example.com/a.ts"), step("mcp__shop__read_order", "a/b"), step("Bash", "cat a.ts")].flatMap(pathsOf)).toEqual([]);
});

it("names the server of a tool as a person knows it, also one that a plugin or an account brought along", () => {
  expect(["mcp__linear__create_issue", "mcp__plugin_playwright_playwright__browser_click", "mcp__plugin_shop_orders__read", "mcp__claude_ai_Gmail__search", "Read"].map(serverOf)).toEqual(["linear", "playwright", "shop_orders", "Gmail", null]);
  expect(["mcp__custom-tools__a__b", "mcp__linear__create_issue", "Read"].map(ownName)).toEqual(["a__b", "create_issue", "Read"]);
});

it("takes for a note of a Collie what went into its own memory alone", () => {
  const at = (name: string, path: string, ok: boolean | null = true): boolean => isNoted(step(name, path, ok), "/home/me/collie");
  expect([at("Edit", "/home/me/collie/MEMORY.md"), at("write", "MEMORY.md")]).toEqual([true, true]);
  expect([at("Read", "/home/me/collie/MEMORY.md"), at("Edit", "/home/me/shop/MEMORY.md"), at("Edit", "/home/me/collie/MEMORY.md", false), at("Edit", "/home/me/collie/MEMORY.md", null)]).toEqual([false, false, false, false]);
});
