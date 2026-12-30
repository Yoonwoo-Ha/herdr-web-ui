import type { Cuts } from "../../../../packages/wire/v1.ts";

export const words = {
  connection: { connecting: "Connecting…", live: "Connected", lost: "No connection", signed_out: "No connection", off: "No connection", update: "Update Ovis there to see it here", refused: "Does not let this PC in any more" }, tooOld: "The Ovis there is too old for it. Update it first.",
  host: "Host", ways: { address: "Address", ssh: "SSH" } as Readonly<Record<string, string>>, updateOvis: "Update Ovis", updatesOvis: "Updating Ovis there…",
  signIn: "Sign in to this PC first.", openOvis: "Open Ovis",
  workspaces: "Workspaces", worktreesOf: (name: string) => `Worktrees of ${name}`, agentsOf: (name: string) => `Agents of ${name}`, agents: "Agents", hideList: "Hide workspace list", showList: "Show workspace list", listWidth: "Width of the list. Drag it, or double-click to put it back", agentsHeight: "Height of the agents. Drag it, or double-click to put it back", nothingOpen: "Nothing is open on this PC.",
  nothingFound: "Nothing found.", search: "Search", searchOvis: "Search Ovis", clearSearch: "Clear search", settings: "Settings", back: "Back", backWaiting: (n: number) => `Back, ${n} waiting elsewhere`,
  question: "Question", done: "Done", stopped: "Stopped on an error", terminal: "Terminal", chat: "Chat", notHandedOver: "Not delivered", unsent: "Not sent yet",
  onlyWatches: "This device can only watch.", collie: "Collie",
  justNow: "just now", ago: (time: string) => `${time} ago`,
  minutes: (n: number) => `${n}m`, hours: (n: number) => `${n}h`, days: (n: number) => `${n}d`,
  working: "Working", background: "Background", pinned: "Pinned", groups: { blocked: "Needs you", done: "Done", working: "Working", unknown: "Status unknown", idle: "Ready" }, noGroup: "No group", helpersOf: (name: string) => `Helpers of ${name}`,
  pcs: "PCs", pcsNow: (name: string) => `PCs: ${name}`, addPc: "Add a PC", managePcs: "Manage PCs", yourPcs: "Your PCs", sortAgents: "Sort agents",
  muted: "Alerts muted", planOf: (done: number, total: number) => `Plan: ${done} of ${total} done`, detached: "Detached HEAD",
  orders: { state: "Priority", workspace: "Grouped by workspace", waiting: "Waiting first", activity: "Activity", name: "Name" },
  noPc: "This link's PC is not set up here.", gone: "This terminal is not open any more.", pick: "Pick an agent on the left.", toLast: "Open the last one",
  more: "More", chosen: "Chosen", nextWaiting: "Open the next one that waits", toFace: { terminal: "Switch to the terminal", chat: "Switch to the chat" }, copyLink: "Copy link", openInOld: "Open in the old Ovis", recoverUnsent: "Recover unsent text",
  pullRequests: "Pull requests", pulls: (n: number, state: string) => `${n} pull requests, first: ${state}`, pullState: { failing: "Checks fail", changes: "Changes requested", pending: "Checks are running", open: "Open", draft: "Draft", other: "State not known", merged: "Merged", closed: "Closed" },
  needYou: (n: number) => n === 1 ? "1 needs you" : `${n} need you`,
  // an answer
  sending: "Sending…", answerGone: "Too late: the question was gone. Nothing was typed.", dismiss: "Dismiss",
  // the chat
  loading: "Reading the conversation…", tryAgain: "Try again",
  toEnd: "To the newest",
  seconds: (n: number) => `${n}s`, needsYou: "Needs you", atComputer: "You can do this at a computer.", showIt: "Show it", afterThat: "It is in another tab of the page beside this.", wrap: "Wrap lines",
  copy: "Copy", copied: "Copied",
  // the composer
  attach: "Attach files", send: "Send",
  showMore: "Show more",
  edit: "Edit", cancel: "Cancel",
  alerts: "Alerts on this device", alertsNow: (now: "on" | "page" | "here" | "off"): string => ({ on: "On", page: "While Ovis is open", here: "On in the app", off: "Off" })[now], alertsOn: "Alerts are on.", alertsOff: "Alerts are off.", alertsAgain: "Press again to turn off those in the app too.", alertsBlocked: "This browser does not allow alerts from Ovis.", alertsFailed: "The alerts could not be turned on.",
  // files and what changed
  files: "Files", changes: "Changed files", opening: "Opening…", notLoaded: "This part of Ovis did not load.",
  what: { new: "New", added: "Added", changed: "Changed", renamed: "Renamed", deleted: "Deleted", conflict: "In conflict" },
  copyAll: "Copy all of it",
  changedFiles: (n: number) => `Changed files ${n}`,
  // new work
  newWork: "New work", newSpace: "New workspace", newAgentTab: "New tab with agent…", lastAgentTab: "New tab with the last agent", startedAndGone: "It started, but its terminal is not there. It may have ended at once.",
  closeWorkspace: "Close workspace", closeWhat: (name: string, _what: "workspace" | "tab" | "pane") => `Close ${name}?`,
  close: "Close",
  webPage: "Web page",
  quickReplies: ["continue", "yes", "no", "commit and push", "retry"],
  // tabs and splits
  tab: (n: number) => `Tab ${n}`, newTab: "New tab", moreTabs: (n: number) => `${n} more tabs`, renameTab: "Rename tab", closeTab: "Close tab", closePane: "Close pane", renamePane: "Rename pane", splitRight: "Split right", splitDown: "Split down", zoomPane: "Zoom pane", unzoomPane: "Unzoom pane", resizeSplit: "Resize split",
  tabActions: (name: string) => `Actions for ${name}`, paneActions: (name: string) => `Pane actions for ${name}`, notDone: "Not done.", maybeDone: "No answer from the PC. It may have been done all the same.",
  picked: "Picked",
  isLocked: (name: string) => `${name} is locked. Unlock it in its menu first.`, losesUnsent: "Something there is not sent yet and is lost with it.",
  cuts: {
    works: "Its agent is working. What it is doing, and every command still running in it, ends with it.", asks: "Its agent waits for your answer, and ends with it.",
    unknown: "Nobody can say what its agent is doing now. It ends with it, and so does every command still running in it.", goes_on: "Something its agent started still runs, or it is to go on by itself. That ends with it.",
    not_found_again: "Its conversation is not found among the earlier ones, so nobody can go on with it once this is closed.",
  } satisfies Record<Cuts, string>,
  closesPinned: (pane: boolean): string => pane ? "It is the last pane of a pinned tab, which closes with it." : "It is a pinned tab.",
  closesWorkspace: (name: string) => `It is the last tab of ${name}: the workspace closes with it, and everything in it ends.`,
};
