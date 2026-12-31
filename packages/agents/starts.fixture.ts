import { AGENTS } from "./index.ts";

/** For tests: how agents stand on a command line, by each way there is to install and to start them. */
type Command = readonly string[];
const modules = "/home/sam/.bun/install/global/node_modules", engine = `${modules}/@code-yeongyu/senpi/dist/bundle/cli.js`, plugin = ["--extension", `${modules}/omo-ai/plugin`];

/** Hermes as its own installer starts it (hermes_cli/_launchers.py of 0.21.5, shortened before its entry), and as it goes on in the same process after an update (venv_sync.py of 1.0.8): with that code once more, or with the script of an older install. */
const code = `import os, re, sys\nos.environ.pop('PYTHONHOME', None)\nsys.path.insert(0, '/home/sam/.hermes/hermes-agent')\nimport hermes_bootstrap\nif sys.argv[1:2] == ['--run-module']:\n    import runpy\n    sys.exit(0)\nfrom hermes_cli.main import main\nsys.argv[0] = re.sub(r'(-script\\.pyw|\\.exe)?$', '', sys.argv[0])\nsys.exit(main())\n`;
const python = "/home/sam/.hermes/tools/python/bin/python3", again = "import sys, runpy; sys.path.insert(0, '/home/sam/.hermes/hermes-agent'); sys.argv = [";

/** What an install leaves there that does not have the agent's name. */
const OWN: Readonly<Record<string, readonly Command[]>> = {
  claude: [["/home/sam/.local/share/claude/versions/2.1.358"], ["node", "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js"], ["Claude", "42"]],
  // herdr 0.9.5 of a gentle-shell: apps/host/fixtures/herdr-0.9.5-gentle-shell-pane.json
  pi: [["node", "/home/sam/.gentle-shell/install/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"]],
  omp: [["bun", `${modules}/@oh-my-pi/pi-coding-agent/dist/cli.js`]],
  omo: [["/home/sam/.omo/binary-runtime/5.1.188/omo", "--model", "x"], ["bun", `${modules}/omo-ai/bin/cli.js`], ["bun", engine, ...plugin], ["node", "/usr/local/bin/senpi", ...plugin], ["node", "--enable-source-maps", `${modules}/omo-ai/bin/omo.js`]],
  gemini: [["node", "/usr/lib/node_modules/@google/gemini-cli/bundle/gemini.js"]],
  hermes: [[python, "-I", "-c", code], [python, "-I", "-c", code, "chat"], [python, "-I", "-I", "-c", `${again}'-c', 'chat']; sys._hermes_relaunched = True; exec(${JSON.stringify(code)})`], [python, "-I", "-c", `${again}'/home/sam/v/bin/hermes']; runpy.run_path('/home/sam/v/bin/hermes', run_name='__main__')`]],
  kimi: [["kimi-code", ""]],
  muse: [["/home/sam/.local/bin/muse-bin-1.5.5-R11585.1"]],
};
/** By its name: a program of its own, and a script of npm, bun, pip or uv, also as Windows and a Mac have them. */
const named = (name: string): readonly Command[] => [
  [name], [`/home/sam/.local/bin/${name}`, "--model", "x"], [`C:\\Users\\sam\\.local\\bin\\${name}.exe`],
  ["node", `/usr/local/bin/${name}`], ["/usr/bin/node", "--no-warnings", `/home/sam/.npm-global/bin/${name}`, "--resume"], ["C:\\nvm\\node.exe", `C:\\npm\\node_modules\\${name}\\bin\\${name}.js`], ["bun", `/home/sam/.bun/bin/${name}`],
  ["/home/sam/.local/share/uv/tools/agent/bin/python", `/home/sam/.local/bin/${name}`], ["python3.12", "-X", "utf8", "-u", `/srv/venv/bin/${name}`], ["/opt/homebrew/Frameworks/Python.framework/Versions/3.13/Resources/Python.app/Contents/MacOS/Python", `/opt/homebrew/bin/${name}`],
];
/** Every agent by every command. */
export const STARTS: readonly { id: string; argv: Command }[] = AGENTS.flatMap(({ id }) => [...named(id), ...OWN[id] ?? []].map((argv) => ({ id, argv })));

