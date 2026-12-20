/**
 * The server's layers, lowest first, and the folder each one's files live in. A file imports its own layer or a
 * lower one, never a higher one: scripts/conventions.test.ts checks every import against these tables, and its
 * failure says what to change.
 *
 * To place a new file, name the highest layer it must import from: that is its layer (a file that needs the
 * conversation is not an agent reader; a file that needs nothing of Ovis is platform). Put it in that layer's
 * folder, inside the folder of its subject where the layer has several. Data only: scripts/layer-scan.ts reads it.
 */
export const LAYERS = ["platform", "herdr", "agents", "panes", "services", "core", "routes", "entry"] as const;
export type Layer = (typeof LAYERS)[number];

/** What each layer is, in one line: the check prints it beside a wrong-way import. */
export const RULE: Record<Layer, string> = {
  platform: "the OS, files, processes, state documents and the HTTP error envelope: nothing of herdr, of an agent or of a route",
  herdr: "the one way to the runtime that owns the terminals: herdr's socket, herdr-core, the PTY host, terminal byte streams",
  agents: "what one agent keeps and shows: its store, transcript, status, dialogs, approvals and skills",
  panes: "one pane whatever agent runs in it: its conversation, question card, sends, history, tasks and launch",
  services: "a long-lived owner of state the entry builds once: devices and accounts, other PCs, files, usage, updates, alerts",
  core: "the live connection: sockets, terminals, input, pending messages and the status hub",
  routes: "a request turned into calls on the layers below: the dispatcher and the *-routes files; holds no state",
  entry: "what a process or a thread starts from: it builds the services and wires them, and nothing imports it",
};

/** Folder under server/ -> layer; the longest matching folder decides. The top level ("") holds the entries alone. */
export const FOLDERS: Record<string, Layer> = {
  "platform": "platform",
  "herdr": "herdr", "herdr-core": "herdr", "herdr-host": "herdr", "runtime": "herdr", "pty": "herdr", "terminal": "herdr",
  "agents": "agents", "dialogs": "agents", "approvals": "agents", "skills": "agents", "skill-invocations": "agents", "integrations": "agents",
  "panes": "panes", "pane-models": "panes",
  "services": "services", "account": "services", "relay": "services",
  "core": "core",
  "routes": "routes",
  "": "entry",
};

/**
 * What a process or a thread starts from, the only files at server/'s top besides tests: installs and builds name them
 * by path (apps/host/platform/entries.ts, scripts/server-artifact.ts). This file sits there too, beside what it describes, and the
 * helper the tests of every folder share.
 */
export const TOP_LEVEL: readonly string[] = [
  "index.ts", "managed.ts", "supervisor.ts", "launch-plan.ts", "remote-entry.ts", "machine-entry.ts",
  "ssh-askpass.ts", "windows-launch.ts", "file-worker.ts", "layers.ts", "server-test-helpers.ts",
];

/** The only folders whose files FILE_LAYER places one by one. */
export const ONE_BY_ONE: readonly string[] = ["relay", "account"];

/**
 * apps/host/relay/ and apps/host/account/ get their own refactor later and are not reorganized here. These of their files
 * already are routes (a second way in for requests, or a route table), and are checked as routes where they are.
 * The check refuses a row outside those two folders (ONE_BY_ONE): this is not a way around FOLDERS.
 */
export const FILE_LAYER: Record<string, Layer> = {
  "relay/routes.ts": "routes", "relay/session.ts": "routes", "relay/link.ts": "routes", "relay/direct.ts": "routes", "relay/service.ts": "routes",
  "relay/virtual-socket.ts": "routes", "relay/refused-signin.ts": "routes", "relay/session-options.ts": "routes",
  "account/routes.ts": "routes", "account/recovery-server.ts": "routes",
};

/**
 * Files not yet in their folder -> the folder each moves to ("" is the top level). Until it moves, a file is checked
 * as the layer of that folder. `bun scripts/server-move.ts <folder>` moves a folder's rows and deletes them; rows
 * only ever leave, and the table goes when it is empty. One row per line: the mover deletes lines.
 */
export const PENDING: Record<string, string> = {};
