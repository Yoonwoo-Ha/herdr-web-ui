# Self-hosted CI runner

An ephemeral Docker GitHub Actions runner for this repository's Linux CI/CD jobs. Each container registers, runs exactly one job and exits; the launcher then starts a fresh one. The image (`Dockerfile`) carries the CI tools, with no sudo. Jobs detect it with `RUNNER_ENVIRONMENT=self-hosted`.

## Prerequisites

- Docker on a Linux x64 host.
- `gh` logged in as a repository admin (needed to create registration tokens and delete runners).

## Run

```sh
scripts/self-hosted-runner/run.sh                         # 1 slot, repo from the current checkout
scripts/self-hosted-runner/run.sh --count 3
scripts/self-hosted-runner/run.sh --repo OWNER/NAME --labels self-hosted-ovis --build
scripts/self-hosted-runner/run.sh --count 8 --reserved 2  # slots 1-2 take only main's pushes
scripts/self-hosted-runner/run.sh --once                  # one container per slot, then exit
```

The image `herdr-ci-runner:local` is built when missing or with `--build`. Ctrl+C stops the containers and deletes any runner of this host (`herdr-ci-<host>-*`) still registered. `--once` exits nonzero if a registration token or a container fails; its status is not the job's conclusion.

- To restart a launcher under running jobs, kill its main process alone (`kill -KILL`; its stop trap would stop every container) and keep the same `--count`. systemd starts it again, and each slot moves over once its job ends. This needs the unit's `KillMode=mixed`. A launcher whose runners share one network namespace is restarted with `systemctl --user restart` at idle slots instead.
- After the repository is renamed, restart the launcher with `--repo OWNER/NEW-NAME`: runner registration does not follow GitHub's redirect.
- Each slot has a docker network of its own (`herdr-ci-<host>-<slot>-net`), a /28 of `10.213.0.0/16`. If that block is on the host's LAN or VPN, set `OVIS_CI_NETWORK_BLOCK` (the unit's `Environment=`) to another network from /8 to /24 inside `10.0.0.0/8`, or inside `172.16.0.0/16` on a host that routes all of 10.0.0.0/8. Every launcher on a host must run this `run.sh`.
- `--work-tmpfs SIZE` (say `4g`) puts each container's `/w` and `/tmp` in RAM: keep `--count` x 2 x SIZE below the host's free RAM, and SIZE at 1g or more.
- Runner containers have no CPU or total-memory quota.

## Check slots

