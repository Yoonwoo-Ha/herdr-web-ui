# Run background workers with the public FAP host

Ovis starts a native terminal by default. For a worker in an existing tab, choose
[`tasks.assign`](sdk-sessions.md#reuse-a-worker-with-its-current-permissions) to keep its conversation and permissions.
Choose FAP explicitly for a background thread. Ovis talks to the separately installed
[reference host](https://github.com/sisyphuslabs/fap-drivers/tree/28922e9730ca1f120a2ebe991cafc0ff7db3f5af)
through `/ws/fap`. This works without OmO.

## Open a worker

On the local PC, open **Background threads** from the header. On a phone, use **More → Background threads**.
Choose a harness, execution method and permissions. Unavailable methods show the reason supplied
by the agent host. On wide screens, expand the panel or keep it beside Terminal. Closing a thread
tab hides its view and leaves the worker running.

**Tasks** groups tracked native and background assignments by workspace. Open a task to read the
thread or visit its pane. Refresh to check an updated report. Stopping a native handoff after
delivery releases the caller and leaves the agent running. Stopping a background turn requires
confirmation and targets only the recorded turn. A thread created directly from **Threads** has
no Ovis task record.

**Show worker terminal** is available when the host publishes a verified herdr-core reference.
Ovis checks the terminal address, thread and instance on the current runtime before navigating.
The pinned host supports `terminal-interactive` for Antigravity, Claude Code and Codex on
herdr-core. Choose it when a person will be present to review prompts. This mode requires an
explicit full-access ceiling because the agent starts with its own settings. It adds no approval
bypass. An earlier host without terminal references still shows thread events.

For an unattended worker, choose an ordinary background method and select the desired
permission level. With explicit full access, the preset can answer tool requests immediately.
The older `terminal` method can disable approvals and is excluded from tracked background launches.

## Check the host PC

Run these commands from an Ovis checkout on the PC that serves the workspace. Use the same OS
account and environment as the Ovis service. The pinned public host requires Linux or macOS,
Bun 1.5.0 or newer, and a signed-in harness for real work. Check `bun --version` on the
service's PATH as well as in your shell. The installer uses the system `tar` command.

```sh
bun scripts/fap-drivers.ts doctor
```

This resolves the command as Ovis would without starting it or printing its arguments. The
revision in the result is the installer pin. The diagnostic does not authenticate existing files.
A status of `configured` means the bridge has a launch command. To see which harnesses can
actually run, use the background worker picker on the host or its `agents.harnesses` SDK call.

| Result | What to check |
| --- | --- |
| `not_installed` | The service account needs the skill or an explicit command. |
| `runtime_missing` | Put Bun on the service's PATH, in `~/.bun/bin` or in `~/.local/bin`. |
| `bad_command` | Set `OVIS_FAP_LINK_COMMAND` to a JSON array of command words. |
| `override` | This command takes precedence over both skill paths. Verify the executable yourself. |
| `legacy` | Ovis can also discover the previous `~/.agents/skills/omo-harness` installation. |

## Install a verified copy

```sh
bun scripts/fap-drivers.ts install
```

The installer checks the pinned GitHub archive against its SHA-256 digest before extraction.
It prints the new source directory under `~/.local/share/ovis` and links it at
`~/.agents/skills/fap-drivers`. The link also makes the skill discoverable to agents that
use this folder. The installer leaves any existing skill, broken link, command override,
credentials and driver settings untouched. It installs no Ovis dependencies.

For an independently managed installation, the service can instead set
`OVIS_FAP_LINK_COMMAND` to an array such as
`["/absolute/path/to/bun","/absolute/path/to/fap-drivers/scripts/cli.ts","link","serve"]`.
The bridge runs the words directly. Use absolute paths and restart the service after changing
its environment. Existing connections use the host they opened.

To undo the scripted install, confirm that the link still points to the source directory
printed by the installer. Remove only that link with `unlink ~/.agents/skills/fap-drivers`.
This leaves the source directory, thread journal and configuration in place.

## Choose a permission policy

The reference host can default to `full-access` when its ceiling permits it. To limit all
workers on this host to read-only requests, configure the host's
`~/.config/fap-drivers/access.json` before starting work. Keep any stricter existing policy.

```json
{ "access": "operate", "preset_ceiling": "read-only" }
```

Ovis background tasks require a selected harness, surface and permission. When you explicitly
choose `full-access`, ordinary background workers use `requests: "preset"` to handle tool
requests immediately. The reference host declines questions that need a human answer under
that policy. Other presets and interactive terminals use `requests: "wait"` for approvals
that reach the host. A harness may handle other decisions
through its own preset. A surface that cannot honor a selected policy may be unavailable.
`handover: "none"` and `parent: "none"` omit inherited skills and parent pointers. The worker
can still use its machine's normal memory, settings and agent defaults. Use a separate OS
account or VM when you need isolation.

Antigravity's `agy` driver runs headless. Its `agy-acp` driver can send permission requests
through the link. Avoid opening the same conversation in both ACP and an interactive terminal
at once. Both can save the full conversation and replace each other's work.

## Verify interoperability without model calls

Run on a disposable Linux test VM with the checkout's dependencies installed.

```sh
bun scripts/fap-drivers.ts smoke
bun scripts/fap-drivers.ts smoke --tasks
```

The second command includes the first check and needs `herdr` on PATH or `OVIS_HERDR_BIN`.
On a development PC that delegates tests to VMs, use
`dori heavy public-fap -- bun scripts/fap-drivers.ts smoke --tasks`.

Each run downloads a fresh, checksum-verified public host and
[operation schema](https://github.com/sisyphuslabs/fap/blob/c9b8dc698613c1a220a1eb111556cabcbcd84928/schema/ops.json).
A temporary home, isolated Ovis server and the driver's recorded test executables exercise
the actual SDK and WebSocket path. The check compares allowed operations and retry rules,
checks that all three harnesses advertise interactive terminals as an explicit choice,
runs two turns for Claude Code print, Codex exec and Antigravity, verifies duplicate
requests and replay, and declines a synthetic ACP permission request. A missing fixture
fails the check. The task check also starts its own herdr session, runs the three
assignments in parallel and verifies each report against the thread and turn that ran it.
The smoke tests do not establish real account availability or model behavior.
