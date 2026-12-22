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
2. Move the checkout's pins to the new release: setup-ci's default and each workflow's `bun-version`, `packageManager` in `package.json`, the `- Bun X.Y.Z` line of `CONTRIBUTING.md` (`scripts/guards/toolchain.guard.ts` checks these agree), `@types/bun` when the major.minor moves, the desktop app's `apps/desktop/scripts/runtimes.ts` and `THIRD_PARTY_NOTICES.md`, `install.ps1` with the version `scripts/windows-install.test.ps1` expects, and `hook-test.Dockerfile`. `BUN_VERSION` stays the old release.
3. Make the new release `BUN_VERSION` (and `BUN_SHA256`) and drop it and the old one from `BUN_MORE_VERSIONS` only once no queued or running job, open pull request, supported release tag or main soak run from the last 30 days asks for the old release or predates this selector. A full re-run within GitHub's 30-day window checks out the run's own revision, as under [Playwright bump](#playwright-bump).

Every line must print the new version (on a VM, the same with `sudo -n docker` for `docker`, and in the first line the image of the generation the next listener starts from, `herdr-ci-runner:gen-$(cat ~/.ovis-ci/generation)`, for `herdr-ci-runner:local`):

```sh
v=1.4.5 # the new release
docker run --rm --entrypoint "/opt/bun/$v/bun" herdr-ci-runner:local --version | sed 's/$/ (image)/'
for c in $(docker ps -q); do
  name=$(docker inspect -f '{{.Name}}' "$c")
  case "$name" in
    /herdr-ci-*-check-slots | /herdr-ci-*-cache) continue ;; # run.sh's keepers, which take no job
    /herdr-ci-* | /ovis-vm-job) ;;                           # a runner, or a VM's job container
    *) continue ;;                                           # anything else, such as a dori heavy box
  esac
  echo "$name: $(docker exec "$c" "/opt/bun/$v/bun" --version 2>&1)"
done
```

### Playwright bump

Self-hosted jobs never download a browser (`scripts/ci-chromium.sh`), so a job whose lockfile names a playwright-core its runner's image lacks fails. The image installs the Chromium of every version in `PLAYWRIGHT_VERSIONS`. A bump goes in three merges, and the lockfile moves only once every runner that takes browser jobs runs an image with the new Chromium:

1. Add the new version to `PLAYWRIGHT_VERSIONS` and merge it.
2. Update every runner image, then run the check below on every host. Only when it passes everywhere, bump playwright-core in `package.json` and `bun.lock`.
3. Drop the old version from `PLAYWRIGHT_VERSIONS` and update the images again only when no queued or running job still uses the old lockfile (merge queue groups and pull requests built before the bump included: re-run or update those first), no supported release tag's lockfile uses it, and no main soak run from the last 30 days used it.

A supported tag counts because a manual CI dispatch from that tag runs browser jobs on these runners. A recent main soak counts because a full re-run within GitHub's 30-day re-run window uses its original lockfile, which may name a version no release tag uses. For example, chromium-1243 (playwright 1.63.0, used by v0.5.16) can go once v0.5.16 is no longer a supported line (after 0.5.17 plus one release) and main's last soak on 1.63.0 is more than 30 days old (main moved to 1.65.2 on 2026-12-11, so not before 2027-01-10).

Which runners update their image by themselves:

- `run.sh` launchers with the host caches on (the PC's, hosthatch, old-desktop) build the image of the default branch's `scripts/self-hosted-runner` within about a minute of the merge, and start no new runner until it is built ([The runner image follows the default branch](#the-runner-image-follows-the-default-branch)). A launcher with `--no-cache` does not: `--build` builds from the launcher's own copy of this directory (`~/.local/share/ovis-ci-runner` on the PC), so copy main's `scripts/self-hosted-runner` there first, then restart it with `--build`.
- Cloud VM runners (`vm-runner.sh supervise`) do too, from public main read without credentials: `git ls-remote` names main's commit, and everything after comes from exactly that commit, fetched by its id (only its trees when main moved, its files for a build). Before each listener starts, and once a minute in the background while one waits for a job, the supervisor compares the tree of main's `scripts/self-hosted-runner` with `~/.ovis-ci/generation` (the tree of the last update whose every part was built) and its runner image's `org.ovis.runner-tree` label, and main's `vm-runner.sh` with `~/vm-runner.sh`. Only a main commit whose `CI verdict` passed is applied, so step 1's merge reaches a VM once its CI is green, and `~/.ovis-runner-pin` can hold the VMs on one commit ([Cloud VM runners](#cloud-vm-runners)). When one differs and no job holds the VM (no `~/.ovis-ci/busy`, no job named in the listener's output), it takes the `dori heavy` slot for the update (none runs meanwhile) and first replaces `~/vm-runner.sh` with main's copy (by rename) and runs that copy. Then it builds the parts of a new generation, whose id is the tree and the build's time (`<tree>-<unix time in ns>`, new for every build, a forced one or `setup` included, so no build ever writes into a generation a listener may use), each under its own name: the image `herdr-ci-runner:gen-<id>` labelled with the tree, and on a CI-only VM `ovis-hook-test:gen-<id>` and the proxy and bun in `/opt/ovis-hook-proxy/gen-<id>`. Once every part is built, `~/.ovis-ci/generation` is renamed into place, and `herdr-ci-runner:local` names that image too (for `register` and the checks below; no listener starts from it). Each listener starts from the generation the file names when it starts, read once, with every part pinned by image id, so it never mixes two. Older generations go when the next listener starts, each only once the daemon lists no container (running, created or stopped) of its images, by image id, and no process runs from its proxy directory; one that cannot be checked stays. A listener starts only once the daemon confirms the last job container stopped or gone, and the daemon calls made under the refresh lock (`docker wait`, `docker create`) have time limits, after which the lock is let go and the attempt is logged. A listener already waiting is never stopped: it keeps its generation for its one job. When an update fails, the previous complete generation keeps serving and that tree is tried again after 30 minutes. A supervisor whose file was replaced (by its own refresh or by hand) runs the new copy before its next listener: it compares the file with the code it runs (the file Bash opened; a supervisor that cannot read it does not start) and starts the listener under the same lock a refresh takes. Each step goes to `~/.ovis-ci/runner.log`. To check now instead of within the minute: `~/vm-runner.sh refresh`; `~/vm-runner.sh refresh force` rebuilds even an image of main's tree. A VM whose `vm-runner.sh` predates this needs `~/vm-runner.sh setup` once with main's copy, and the restart of its supervisor (`~/vm-runner.sh stop && ~/vm-runner.sh ensure`, when `~/.ovis-ci/busy` is absent).

On a VM a runner that is already listening for a job keeps the container, and so the image, it started with, until it takes a job and ends. Replace one that holds no job when `~/.ovis-ci/busy` is absent: `~/vm-runner.sh stop && ~/vm-runner.sh ensure`; a job handed to it in the moment between fails and needs a re-run. A `run.sh` host with the host caches replaces its idle runners itself ("The runner image follows the default branch").

The check covers, on every host that takes browser jobs (each `run.sh` host, with every launcher on it, `run-pr.sh` included, and each VM in `ovis-vm-runners.service`'s list), both what the next runner starts from and what already waits:

- the image: `herdr-ci-runner:local` (`IMAGE` in `run.sh`) is what a launcher starts its next runner from, even while it has no runner container at all. A launcher that uses another tag is checked by that tag. On a VM it is `herdr-ci-runner:gen-$(cat ~/.ovis-ci/generation)`, which `herdr-ci-runner:local` names too once a generation is complete.
- every running container that carries `/opt/playwright-browsers`, whatever launcher named it. A host with no such container passes this part.

Every line must show the new `chromium-<revision>` (the `browsers.json` of the new playwright-core names it), and the old one until step 3:

```sh
# on a run.sh host; on a VM, the same with `sudo -n docker` for `docker` and, in the first line, the image of the
# generation the next listener starts from, herdr-ci-runner:gen-$(cat ~/.ovis-ci/generation), for herdr-ci-runner:local
docker run --rm --entrypoint ls herdr-ci-runner:local /opt/playwright-browsers | tr '\n' ' '; echo ' (image)'
for c in $(docker ps -q); do
  b=$(docker exec "$c" ls /opt/playwright-browsers 2>/dev/null) && echo "$(docker inspect -f '{{.Name}}' "$c"): $(echo $b)"
done
```

On a host with the caches on, the image's tree must also be main's: `docker image inspect -f '{{index .Config.Labels "org.ovis.runner-tree"}}' herdr-ci-runner:local` equals `git rev-parse origin/main:scripts/self-hosted-runner` after a fetch. A VM's image (built by `vm-runner.sh setup` or its refresh) carries the label too. Images built with `--build` carry none; for those the browser list is the check.

### Runner version

Runners register with `--disableupdate`, so `RUNNER_VERSION` in the Dockerfile sets the actions/runner version. GitHub stops sending jobs to a runner more than 30 days behind a release, so when actions/runner releases, raise `RUNNER_VERSION` and `RUNNER_SHA256` (the `linux-x64` SHA in the release notes), then rebuild with `--build`.

## Host caches

The launcher keeps a bare git mirror and Bun's install cache for the default branch's lockfile in `<--cache-dir>/OWNER/NAME` (default `~/.cache/ovis-ci-runner/OWNER/NAME`), mounted read-only at `/cache` in every runner container. A cache it cannot refresh only means more downloads; the journal says `[cache] ...`. The first runners wait for the first refresh up to `--cache-wait` seconds (default 120). `--no-cache` turns both off.

## The runner image follows the default branch

With the host caches on, every cache refresh (once a minute) compares the tree of the default branch's `scripts/self-hosted-runner` with the one the image `herdr-ci-runner:local` was built from (its label `org.ovis.runner-tree`). When they differ, the launcher builds the image again from that tree (`git archive` from the mirror; a build is cut off after 30 minutes), and until an image of that tree is there no slot starts a runner: the slot logs why ("is being built", "is not built from the default branch's scripts/self-hosted-runner yet") and retries. The tree is published before anything else of a refresh, so no slot starts on an old image while the Bun cache refreshes; until GitHub has named the default branch's head (no answer within `--cache-wait`, or a mirror that cannot be refreshed before any answer), the runners start on the image there is; after that, never. A slot starts its container from the image id it checked, not from the tag, and checks the tree again after its registration token arrives. A runner already waiting for a job when the image is built again would keep the old image until it takes one, which for a slot reserved for main can be hours. So each refresh retires such a runner while it is idle (GitHub says it is not busy, and no `Runner.Worker` runs in it): it removes the runner's registration first. GitHub refuses that for a runner it has given a job (422, "is still running a job"), and a runner without a registration is given no job and ends its listener. The launcher never stops or kills it, nor any other runner container (see "Run"): a job handed to it just before runs to its end (the runner is `--ephemeral`). The slot waits for the container to end on its own and then starts the next one on the new image; if it still runs 30 minutes after the removal, the launcher says so once in its log. A runner GitHub keeps, or one that cannot be looked at, keeps its registration and takes jobs as before; the next refresh looks again. A runner that took a job runs it to the end and leaves, and its slot moves to the new image after it. A host started with `--no-cache` keeps the image it has; build it again with `--build`.

## Merge queue groups

A merge queue group holds every pull request queued ahead of its own, and its event names none of them, so `job-started.sh` cannot tell from the event alone whether a fork's change is in it. With the host caches on, the launcher reads the queue every 15 seconds (one GraphQL call: each entry's head commit and whether its pull request comes from another repository) and writes the head commits of the entries before the first one from another repository, under the time they were read, to `queue-heads` in the cache mount; one launcher of a repository on a host writes it, and the launcher waits for the first read as for the first cache refresh. The hook runs a `merge_group` job only when its group's head commit is in that list and the list is under a minute old; it waits up to a minute for one, then refuses. winvm's launcher copies the maintainer PC's list into the VM every 15 seconds while its runner listens, and `winvm-job-started.ps1` applies the same rule. The launcher lists only the entries from the first position on without a gap. The cloud VMs, which have no token to read the queue with, rely on `pr-merge` refusing a pull request from a fork (ovis-sh/ovis#5998): `vm-runner.sh` says so in a policy file it mounts read-only at `/etc/ovis-runner/merge-queue-guard`, and the hook skips the list only there; a missing list is never taken for that.

## Build cache

`run.sh --build-cache DIR --build-cache-writer LOGIN` lets the first job of a run that runs `bun run build` build it and the others restore its `dist/` (`scripts/build-cache.ts`). Point DIR at RAM (`/dev/shm/ovis-build-cache`); `--build-cache-mb` (default 2048) bounds it. Under SELinux the launcher's `container_file_t` label lasts only until the next `restorecon`, so give the cache directory and the outboxes (`~/.local/state/ovis-ci-runner/build-outbox`) a `semanage fcontext` rule for it.

Jobs get the cache read-only. The launcher (`build-cache-promote.sh`) takes a job's build in only from a trusted run: a push to the default branch, or a pull request from this repository that `--build-cache-writer` opened and started (without the flag, pushes only). A build is filed under the run that built it, and only that run restores it.

The job's side comes with the checked-out commit and the launcher's is the installed copy ([Routing jobs to it](#routing-jobs-to-it)): when they file entries in different places, every job builds and its log says so. Copy this directory again after such a change.

## Routing jobs to it

A same-repository pull request's or merge queue run's jobs go to GitHub's machines first, while at most 45 hosted jobs would run or wait there with this run's own 21 (GitHub's Team plan runs 60 at once, the other workflows' jobs among them). A run over that takes these runners by the rules below, unless eight jobs already wait for `ovis-linux`: then it goes to GitHub anyway. A run whose jobs GitHub has not made or not all listed yet counts as 21. When the jobs cannot be read at all, the count is unknown, not zero: the run takes these runners (`ovis-linux`, or `self-hosted-ovis` without `CI_LINUX_COMMON_LABELS`), and GitHub's only when none of these is known to be up. A fork's pull request never comes here.

```sh
gh variable set CI_HOSTED_LIMIT --body 55   # another limit
gh variable set CI_HOSTED_LIMIT --body 0    # rule off: our runners first, as below
gh variable delete CI_HOSTED_LIMIT          # back to 45
```

The rules for our runners: `ci.yml`'s Linux jobs of pushes and same-repository pull requests go to `["self-hosted","self-hosted-ovis"]` by default (a pull request's go GitHub-hosted once that queue is long; `scripts/ci-runner-route.sh`). Detect changes runs on the same label unless `CI_LIGHT_LABELS` names others, so with every runner gone set `CI_SELF_HOSTED_LABELS` to `"ubuntu-24.04"`, and `CI_LIGHT_LABELS` too when it holds labels. A manual run overrides the variable with the `self_hosted_labels` input.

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

The herdr-core live contract runs once against the hc Ovis ships. Its version and archive checksum in the Dockerfile must match the job in `ci.yml` (`scripts/hc-live-files.test.ts`). `gh variable set CI_HC_LIVE_LABELS --body '["self-hosted","self-hosted-ovis"]'` moves it to the pool (a fork's run stays hosted); `gh variable delete CI_HC_LIVE_LABELS` returns it. Without that variable, `CI_VM_FIRST` ([Cloud VM runners](#cloud-vm-runners)) can send it to a free VM.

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
| `CHECK_HOST_MAX_RUNS` | `CHECK_MAX_RUNS` (1 to 12) | herdr-backed lanes of every runner of the host |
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
vm-runner.sh refresh                                # between jobs: update now for the next listener if main moved
```

A refresh applies only a main commit whose CI passed. Before it builds the commit `git ls-remote` named, it reads that commit's verdict from the public API, without credentials, in two calls: ci.yml's push runs on main for that sha (`actions/workflows/ci.yml/runs?head_sha=<sha>&event=push&branch=main&per_page=100`), then the `CI verdict` check runs of the newest run's check suite (`check-suites/<id>/check-runs?check_name=CI%20verdict&filter=latest&per_page=100`). Every check run must come from GitHub Actions (app `github-actions`, id 15368), from that suite and that commit. It builds only when the push run itself, as its latest attempt stands, and every one of its verdicts (at least one) have status `completed` and conclusion `success` exactly. A pending verdict (no run yet, or a run, re-run or verdict still going), a failed one (a cancelled or superseded run, or a run that ended without a verdict, included), and an unreadable answer all keep the current generation. Unreadable covers an error or rate-limit answer, and JSON that's malformed, missing a field, holding a status the script doesn't know (an empty one included), about another workflow, event, branch, commit, app or suite, or longer than one page. `runner.log` says why once, and a later check asks again. The answer is cached in `~/.ovis-ci/main-verdict`: a pass for good, anything else for ten minutes. That's two calls per main commit and at most 12 an hour while one waits, out of the 60 an address gets without a token. The VM keeps its generation until a newer main commit passes; it doesn't search back for an older green one. A pass is read once: a commit that passed and is then re-run is still applied. `setup` is the exception. It builds main as it is, without asking for a verdict or reading the pin, so check the revision yourself when a new VM must start green.

Every generation a VM builds gets a line in `~/.ovis-ci/applied.tsv` (the UTC time, the commit, its `scripts/self-hosted-runner` tree and the generation id, tab separated) before `~/.ovis-ci/generation` names it. When that line can't be written, the generation isn't put in place.

To hold a VM on one commit, write its full 40-character sha to `~/.ovis-runner-pin`, with at most one newline after it. Refreshes then build exactly that commit when the current generation isn't it, ignore main, and don't ask for a verdict. The pin is read before anything can replace the script. A pinned commit's own `vm-runner.sh` is swapped in only when it follows the pin (it carries the line `# ovis-runner-pin-aware`). An older copy stays out: the current script keeps running and builds the rest of that commit. Any other pin file pauses every refresh, and `runner.log` says so once. That includes an empty or unreadable file, a second line, spaces, a carriage return, and anything that isn't 40 lowercase hex digits. Remove the file to resume following main's green commits. A pin runs that commit's code as the VM user, who has passwordless sudo, so only someone who could deploy to the VM should write it.

The maintainer PC keeps them going and writes their heartbeat every minute:

```ini
# ~/.config/systemd/user/ovis-vm-runners.service (ovis-vm-runners.timer: OnBootSec=1min, OnUnitActiveSec=1min)
[Service]
Type=oneshot
ExecStart=/bin/bash -c 'for h in pen-cc-01 pen-cc-02 pen-cc-03 pen-cc-04 pen-cc-05 pen-cc-06 pen-cc-07 pen-cc-08 pen-cc-09 pen-cc-10; do timeout 60 ssh -o BatchMode=yes -o ConnectTimeout=15 "$h" "~/vm-runner.sh ensure" >/dev/null 2>&1 & done; wait; true'
ExecStart=/usr/bin/env RUST_RUNNER_LABEL=ovis-vm HEARTBEAT_VARIABLE=CI_VM_RUNNER_SEEN COUNT_VARIABLE=CI_VM_RUNNERS /bin/bash %h/.local/share/ovis-ci-runner/rust-heartbeat.sh
```

VMs kept for CI jobs alone (no `dori heavy` run goes there) carry `ovis-vm-ci` instead of `ovis-vm` (register them with `vm-runner.sh register vm-NAME ovis-vm-ci,ovis-linux`: `--replace` sets the whole label list, so the common label below goes in the same command, or move a runner with `gh api -X PUT repos/ovis-sh/ovis/actions/runners/ID/labels -f 'labels[]=ovis-vm-ci'`). The heartbeat counts both kinds and adds their idle CI-only runners as a fourth count to `CI_VM_RUNNERS`; with `gh variable set CI_VM_CI_LABELS --body '["self-hosted","ovis-vm-ci"]'` a merge queue run's batches of VM jobs go to them whenever they can take them, no pull request's browser or live contract batch goes there, and every other batch goes to the shared VMs under the usual reserve. Each kind closes on its own queue. To stop routing browser and live contract batches to the VMs, delete `CI_VM_LABELS` as well as `CI_VM_FIRST` (light jobs follow `CI_LIGHT_LABELS`): with `CI_VM_FIRST` alone gone, the busy-pool rule still sends browser jobs to `ovis-vm` on a heartbeat the CI-only runners keep fresh. Set `CI_LIGHT_LABELS` to the CI-only label too, so the light jobs do not wait behind the lanes on the shared VMs; a run's own light job there ends before its batches start, so the route counts that runner as free.

The Linux runners' common label `ovis-linux` is on the CI-only VMs and on every non-VM pool runner (the PC's `run.sh` and `run-pr.sh` slots, hosthatch, old-desktop: add it to their `--labels`; a CI-only VM registers with it, `ovis-vm-ci,ovis-linux`, or gets it with `gh api -X POST repos/ovis-sh/ovis/actions/runners/ID/labels -f 'labels[]=ovis-linux'`), not on the shared VMs, whose lanes' reserve the route keeps. Set `CI_LINUX_COMMON_LABELS` to `["self-hosted","ovis-linux"]` to use this pool for same-repository pull requests and merge queue runs that opt in. The browser jobs and herdr-core live contract take the preferred VMs when they fit. Otherwise they share the pool with Fast checks and Integration tests.

When at least eight jobs have waited two minutes for `ovis-linux`, `ci-runner-route.sh` sends Fast checks and browser shards 1 through 4 of 9 to GitHub's standard `ubuntu-24.04` runners. The other five shards, UI suites and integration tests stay on the pool. This split applies only when the browser jobs would use the common pool. The route keeps them there if it cannot read the queue or an `ubuntu-24.04` job has also waited two minutes. The weekly CI report groups browser runs by the number of shards that used GitHub-hosted runners.

Forks, Docker, macOS and Windows jobs keep their own routes. `gh variable delete CI_LINUX_COMMON_LABELS` restores the default routing rules.

A CI-only VM (`~/ovis-remote/ci-only`) also gives ci.yml's Hook kill tests job a Docker API of its own: `hook-docker-proxy.ts`, which `vm-runner.sh` starts as root for each job and ends with it (its pid in `/run/ovis-hook-docker/proxy.pid`). It answers only the calls `hook-test-container.sh` makes for its one container and writes every request it sends to the daemon itself, from a fixed config: no network, every capability dropped, no-new-privileges, memory, CPU and process limits, binds of `/var/lib/ovis-hookjob/src` read-only and `/var/lib/ovis-hookjob/out` only, and the image of the listener's generation (`ovis-hook-test:gen-<id>`), by id, that `setup` or a refresh built from main's `hook-test.Dockerfile` (the job asks for it as `ovis-hook-test:vm`); only the container's command comes from the job, and the job builds nothing. Every other call is 403, so a job never reaches the daemon, which would be root on the VM, around its firewall. The container's root is read-only; it writes only to size-capped memory (its home and /tmp) and to out. The job sees the socket as `HOOK_DOCKER_HOST`, the job directory at the same path as `HOOK_JOB_DIR` and the VM's docker CLI read-only. The job directory is a 4 GiB filesystem of its own (a loop file, at most 400,000 files, nosuid, nodev, noexec), root's with its two folders the job user's, made before and removed after every job. A VM whose proxy cannot start, or whose last job's proxy, container or filesystem could not be removed, takes no job.

With `gh variable set CI_HOOK_VM_LABELS --body '["self-hosted","ovis-vm-ci"]'` a same-repository pull request's or an opted-in merge queue run's Hook kill tests take a CI-only VM when one is free, counted before the run's browser and live contract jobs, which any Linux runner may take (`scripts/ci-runner-route.sh`'s `hook=`); the job then builds nothing, copies its checkout into `HOOK_JOB_DIR/src` and runs `hook-test-container.sh` against `HOOK_DOCKER_HOST` with `HOOK_IMAGE`. Otherwise, and always for a fork's pull request, it stays GitHub-hosted. Deleting the variable is the way back.

The same VMs serve `dori heavy`, taking turns: while a heavy run holds the flock `~/ovis-remote/locks/slot.1` the supervisor offers no runner, and while a job runs it keeps `~/.ovis-ci/busy`, which the heavy pool's probe skips.

- **A job can read its runner's credential** (registration is not ephemeral) and could register a look-alike runner. Remove the runner (`gh api -X DELETE repos/ovis-sh/ovis/actions/runners/ID`) when the VM goes, and re-register to rotate the credential, with the same labels it had (a CI-only VM `ovis-vm-ci,ovis-linux`).
- The firewall is not optional: such VMs listen on every address (an unauthenticated Docker API on 2375 among them). `vm-runner.sh` drops all traffic from the job containers to the VM and to private and link-local ranges.
- Fork PRs never run here (`job-started.sh`).
- `gh variable set CI_VM_LABELS --body '["self-hosted","ovis-vm"]'` sends a same-repository pull request's browser jobs to the VMs while the shared pool is busy and `CI_VM_RUNNER_SEEN` is fresh. Fast checks and Integration tests stay off them: the VMs' kernel lacks `CONFIG_UNIX_DIAG`, which their Codex app server cases need. `gh variable delete CI_VM_LABELS` stops it.
- With `CI_VM_LABELS` set, `gh variable set CI_VM_FIRST --body true` sends those browser jobs and herdr-core live contract to the VMs whenever enough free runners (`CI_VM_RUNNERS`) leave two for `dori heavy`; the rest go GitHub-hosted. `gh variable delete CI_VM_FIRST` turns it off. A merge queue run's batches go to the CI-only VMs (`CI_VM_CI_LABELS`, below) first.
- `gh variable set CI_OVERFLOW_SELF_HOSTED_LABELS --body '["self-hosted","self-hosted-ovis-p620"]'` adds a last self-hosted tier before GitHub-hosted: the browser jobs `CI_VM_FIRST` cannot place and herdr-core live contract, when neither the fastest machines nor the VMs take it, go to runners with that label while none of its jobs has waited two minutes. It must not be the pool's own labels (the live contract never takes the shared pool). `gh variable delete CI_OVERFLOW_SELF_HOSTED_LABELS` sends them GitHub-hosted again.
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

CI runs the hook's refusals and kill in the check "Hook kill tests (container)" (ci.yml's `hook-kill-tests` job, which CI verdict needs); elsewhere those tests skip. A person runs them the same way: `docker build -t <image> -f scripts/self-hosted-runner/hook-test.Dockerfile scripts/self-hosted-runner`, then `bun install --frozen-lockfile --ignore-scripts` in a checkout, then `bash scripts/self-hosted-runner/hook-test-container.sh <image> <checkout> <empty directory>`.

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