`scripts/check.ts`'s slots are lock files in the Docker volume `herdr-ci-<host>-check-slots` (RAM, 1 MiB, root's), mounted in every runner container at `/check-slots` (`CHECK_SLOTS_DIR`), so the herdr-backed lanes of every runner on the PC share one limit, `CHECK_HOST_MAX_RUNS` ([Per-host limits](#per-host-limits)). A volume of that name that is not in RAM, or whose directory is not root's alone, must be removed before the launcher starts runners. A launcher with a lowered `--count` leaves the networks of the slots above it for `docker network rm`.

## Prepared tools and caches

Self-hosted jobs use the image's tools instead of downloading them. Rebuild with `--build` after changing a tool pin or Playwright in `bun.lock`. The image's pins must match CI: `BUN_VERSION` the default in `.github/actions/setup-ci/action.yml`, `RUST_VERSION` `EXPECTED_RUST_VERSION` in `scripts/ci-preinstalled-tools.sh`, and `PLAYWRIGHT_VERSION` the lockfile.

### Runner version

Runners register with `--disableupdate`, so `RUNNER_VERSION` in the Dockerfile sets the actions/runner version. GitHub stops sending jobs to a runner more than 30 days behind a release, so when actions/runner releases, raise `RUNNER_VERSION` and `RUNNER_SHA256` (the `linux-x64` SHA in the release notes), then rebuild with `--build`.

## Host caches

The launcher keeps a bare git mirror and Bun's install cache for the default branch's lockfile in `<--cache-dir>/OWNER/NAME` (default `~/.cache/ovis-ci-runner/OWNER/NAME`), mounted read-only at `/cache` in every runner container. A cache it cannot refresh only means more downloads; the journal says `[cache] ...`. The first runners wait for the first refresh up to `--cache-wait` seconds (default 120). `--no-cache` turns both off.

## Build cache

`run.sh --build-cache DIR --build-cache-writer LOGIN` lets the first job of a run that runs `bun run build` build it and the others restore its `dist/` (`scripts/build-cache.ts`). Point DIR at RAM (`/dev/shm/ovis-build-cache`); `--build-cache-mb` (default 2048) bounds it. Under SELinux the launcher's `container_file_t` label lasts only until the next `restorecon`, so give the cache directory and the outboxes (`~/.local/state/ovis-ci-runner/build-outbox`) a `semanage fcontext` rule for it.

Jobs get the cache read-only. The launcher (`build-cache-promote.sh`) takes a job's build in only from a trusted run: a push to the default branch, or a pull request from this repository that `--build-cache-writer` opened and started (without the flag, pushes only). A build is filed under the run that built it, and only that run restores it.

The job's side comes with the checked-out commit and the launcher's is the installed copy ([Routing jobs to it](#routing-jobs-to-it)): when they file entries in different places, every job builds and its log says so. Copy this directory again after such a change.

## Routing jobs to it

`ci.yml`'s Linux jobs of pushes and same-repository pull requests go to `["self-hosted","self-hosted-ovis"]` by default (a pull request's go GitHub-hosted once that queue is long; `scripts/ci-runner-route.sh`). Detect changes runs on the same label unless `CI_LIGHT_LABELS` names others, so with every runner gone set `CI_SELF_HOSTED_LABELS` to `"ubuntu-24.04"`, and `CI_LIGHT_LABELS` too when it holds labels. A manual run overrides the variable with the `self_hosted_labels` input.

```sh
gh variable set CI_SELF_HOSTED_LABELS --body '"ubuntu-24.04"'   # PC offline: everything GitHub-hosted
gh variable set CI_SELF_HOSTED_LABELS --body '["self-hosted","self-hosted-ovis"]'   # every pull request and release.yml too
gh variable delete CI_SELF_HOSTED_LABELS   # back to the default
```

`run.sh --reserved N` registers the first N of its `--count` slots with `--reserved-labels` (default `self-hosted-ovis-main`), and `CI_MAIN_SELF_HOSTED_LABELS`, when set, routes a push to main over `CI_SELF_HOSTED_LABELS`:

```sh
gh variable set CI_MAIN_SELF_HOSTED_LABELS --body '["self-hosted","self-hosted-ovis-main"]'   # main on the reserved slots
gh variable set CI_MAIN_SELF_HOSTED_LABELS --body '"ubuntu-24.04"'   # main alone GitHub-hosted
gh variable delete CI_MAIN_SELF_HOSTED_LABELS   # main back on the pull requests' runners
```

Keep `self-hosted-ovis` in any `CI_SELF_HOSTED_LABELS` you set: `["self-hosted"]` alone lets pull requests take the reserved slots. While the variable names the reserved labels and no reserved runner is online, main's Linux jobs wait, so delete it when the host with the reserved slots goes offline.

A merge queue run is GitHub-hosted unless `CI_QUEUE_SELF_HOSTED` is exactly `true`; then its Linux jobs take a same-repository pull request's route.

```sh
gh variable set CI_QUEUE_SELF_HOSTED --body true   # merge queue runs take the pull requests' route
gh variable delete CI_QUEUE_SELF_HOSTED   # merge queue runs GitHub-hosted again
```

Windows and macOS jobs are GitHub-hosted, except ci.yml's Native Windows install ([winvm](#windows-runner-winvm)) and the `macos-15` jobs that hold no secret, which follow `CI_MAC_LABELS` to the [Mac runner](#mac-runner) when it is set. Fork PRs always run GitHub-hosted.

On the maintainer PC the launcher runs as the systemd user unit `ovis-ci-runner.service` (`run.sh --repo ovis-sh/ovis --count <N> --labels self-hosted-ovis` from a copy of this directory in `~/.local/share/ovis-ci-runner`). After changing these files, copy the directory again on every host whose launcher runs with `--build-cache`, by rename (`rsync -a`), not in place. A change to `run.sh` also needs a restart of the unit, which cancels the jobs in flight: restart while the slots are idle.

### The fastest machine's own label (Fast checks, Integration tests, herdr-core live contract)

Fast checks and Integration tests can prefer one host: give its runners a second label beside the pool's, then name it in the job's variable. The route uses it only while that label's queue is short. A job already sent there waits for that host, so set the variables back to the pool's labels (or delete them) when the host goes offline for long.

```sh
# on that host: its launcher's --labels gets a second label (a comma, no space), then restart the unit when it is idle
run.sh --repo ovis-sh/ovis --count <N> --labels self-hosted-ovis,self-hosted-ovis-p620 ...
gh variable set CI_FAST_SELF_HOSTED_LABELS --body '["self-hosted","self-hosted-ovis-p620"]'
gh variable set CI_INTEGRATION_SELF_HOSTED_LABELS --body '["self-hosted","self-hosted-ovis-p620"]'
gh variable set CI_FAST_SELF_HOSTED_LABELS --body '["self-hosted","self-hosted-ovis"]'   # Fast checks back on the pool
gh variable delete CI_INTEGRATION_SELF_HOSTED_LABELS   # Integration tests back on the pool
```

herdr-core live contract runs GitHub-hosted by default. `gh variable set CI_HC_LIVE_LABELS --body '["self-hosted","self-hosted-ovis"]'` moves it to the pool (a fork's run stays hosted); `gh variable delete CI_HC_LIVE_LABELS` returns it. Without that variable, `CI_VM_FIRST` ([Cloud VM runners](#cloud-vm-runners)) sends it to a free VM.

### The Rust PTY host job

`ci.yml`'s Rust PTY host job asks for `["self-hosted","self-hosted-ovis-rust"]`. A host serves it with one reserved slot of its own on top of its others. Rebuild the image with the toolchain (`--build`) before you add the label:

```sh
run.sh ... --count 3 --reserved 1 --reserved-labels self-hosted-ovis-rust   # slot 1 takes the Rust job alone
```

The job goes to these slots only while `CI_RUST_SELF_HOSTED` is `true`, and goes hosted while no Rust slot has been seen online for five minutes.

```sh
gh variable set CI_RUST_SELF_HOSTED --body true   # the Rust job on the Rust slots
gh variable delete CI_RUST_SELF_HOSTED            # back to ubuntu-24.04
```

"Seen online" is the repository variable `CI_RUST_RUNNER_SEEN`, which `rust-heartbeat.sh` writes every minute on the maintainer PC with an admin `gh`, as a systemd user timer:

```ini
# ~/.config/systemd/user/ovis-rust-heartbeat.service
[Unit]
Description=Ovis Rust runners' heartbeat (CI_RUST_RUNNER_SEEN)
[Service]
Type=oneshot
ExecStart=/bin/bash %h/.local/share/ovis-ci-runner/rust-heartbeat.sh

# ~/.config/systemd/user/ovis-rust-heartbeat.timer
[Unit]
Description=Ovis Rust runners' heartbeat every minute
[Timer]
OnBootSec=1min
OnUnitActiveSec=1min
[Install]
WantedBy=timers.target
```

A run routed in the five minutes before the heartbeat aged still waits for the slots, and GitHub never moves a queued job (on main it holds the next push's run behind it). Cancel that run, wait until it has completed, and run it again in full; its Detect changes then sends the job hosted.

```sh
# after the heartbeat has aged (five minutes)
gh run cancel <run id> && gh run watch <run id> >/dev/null && gh run rerun <run id>
```

## Per-host limits

`ci.yml` sets the self-hosted values for a 32-core PC. A host that can take more says so in an env file (`NAME=value` per line) that `run.sh --env-file FILE` hands to every runner container; `scripts/check.ts` lets these replace the workflow's values:

| Host variable | Replaces | Used by |
| --- | --- | --- |
| `CHECK_HOST_MAX_RUNS` | `CHECK_MAX_RUNS` (1 to 8) | herdr-backed lanes of every runner of the host |
| `CHECK_HOST_TEST_SHARDS` | `HERDR_TEST_SHARDS` | Integration tests |
| `CHECK_HOST_BROWSER_WORKERS` | `BROWSER_WORKERS` | both browser jobs (capped at their script count) |
| `CHECK_HOST_UNIT_WORKERS` | `UNIT_TEST_WORKERS` | Fast checks |

- Every runner of a host must read the same file, since they share the slots. Keep it outside this directory (`~/.config/ovis-ci-runner/host.env`), so copying the directory again leaves it alone.
- The launcher refuses any line but a comment, a blank or `CHECK_HOST_<name>=<number>` (a bare `NAME` line would copy that variable, `GH_TOKEN` say, from the launcher into every job). Write the number unquoted.
- Keep `CHECK_HOST_TEST_SHARDS` at 9 or less: check.ts sizes the herdr socket paths for nine shards.

`run.sh --cpuset-cpus LIST` (`0-95`, say) keeps every container on those CPUs. `run.sh --cgroup-parent SLICE` starts every container under that cgroup, with docker's systemd cgroup driver on cgroup v2 a slice such as `ovis-ci.slice` under `ovis.slice`. Give the top-level slice a low CPU weight (`/etc/systemd/system/ovis.slice` with `[Slice]` and `CPUWeight=20`, then `systemctl daemon-reload`), and the jobs yield to the PC's own sessions.

## Offering a runner only when there is room

`run.sh --offer-when-room` makes a slot wait to register its runner until no other runner of this host in the same pool is idle, nothing started in the last 30 s, and CPU and memory pressure are under the host's thresholds. Reserved slots skip the gate. `--count` is still the hard maximum, and it still has to fit `CHECK_HOST_MAX_RUNS`. The thresholds go in the host's env file, percent of `/proc/pressure/cpu` and `/proc/pressure/memory` "some avg10"; leave one out and it does not apply:

```sh
CHECK_HOST_OFFER_CPU_PSI=25
CHECK_HOST_OFFER_MEMORY_PSI=10
```

## Cloud VM runners

`vm-runner.sh` turns a 4-vCPU cloud VM without systemd into a runner of this repository with the same image, guard and per-job fresh container, one runner per VM:

```sh
vm-runner.sh setup                                  # docker.io, dockerd, the image built from main, the firewall
gh api -X POST repos/ovis-sh/ovis/actions/runners/registration-token --jq .token \
  | ssh vm 'vm-runner.sh register vm-NAME ovis-vm'  # once; the token goes in on stdin and is used once
vm-runner.sh supervise                              # forever: one container per job (run.sh --once)
vm-runner.sh ensure                                 # starts the supervisor in the background unless it runs
```

The maintainer PC keeps them going and writes their heartbeat every minute:

```ini
# ~/.config/systemd/user/ovis-vm-runners.service (ovis-vm-runners.timer: OnBootSec=1min, OnUnitActiveSec=1min)
[Service]
Type=oneshot
ExecStart=/bin/bash -c 'for h in pen-cc-01 pen-cc-02 pen-cc-03 pen-cc-04 pen-cc-05 pen-cc-06 pen-cc-07 pen-cc-08 pen-cc-09 pen-cc-10; do timeout 60 ssh -o BatchMode=yes -o ConnectTimeout=15 "$h" "~/vm-runner.sh ensure" >/dev/null 2>&1 & done; wait; true'
ExecStart=/usr/bin/env RUST_RUNNER_LABEL=ovis-vm HEARTBEAT_VARIABLE=CI_VM_RUNNER_SEEN COUNT_VARIABLE=CI_VM_RUNNERS /bin/bash %h/.local/share/ovis-ci-runner/rust-heartbeat.sh
```

The same VMs serve `dori heavy`, taking turns: while a heavy run holds the flock `~/ovis-remote/locks/slot.1` the supervisor offers no runner, and while a job runs it keeps `~/.ovis-ci/busy`, which the heavy pool's probe skips.

- **A job can read its runner's credential** (registration is not ephemeral) and could register a look-alike runner. Remove the runner (`gh api -X DELETE repos/ovis-sh/ovis/actions/runners/ID`) when the VM goes, and re-register to rotate the credential.
- The firewall is not optional: such VMs listen on every address (an unauthenticated Docker API on 2375 among them). `vm-runner.sh` drops all traffic from the job containers to the VM and to private and link-local ranges.
- Fork PRs never run here (`job-started.sh`).
- `gh variable set CI_VM_LABELS --body '["self-hosted","ovis-vm"]'` sends a same-repository pull request's browser jobs to the VMs while the shared pool is busy and `CI_VM_RUNNER_SEEN` is fresh. Fast checks and Integration tests stay off them: the VMs' kernel lacks `CONFIG_UNIX_DIAG`, which their Codex app server cases need. `gh variable delete CI_VM_LABELS` stops it.
- With `CI_VM_LABELS` set, `gh variable set CI_VM_FIRST --body true` sends those browser jobs and herdr-core live contract to the VMs whenever enough free runners (`CI_VM_RUNNERS`) leave two for `dori heavy`; the rest go GitHub-hosted. `gh variable delete CI_VM_FIRST` turns it off.
- `gh variable set CI_LINUX_SELF_HOSTED_LABELS --body '["self-hosted","ovis-vm"]'` moves ci.yml's Linux jobs of pull requests and branch pushes to the VMs; there `CI_FAST_SELF_HOSTED_LABELS` applies as it is, so set it to the pool's labels to keep Fast checks off the VMs. Integration tests have no such override and run on the VMs too, where their Codex app server cases fail (no `CONFIG_UNIX_DIAG`): to move only the browser jobs, use `CI_VM_LABELS` above. `gh variable delete CI_LINUX_SELF_HOSTED_LABELS` moves them back.
- A VM's host caps (`CHECK_HOST_*`: 3 browser workers, 3 test shards) keep a job inside 4 vCPUs. A VM that sleeps mid-job loses that job: keep the VMs awake.

## Security model

This is a public repository, and a fork PR's run uses the fork's workflow files and `scripts/ci-runner-route.sh`, so it can choose `runs-on` itself. The runner enforces the boundary:

- `job-started.sh` runs before every job (`ACTIONS_RUNNER_HOOK_JOB_STARTED`, set in the image, outside the workflow's control) and refuses any job whose event names another head repository, or a `pull_request*` or `workflow_run` event that names none. It fails closed: any exit before it explicitly allows the job, its own errors included, refuses.
- A refusal SIGKILLs the job's `Runner.Worker` (a failing hook alone still lets `always()` and `failure()` steps run), and only once the hook proves its parent is that worker; otherwise it kills nothing and blocks in its step. The refusal is also in the container's output (`journalctl --user -u ovis-ci-runner`). Open limits: a worker pid reused just before the kill, and a process between the worker and the hook.
- A blocked refusal points at the runner itself: look at it before its next job. Do not end a blocked hook yourself (its end would run the job's `always()` and `failure()` steps). Cancel the job; the runner then ends the worker, and the hook ends by itself.
- Fork PR runs need maintainer approval (repository setting: all outside collaborators); never approve one that changes `runs-on`.
- Containers are ephemeral (`--ephemeral`, `--rm`), unprivileged (`--cap-drop ALL`, `no-new-privileges`, no `--privileged`), with no host mount but the read-only caches, no Docker socket and no sudo. The registration token reaches the container on stdin, never through its environment.
- Never run these runners on a docker daemon with `"iptables": false`: docker's own packet filter rules are what keep the slots' networks apart.

CI runs the hook's refusals and kill in the check "Hook kill tests (container)" (`.github/workflows/hook-kill-tests.yml`); elsewhere those tests skip. A person runs them the same way: `docker build -t <image> -f scripts/self-hosted-runner/hook-test.Dockerfile scripts/self-hosted-runner`, then `bun install --frozen-lockfile --ignore-scripts` in a checkout, then `bash scripts/self-hosted-runner/hook-test-container.sh <image> <checkout> <empty directory>`.

A job can fill or hold the check slot files (and the build cache's locks volume), which makes other jobs' lanes wait or fail while it runs. The host caches and the build cache are read-only to jobs and written only by the launcher.

Anyone who holds a runner registration token can register a runner under any label and take the jobs that ask for it, with the run's token. So `scripts/privileged-jobs-workflow.test.ts` holds the workflows to one rule set: a privileged job (a write permission, an environment, or a secret it references) names a listed hosted label literally, uses only reviewed actions at exact references, and restores no Actions cache; a run whose privileged job takes an artifact, and every Pages run, is GitHub-hosted and cacheless as a whole. The test sees a secret only by its reference and reads labels, actions and their inputs, not shell commands. That a job asking only for a hosted label never reaches a self-registered runner carrying it is observed on `ubuntu-24.04`, not documented by GitHub.

### Mac runner

`<runner-name>` (labels `self-hosted, macOS, ARM64, self-hosted-ovis-mac`) is a plain GitHub Actions runner on the test MacBook Air (`ssh eamac`): a runner directory (`<runner>` below) run by a LaunchAgent of that Mac's user (`<label>`, from the runner's `./svc.sh install`). It runs the same `job-started.sh` with the same refusals, written to the system log (`logger -t ovis-runner-guard`).

- The Mac runs two runners side by side, each with its own directory, LaunchAgent, `.env` and hook. Their `.path` puts a `cargo` and `rustup` with the `aarch64-apple-darwin` and `x86_64-apple-darwin` targets first.
- Install: copy the file to `<runner>/hooks/job-started.sh` (mode 755) and set `ACTIONS_RUNNER_HOOK_JOB_STARTED=<runner>/hooks/job-started.sh` (an absolute path) in the runner's `.env`. The runner reads `.env` at its start (restart the LaunchAgent after changing it: `launchctl kickstart -k gui/$(id -u)/<label>`, while no job runs) and the hook file at every job.
- Check: the `.env` line, the file's `shasum -a 256` against this one, and a same-repository job's "Set up runner" step, which shows `Runner guard: <event> from ovis-sh/ovis`. Do not run the hook by hand to see a refusal: refusals are tested in isolation.
- A blocked refusal on the Mac (its system log says the parent was not proven) holds its job in that step. Cancel the job and do nothing else: the runner ends the worker at least 45 seconds after the cancel, and the hook then ends by itself.
- Undo: restore the `.env` and hook file kept before the install, then restart the LaunchAgent.

### Windows runner (winvm)

`ovis-winvm` (labels `self-hosted, self-hosted-ovis-win` only) runs CI's Native Windows install in winvm, the Windows 11 VM on the maintainer's PC (`ssh winvm`, the `winvm` command and its lease: the repo's AGENTS.md). `winvm-runner.sh` runs on the PC as the user unit `ovis-winvm-runner`, one job per round:

- It holds the winvm lease (`ci-winvm-runner`) while it runs. A lane that wants the VM stops the unit, which frees it.
- Each round fences the VM (`winvm-fence.ps1` stops every other runner service), resets it to the snapshot and registers an ephemeral runner; the token goes over ssh's stdin, never on a command line.
- While its runner listens it refreshes `CI_WINVM_READY`; the route sends the job there only while that mark is fresh and no winvm job waits, and to `windows-latest` otherwise.
- A stop waits for a job in progress, then resets the VM and releases the lease. When it cannot, it keeps what it holds and exits nonzero (`winvm status` shows `ci-winvm-runner`): run `winvm reset && winvm start && winvm release` once no job runs there.

`winvm-job-started.ps1` is the runner's `ACTIONS_RUNNER_HOOK_JOB_STARTED`, with `job-started.sh`'s verdict: a fork's code is refused, and so is any error before the verdict.

Install on the PC (`winvm` on PATH, `gh` logged in as a repository admin):

```ini
# ~/.config/systemd/user/ovis-winvm-runner.service
[Unit]
Description=winvm's ephemeral runner for Native Windows install (ovis-sh/ovis)
[Service]
ExecStart=%h/workspace/ovis/scripts/self-hosted-runner/winvm-runner.sh
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
# the launcher alone gets the stop: it drains the runner, then resets and releases the VM
KillMode=mixed
# the drain (8.5 min), a job (10), three more rounds (about 17 each), the fence (10) and a reset (2)
TimeoutStopSec=90min
Restart=on-failure
[Install]
WantedBy=default.target
```

`systemctl --user enable --now ovis-winvm-runner`; `journalctl --user -u ovis-winvm-runner` shows each round. `winvm-runner.sh --once` runs one round in a terminal. Undo: stop and disable the unit and delete `CI_WINVM_READY` (`gh variable delete CI_WINVM_READY`); the job then always takes `windows-latest`.