/** What OmO puts into its engine, in the command of another program, or in a message to the engine; and the engine without it. */
export const LIKE_OMO: readonly Command[] = [["grep", "-R", "--", ...plugin], ["node", "/srv/shop/server.js", ...plugin], ["bun", engine, "--", ...plugin], ["bun", engine]];
/** Commands that only have an agent's name in them. */
export const OTHERS: readonly Command[] = [...LIKE_OMO, ...AGENTS.flatMap(({ id: name }) => [
  ["vim", name], ["bash", name], ["sh", "-c", name], ["ssh", "lab", name], ["tail", "-f", `/var/log/${name}.log`], [`${name}-watch`], [`/srv/${name}/run`], [`npm run ${name}`, ""], ["bun", "run", name], ["bun", `${name}.ts`],
  ["claude-code-router", "-p", name], ["node", `/srv/shop/${name}.js`], ["node", "/srv/shop/server.js", name], ["node", "-e", name], ["node", "--", `-${name}`], ["python3", "-m", name, `/usr/bin/${name}`], ["python3", "-c", `print("${name}")`, `/usr/bin/${name}`], ["python3", "-Xdev", "/srv/shop/manage.py", name],
])];

/** What may stand before it in the same job: a launcher of the person's own, or one for all of them, which has a name of its own, */
export const LAUNCHERS: readonly Command[] = [["node", "/usr/local/bin/continues", "resume"], ["/home/sam/bin/team-runner", "--profile", "work"], ["bun", "/home/sam/team/launcher.ts"], ["/opt/ai/run", "omo"]];
/** or a shell, or what only starts another program; or nothing. */
export const FRONTS: readonly (readonly Command[])[] = [[], [["bash", "/home/sam/start.sh"]], [["sh", "-c", "agent; true"]], [["npm exec agent", ""], ["sh", "-c", "agent"]], [["uv", "run", "agent"]], [["C:\\Windows\\System32\\cmd.exe", "/c", "agent.cmd"]], ...LAUNCHERS.map((one) => [one])];

/** By agent, what another program runs it by and feeds: the Claude that OmO asks (the first by its command in issue #286), and servers of Codex and of tools. */
export const FED: Readonly<Record<string, readonly Command[]>> = {
  claude: [["claude", "--output-format", "stream-json", "--input-format", "stream-json", "--setting-sources=", "--permission-mode", "dontAsk", "--resume=01a11758-0000-7000-8000-000000000000", "--fork-session"], ["node", "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js", "--output-format", "stream-json", "--input-format=stream-json"], ["claude", "mcp", "serve"]],
  codex: [["codex", "app-server"], ["/usr/local/lib/node_modules/@openai/codex/vendor/codex", "mcp-server"]],
};
/** By agent, the words that have it do so, wherever its own command has its options. */
export const SERVES: Readonly<Record<string, readonly Command[]>> = {
  claude: [["mcp", "serve"], ["--input-format", "stream-json"], ["--input-format=stream-json"]], codex: [["app-server"], ["mcp-server"]],
  agy: [["--input-format", "stream-json"]], devin: [["acp"]], hermes: [["acp"]], muse: [["serve"]], opencode: [["serve"]], pi: [["--mode", "rpc"]], omo: [["--mode=rpc"]],
};
/** What may work there beside the agent that has the terminal. */
export const BESIDE: readonly Command[] = [...Object.values(FED).flat(), ["node", "/srv/mcp/server.js"], ["rg", "claude"]];

/** The names that herdr, herdr-core or the program itself have for some of them. */
export const WORDS: Readonly<Record<string, string>> = { "claude-code": "claude", antigravity: "agy", "oh-my-pi": "omp", "kimi-code": "kimi", "gajae-code": "gjc", "muse-code": "muse", "grok-build": "grok", "gentle-shell": "pi" };
/** Each word that a runtime may have for a pane, also for a program that nobody here knows, and none. */
export const TOLD: readonly (string | null)[] = [null, ...AGENTS.map(({ id }) => id), ...Object.keys(WORDS), "agent", "newcomer"];
