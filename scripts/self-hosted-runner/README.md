# Self-hosted CI runner

CI runs on GitHub's machines first. These are the spare: ephemeral Docker GitHub Actions runners for ci.yml's Linux jobs while GitHub is busy ([When jobs come here](#when-jobs-come-here)). Each container registers, runs exactly one job and exits; the launcher then starts a fresh one. The image (`Dockerfile`) carries the CI tools, with no sudo. Jobs detect it with `RUNNER_ENVIRONMENT=self-hosted`.

## Prerequisites

- Docker on a Linux x64 host.
- `gh` logged in as a repository admin (needed to create registration tokens and delete runners).

## Run

```sh
scripts/self-hosted-runner/run.sh                         # 1 slot, repo from the current checkout
scripts/self-hosted-runner/run.sh --count 3
scripts/self-hosted-runner/run.sh --repo OWNER/NAME --build
scripts/self-hosted-runner/run.sh --once                  # one container per slot, then exit
```

A runner registers with the label `ovis-linux`, the one `ci.yml` asks for ([When jobs come here](#when-jobs-come-here)); its browser job asks for `self-hosted-ovis-dedicated`, which only the permanent hosts add. `--labels` replaces it: a list without `ovis-linux` makes a runner that gets no job.

The image `herdr-ci-runner:local` is built when missing or with `--build`. The launcher never stops, kills or force-removes a runner container, since a runner that is or may be registered can be handed a job at any moment; the only one it removes is one docker reports as exited, by its id. Ctrl+C retires each slot's runner instead: it writes the container's retiring record, asks GitHub to remove the registration (GitHub refuses for a runner with a job, which then runs to its end), and leaves the container to end on its own (the runners are `--ephemeral`); the stop returns once that is asked, containers may outlive it, and the next launcher's slot waits for them. A slot that holds no container at the stop keeps its registration (its container may be about to start and register); one docker or GitHub cannot answer for is left as it is. The registrations of the launcher's own slots (`herdr-ci-<host>-1` to `herdr-ci-<host>-<count>`) that hold no container are removed at its next start, before it starts any runner. Runner containers are started with `--sig-proxy=false`, so a signal to the launcher or its whole process group (Ctrl+C, a group TERM) never reaches a runner. It then deletes the registrations of its own slots (`herdr-ci-<host>-1` to `herdr-ci-<host>-<count>`) still there; a launcher copy's runners (`herdr-ci-<host>-main-1`) and a slot past the count keep theirs. `--once` exits nonzero if a registration token or a container fails; its status is not the job's conclusion.

- To restart a launcher under running jobs, kill its main process alone (`kill -KILL`; its stop trap would stop every container) and keep the same `--count`. systemd starts it again, and each slot moves over once its job ends. This needs the unit's `KillMode=mixed`. A launcher whose runners share one network namespace is restarted with `systemctl --user restart` at idle slots instead.
- After the repository is renamed, restart the launcher with `--repo OWNER/NEW-NAME`: runner registration does not follow GitHub's redirect.
- Each slot has a docker network of its own (`herdr-ci-<host>-<slot>-net`), a /28 of `10.213.0.0/16`. If that block is on the host's LAN or VPN, set `OVIS_CI_NETWORK_BLOCK` (the unit's `Environment=`) to another network from /8 to /24 inside `10.0.0.0/8`, or inside `172.16.0.0/16` on a host that routes all of 10.0.0.0/8. Every launcher on a host must run this `run.sh`.
- `--work-tmpfs SIZE` (say `4g`) puts each container's `/w` and `/tmp` in RAM: keep `--count` x 2 x SIZE below the host's free RAM, and SIZE at 1g or more.
- Runner containers have no CPU or total-memory quota.

## Check slots

`scripts/check.ts`'s slots are lock files in the Docker volume `herdr-ci-<host>-check-slots` (RAM, 1 MiB, root's), mounted in every runner container at `/check-slots` (`CHECK_SLOTS_DIR`), so the herdr-backed lanes of every runner on the PC share one limit, `CHECK_HOST_MAX_RUNS` ([Per-host limits](#per-host-limits)). A volume of that name that is not in RAM, or whose directory is not root's alone, must be removed before the launcher starts runners. A launcher with a lowered `--count` leaves the networks of the slots above it for `docker network rm`.

## Prepared tools and caches

Self-hosted jobs use the image's tools instead of downloading them. Rebuild with `--build` after changing a tool pin or Playwright in `bun.lock`. The image's pins must match CI: `BUN_VERSION` or one of `BUN_MORE_VERSIONS` the default in `.github/actions/setup-ci/action.yml` ([Bun bump](#bun-bump)), `RUST_VERSION` `EXPECTED_RUST_VERSION` in `scripts/ci-preinstalled-tools.sh`, and `PLAYWRIGHT_VERSIONS` must include the lockfile's playwright-core ([Playwright bump](#playwright-bump)).

### Bun bump

Self-hosted jobs never download Bun: `scripts/ci-preinstalled-tools.sh` refuses a job whose setup-ci `bun-version` the image lacks. The image's own Bun is `BUN_VERSION`; `BUN_MORE_VERSIONS` lists other releases (`<version>:<SHA-256 of bun-linux-x64.zip>`, from the release's `SHASUMS256.txt`) under `/opt/bun/<version>`, and the script puts the one a job asks for first on its `PATH`. The script runs from the job's own checkout, and a revision older than this selector (a release tag up to v0.5.17, a pull request not updated since) checks the image's own Bun only. So the image's own Bun changes last, and a bump goes in three merges:

1. Add the new release to `BUN_MORE_VERSIONS` and merge it. Wait until every runner carries it: run the check below on every host that takes Linux jobs, and replace a listener that still runs an older image ("Which runners update their image by themselves" under [Playwright bump](#playwright-bump)).
2. Move the checkout's pins to the new release: setup-ci's default and each workflow's `bun-version`, `packageManager` in `package.json`, the `- Bun X.Y.Z` line of `CONTRIBUTING.md` (`scripts/guards/toolchain.guard.ts` checks these agree), `@types/bun` when the major.minor moves, `install.ps1` with the version `scripts/windows-install.test.ps1` expects, and `hook-test.Dockerfile`. `BUN_VERSION` stays the old release.
3. Make the new release `BUN_VERSION` (and `BUN_SHA256`) and drop it and the old one from `BUN_MORE_VERSIONS` only once no queued or running job, open pull request or supported release tag asks for the old release or predates this selector. A full re-run within GitHub's 30-day window checks out the run's own revision, as under [Playwright bump](#playwright-bump).

Every line must print the new version:

```sh
v=1.4.5 # the new release
docker run --rm --entrypoint "/opt/bun/$v/bun" herdr-ci-runner:local --version | sed 's/$/ (image)/'
for c in $(docker ps -q); do
  name=$(docker inspect -f '{{.Name}}' "$c")
  case "$name" in
    /herdr-ci-*-check-slots | /herdr-ci-*-cache) continue ;; # run.sh's keepers, which take no job
    /herdr-ci-*) ;;                                          # a runner
    *) continue ;;                                           # anything else, such as a dori heavy box
  esac
  echo "$name: $(docker exec "$c" "/opt/bun/$v/bun" --version 2>&1)"
done
```

### Playwright bump

Self-hosted jobs never download a browser (`scripts/ci-chromium.sh`), so a job whose lockfile names a playwright-core its runner's image lacks fails. The image installs the Chromium of every version in `PLAYWRIGHT_VERSIONS`. A bump goes in three merges, and the lockfile moves only once every runner that takes browser jobs runs an image with the new Chromium:

1. Add the new version to `PLAYWRIGHT_VERSIONS` and merge it.
2. Update every runner image, then run the check below on every host. Only when it passes everywhere, bump playwright-core in `package.json` and `bun.lock`.
3. Drop the old version from `PLAYWRIGHT_VERSIONS` and update the images again only when no queued or running job still uses the old lockfile (merge queue groups and pull requests built before the bump included: re-run or update those first) and no supported release tag's lockfile uses it.

A supported tag counts because a CI run started by hand from that tag may take these runners.

Which runners update their image by themselves:

- `run.sh` launchers with the host caches on (the PC's, hosthatch, old-desktop) build the image of the default branch's `scripts/self-hosted-runner` within about a minute of the merge, and start no new runner until it is built ([The runner image follows the default branch](#the-runner-image-follows-the-default-branch)). A launcher with `--no-cache` does not: `--build` builds from the launcher's own copy of this directory (`~/.local/share/ovis-ci-runner` on the PC), so copy main's `scripts/self-hosted-runner` there first, then restart it with `--build`.

The check covers, on every host that takes browser jobs (each launcher on it), both what the next runner starts from and what already waits:

- the image: `herdr-ci-runner:local` (`IMAGE` in `run.sh`) is what a launcher starts its next runner from, even while it has no runner container at all. A launcher that uses another tag is checked by that tag.
- every running container that carries `/opt/playwright-browsers`, whatever launcher named it. A host with no such container passes this part.

Every line must show the new `chromium-<revision>` (the `browsers.json` of the new playwright-core names it), and the old one until step 3:

```sh
docker run --rm --entrypoint ls herdr-ci-runner:local /opt/playwright-browsers | tr '\n' ' '; echo ' (image)'
for c in $(docker ps -q); do
  b=$(docker exec "$c" ls /opt/playwright-browsers 2>/dev/null) && echo "$(docker inspect -f '{{.Name}}' "$c"): $(echo $b)"
done
```

On a host with the caches on, the image's tree must also be main's: `docker image inspect -f '{{index .Config.Labels "org.ovis.runner-tree"}}' herdr-ci-runner:local` equals `git rev-parse origin/main:scripts/self-hosted-runner` after a fetch. Images built with `--build` carry none; for those the browser list is the check.

### Runner version

Runners register with `--disableupdate`, so `RUNNER_VERSION` in the Dockerfile sets the actions/runner version. GitHub stops sending jobs to a runner more than 30 days behind a release, so when actions/runner releases, raise `RUNNER_VERSION` and `RUNNER_SHA256` (the `linux-x64` SHA in the release notes), then rebuild with `--build`.

## Host caches

The launcher keeps a bare git mirror and Bun's install cache for the default branch's lockfiles (`bun.lock` and the model checker's `.claude/tla-tools/bun.lock`) in `<--cache-dir>/OWNER/NAME` (default `~/.cache/ovis-ci-runner/OWNER/NAME`), mounted read-only at `/cache` in every runner container. A cache it cannot refresh only means more downloads; the journal says `[cache] ...`. The first runners wait for the first refresh up to `--cache-wait` seconds (default 120). `--no-cache` turns both off.

## The runner image follows the default branch

With the host caches on, every cache refresh (once a minute) compares the tree of the default branch's `scripts/self-hosted-runner` with the one the image `herdr-ci-runner:local` was built from (its label `org.ovis.runner-tree`). When they differ, the launcher builds the image again from that tree (`git archive` from the mirror; a build is cut off after 30 minutes), and until an image of that tree is there no slot starts a runner: the slot logs why ("is being built", "is not built from the default branch's scripts/self-hosted-runner yet") and retries. The tree is published before anything else of a refresh, so no slot starts on an old image while the Bun cache refreshes; until GitHub has named the default branch's head (no answer within `--cache-wait`, or a mirror that cannot be refreshed before any answer), the runners start on the image there is; after that, never. A slot starts its container from the image id it checked, not from the tag, and checks the tree again after its registration token arrives. A runner already waiting for a job when the image is built again would keep the old image until it takes one, which for a slot reserved for main can be hours. So each refresh retires such a runner while it is idle (GitHub says it is not busy, and no `Runner.Worker` runs in it): it removes the runner's registration first. GitHub refuses that for a runner it has given a job (422, "is still running a job"), and a runner without a registration is given no job and ends its listener. The launcher never stops or kills it, nor any other runner container (see "Run"): a job handed to it just before runs to its end (the runner is `--ephemeral`). The slot waits for the container to end on its own and then starts the next one on the new image; if it still runs 30 minutes after the removal, the launcher says so once in its log. A runner GitHub keeps, or one that cannot be looked at, keeps its registration and takes jobs as before; the next refresh looks again. A runner that took a job runs it to the end and leaves, and its slot moves to the new image after it. A host started with `--no-cache` keeps the image it has; build it again with `--build`.

## Merge queue groups

A merge queue group holds every pull request queued ahead of its own, and its event names none of them, so `job-started.sh` cannot tell from the event alone whether a fork's change is in it. With the host caches on, the launcher reads the queue every 15 seconds (one GraphQL call: each entry's head commit and whether its pull request comes from another repository) and writes the head commits of the entries before the first one from another repository, under the time they were read, to `queue-heads` in the cache mount; one launcher of a repository on a host writes it, and the launcher waits for the first read as for the first cache refresh. The hook runs a `merge_group` job only when its group's head commit is in that list and the list is under a minute old; it waits up to a minute for one, then refuses. The launcher lists only the entries from the first position on without a gap. A launcher with `--no-cache` writes no list, so its runners refuse every merge queue job. `ci.yml` sends no merge queue run here ([When jobs come here](#when-jobs-come-here)); this holds for one that comes anyway.

## Build cache

`run.sh --build-cache DIR --build-cache-writer LOGIN` lets the first job of a run that runs `bun run build` build it and the others restore its `dist/` (`scripts/build-cache.ts`). Point DIR at RAM (`/dev/shm/ovis-build-cache`); `--build-cache-mb` (default 2048) bounds it. Under SELinux the launcher's `container_file_t` label lasts only until the next `restorecon`, so give the cache directory and the outboxes (`~/.local/state/ovis-ci-runner/build-outbox`) a `semanage fcontext` rule for it.

Jobs get the cache read-only. The launcher (`build-cache-promote.sh`) takes a job's build in only from a trusted run: a push to the default branch, or a pull request from this repository that `--build-cache-writer` opened and started (without the flag, pushes only). A build is filed under the run that built it, and only that run restores it.

The job's side comes with the checked-out commit and the launcher's is the installed copy ([When jobs come here](#when-jobs-come-here)): when they file entries in different places, every job builds and its log says so. Copy this directory again after such a change.

## When jobs come here

GitHub's machines come first. `ci-runner-route.sh` counts, once a run, the hosted jobs that run or wait; while they and this run's own 23 stay within 48 (GitHub's Team plan runs 60 at once, the other workflows' jobs among them), its Linux tests run there. Over that they come to the runners with the label `ovis-linux`, unless eight jobs already wait for one. A run whose jobs GitHub has not made or not all listed yet counts as 23. When the jobs cannot be read, or not within 40 seconds, or more than 60 runs are live, the count is unknown, not zero, and the run comes here. A fork's pull request never comes here, and neither does a merge queue run, whose group can hold one.

No run comes here unless a runner with both labels was seen online in the last five minutes, since a job waits a day for a runner that is not there. "Seen" is the repository variable `CI_RUNNERS_SEEN`: a systemd user timer on the maintainer PC runs `heartbeat.sh` with an admin `gh`. Without it everything stays on GitHub's machines.

```ini
# ~/.config/systemd/user/ovis-runner-heartbeat.service
[Service]
Type=oneshot
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/bin/bash %h/.local/share/ovis-ci-runner/heartbeat.sh

# ~/.config/systemd/user/ovis-runner-heartbeat.timer
[Timer]
OnBootSec=1min
OnUnitActiveSec=2min
[Install]
WantedBy=timers.target
```

```sh
gh variable set CI_HOSTED_LIMIT --repo ovis-sh/ovis --body 0     # every run but the merge queue's here: GitHub's queue is long
gh variable set CI_HOSTED_LIMIT --repo ovis-sh/ovis --body 999   # nothing here: these hosts are off
gh variable delete CI_HOSTED_LIMIT --repo ovis-sh/ovis           # back to 48
```

On the maintainer PC the launchers are systemd user units (`ovis-ci-runner`, `ovis-ci-runner-main`, `ovis-ci-runner-pr`) that run a copy of this directory in `~/.local/share/ovis-ci-runner`. A launcher first builds the image when main's `scripts/self-hosted-runner` changed since its last start. The online runners that take these jobs: `gh api --paginate 'repos/ovis-sh/ovis/actions/runners?per_page=100' --jq '.runners[] | select(.status == "online" and any(.labels[]; .name == "ovis-linux")) | .name'`.

A job already queued keeps the machine it asked for: cancel its run and re-run it.

The other jobs always run on GitHub's machines: the short ones that begin and end a run (Detect changes, Integration and browser, CI verdict), Native Windows install and Native macOS session identity, and Hook kill tests, which need Docker. So while GitHub takes no job at all, no run starts, whatever the limit.

After changing these files, copy the directory to `~/.local/share/ovis-ci-runner` again on every host, by rename (`rsync -a`), not in place. A change to `run.sh` also needs a restart of the unit, which cancels the jobs in flight: restart while the slots are idle.

The herdr-core live contract runs against the hc Ovis ships: its version and archive checksum in the Dockerfile must match the job in `ci.yml` (`scripts/hc-live-files.test.ts`).

## Per-host limits

`ci.yml` sets the self-hosted values for a 32-core PC. A host that can take more says so in an env file (`NAME=value` per line) that `run.sh --env-file FILE` hands to every runner container; `scripts/check.ts` lets these replace the workflow's values:

| Host variable | Replaces | Used by |
| --- | --- | --- |
| `CHECK_HOST_MAX_RUNS` | `CHECK_MAX_RUNS` (1 to 12) | herdr-backed lanes of every runner of the host |
| `CHECK_HOST_TEST_SHARDS` | `HERDR_TEST_SHARDS` | Integration tests |
| `CHECK_HOST_BROWSER_WORKERS` | nothing any more | accepted, so that a host's file that still has it stays valid |
| `CHECK_HOST_UNIT_WORKERS` | `UNIT_TEST_WORKERS` | Fast checks |

- Every runner of a host must read the same file, since they share the slots. Keep it outside this directory (`~/.config/ovis-ci-runner/host.env`), so copying the directory again leaves it alone.
- The launcher refuses any line but a comment, a blank or `CHECK_HOST_<name>=<number>` (a bare `NAME` line would copy that variable, `GH_TOKEN` say, from the launcher into every job). Write the number unquoted.
- Keep `CHECK_HOST_TEST_SHARDS` at 9 or less: check.ts sizes the herdr socket paths for nine shards.

`run.sh --cpuset-cpus LIST` (`0-95`, say) keeps every container on those CPUs. `run.sh --cgroup-parent SLICE` starts every container under that cgroup, with docker's systemd cgroup driver on cgroup v2 a slice such as `ovis-ci.slice` under `ovis.slice`. Give the top-level slice a low CPU weight (`/etc/systemd/system/ovis.slice` with `[Slice]` and `CPUWeight=20`, then `systemctl daemon-reload`), and the jobs yield to the PC's own sessions.

## Offering a runner only when there is room

`run.sh --offer-when-room` makes a slot wait to register its runner until no other runner of this host in the same pool is idle, nothing started in the last 30 s, and CPU and memory pressure are under the host's thresholds. Slots under `--reserved` skip the gate. `--count` is still the hard maximum, and it still has to fit `CHECK_HOST_MAX_RUNS`. The thresholds go in the host's env file, percent of `/proc/pressure/cpu` and `/proc/pressure/memory` "some avg10"; leave one out and it does not apply:

```sh
CHECK_HOST_OFFER_CPU_PSI=25
CHECK_HOST_OFFER_MEMORY_PSI=10
```

## Security model

This is a public repository, and a fork PR's run uses the fork's workflow files, so it can choose `runs-on` itself. The runner enforces the boundary:

- `job-started.sh` runs before every job (`ACTIONS_RUNNER_HOOK_JOB_STARTED`, set in the image, outside the workflow's control) and refuses any job whose event names another head repository, or a `pull_request*` or `workflow_run` event that names none. It fails closed: any exit before it explicitly allows the job, its own errors included, refuses.
- A refusal SIGKILLs the job's `Runner.Worker` (a failing hook alone still lets `always()` and `failure()` steps run), and only once the hook proves its parent is that worker; otherwise it kills nothing and blocks in its step. The refusal is also in the container's output (`journalctl --user -u ovis-ci-runner`). Open limits: a worker pid reused just before the kill, and a process between the worker and the hook.
- A blocked refusal points at the runner itself: look at it before its next job. Do not end a blocked hook yourself (its end would run the job's `always()` and `failure()` steps). Cancel the job; the runner then ends the worker, and the hook ends by itself.
- Fork PR runs need maintainer approval (repository setting: all outside collaborators); never approve one that changes `runs-on`.
- Containers are ephemeral (`--ephemeral`, `--rm`), unprivileged (`--cap-drop ALL`, `no-new-privileges`, no `--privileged`), with no host mount but the read-only caches, no Docker socket and no sudo. The registration token reaches the container on stdin, never through its environment.
- Never run these runners on a docker daemon with `"iptables": false`: docker's own packet filter rules are what keep the slots' networks apart.

CI runs the hook's refusals and kill in the check "Hook kill tests (container)" (ci.yml's `hook-kill-tests` job, which CI verdict needs); elsewhere those tests skip. A person runs them the same way: `docker build -t <image> -f scripts/self-hosted-runner/hook-test.Dockerfile scripts/self-hosted-runner`, then `bun install --frozen-lockfile --ignore-scripts` in a checkout, then `bash scripts/self-hosted-runner/hook-test-container.sh <image> <checkout> <empty directory>`.

A job can fill or hold the check slot files (and the build cache's locks volume), which makes other jobs' lanes wait or fail while it runs. The host caches and the build cache are read-only to jobs and written only by the launcher.

Anyone who holds a runner registration token can register a runner under any label and take the jobs that ask for it, with the run's token. So `scripts/privileged-jobs-workflow.test.ts` holds the workflows to one rule set: a privileged job (a write permission, an environment, or a secret it references) names a listed hosted label literally, uses only reviewed actions at exact references, and restores no Actions cache; a run whose privileged job takes an artifact, and every Pages run, is GitHub-hosted and cacheless as a whole. The test sees a secret only by its reference and reads labels, actions and their inputs, not shell commands. That a job asking only for a hosted label never reaches a self-registered runner carrying it is observed on `ubuntu-24.04`, not documented by GitHub.
