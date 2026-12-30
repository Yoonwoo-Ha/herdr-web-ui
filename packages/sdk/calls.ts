/**
 * What a call that lost its Ovis may do, and what the person or agent reads then.
 *
 * `read` changes nothing. `keyed` is a write whose key the host writes down before it answers and takes once, also after
 * a restart (apps/host/core/restart-keys.contract.test.ts proves each). `never` is every other write, `sessions.delegate`
 * with its key too: the host holds that key in memory and forgets it. Only the first two are ever sent again.
 *
 * `look` says which read tells whether a lost write happened.
 */
export interface SdkCall { readonly repeat: "read" | "keyed" | "never"; readonly look: string }

const read: SdkCall = { repeat: "read", look: "" };
const keyed = (look: string): SdkCall => ({ repeat: "keyed", look });
const never = (look: string): SdkCall => ({ repeat: "never", look });

const PAGE = never("browser.list shows the pages that are open, and browser.state one of them.");
const LOOK_AT_PANE = never("terminals.read shows what reached the pane.");

export const SDK_CALLS = {
  "jobs.list": read,
  "jobs.read": read,
  "jobs.wait": read,
  "tasks.artifact": read,
  "workspaces.worktrees_list": read,

  "jobs.start": keyed("jobs.list shows the job if it was started."),
  "tasks.assign": keyed("tasks.list shows the task if it was given out."),
  "tasks.report": keyed("tasks.read shows the report if it was taken."),
  "tasks.start": keyed("tasks.list shows the task if it was started."),

  "browser.answer_dialog": PAGE,
  "browser.click": PAGE,
  "browser.hover": PAGE,
  "browser.select": PAGE,
  "browser.close": PAGE,
  "browser.collect": PAGE,
  "browser.close_window": PAGE,
  "browser.control": PAGE,
  "browser.display": PAGE,
  "browser.end": PAGE,
  "browser.give_files": PAGE,
  "browser.hand_over": PAGE,
  "browser.navigate": PAGE,
  "browser.open": PAGE,
  "browser.press": PAGE,
  "browser.read": PAGE,
  "browser.screenshot": PAGE,
  "browser.scroll": PAGE,
  "browser.tabs": never("It changes nothing: make the same call again."),
  "browser.type": PAGE,
  "browser.wait": PAGE,
  "files.upload_image": never("Nothing was typed: a second upload only leaves an unused copy."),
  "jobs.cancel": never("jobs.read shows whether the job still runs."),
  "machines.exec": never("No read shows it: look on that PC for what the command changes."),
  "sessions.answer": never("sessions.prompt shows whether the question is still open."),
  "sessions.cancel_delegation": never("sessions.delegations shows its state. After a restart of Ovis it lists no earlier one: read the pane."),
  "sessions.delegate": never("sessions.read of the target pane shows the message if it was sent. Ovis forgets this key when it restarts."),
  "sessions.resume": never("terminals.list shows the tab if it was opened."),
  "sessions.set_model": never("sessions.model shows the model in use."),
  "sessions.set_reasoning": never("sessions.model shows the effort in use."),
  "sessions.spawn": never("terminals.list shows the worker's tab if it was opened."),
  "tasks.cancel": never("tasks.read shows the task's state."),
  "terminals.close": never("terminals.list shows whether the pane is still open."),
  "terminals.interrupt": LOOK_AT_PANE,
  "terminals.keys": LOOK_AT_PANE,
  "terminals.rename": never("terminals.list shows the pane's name."),
  "terminals.resize": never("terminals.read shows the pane as it is now."),
  "terminals.send": LOOK_AT_PANE,
  "usage.remove_account": never("usage.accounts shows the accounts as they are now."),
  "usage.restore_account": never("usage.accounts shows the accounts as they are now."),
  "workspaces.close": never("workspaces.list shows whether the workspace is still open."),
  "workspaces.create": never("workspaces.list shows the workspace if it was opened."),
  "workspaces.create_tab": never("terminals.list shows the tab if it was opened."),
  "workspaces.rename": never("workspaces.list shows the workspace's name."),
  "workspaces.split": never("terminals.list shows the pane if it was opened."),
  "workspaces.worktrees_create": never("workspaces.worktrees_list shows the worktree if it was made."),
  "workspaces.worktrees_remove": never("workspaces.worktrees_list shows whether the worktree is still there."),
} as const satisfies Record<string, SdkCall>;

export type SdkCallName = keyof typeof SDK_CALLS;
