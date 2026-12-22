#!/usr/bin/env bash
# A same-repository pull request goes to the self-hosted runners unless jobs already wait for them:
# the workflow token cannot list runners, so the Actions API's queued and running jobs stand in.
# A fork pull request always gets the GitHub-hosted image: its code must never reach the
# self-hosted runner. This script runs from the checked-out revision, which a fork pull request
# controls; the runner itself refuses fork code (scripts/self-hosted-runner/job-started.sh).
# The Rust PTY host job has runners of its own (rust=, route_rust below).
set -euo pipefail

hosted='"ubuntu-24.04"'
default_labels='["self-hosted","self-hosted-ovis"]'
event="${EVENT_NAME:-}"
# A merge queue's run (merge_group) tests a pull request a maintainer queued, on top of main and the ones ahead of it:
# this repository's code by the runner's own rule (scripts/self-hosted-runner/job-started.sh). Its Linux jobs stay
# GitHub-hosted like any other event's unless the repository variable CI_QUEUE_SELF_HOSTED is exactly "true" (an
# opt-in: unset or anything else is the hosted image, and deleting it is the way back): then they take a
# same-repository pull request's route (route_pull_request), the pool while its queue is short, and Fast checks and
# Integration tests its preferred labels (prefer), and its Rust PTY host the Rust runners by a pull request's rule
# (route_rust). Its Native Windows install has an opt-in of its own (CI_QUEUE_WINVM, below), and
# CI_LINUX_SELF_HOSTED_LABELS does not move it.
queue_pool=false
if [[ "$event" == merge_group && "${QUEUE_SELF_HOSTED:-}" == true ]]; then queue_pool=true; fi
requested="${REQUESTED_LABELS:-}"
configured="${CONFIGURED_LABELS:-}"
configured_from=CI_SELF_HOSTED_LABELS
if [[ ("$event" == pull_request || ("$event" == push && "${REF:-}" == refs/heads/*)) && -n "${LINUX_LABELS:-}" && -n "${LINUX_LABELS//[[:space:]]/}" ]]; then
  configured=$LINUX_LABELS
  configured_from=CI_LINUX_SELF_HOSTED_LABELS
fi
main_configured="${MAIN_LABELS:-}"
# a part takes about 8 min on our runners and 12.5 on a hosted one, so up to about 4 min of waiting still wins
queue_limit=240
offline_wait=60
live_job=3600
# GitHub ends a hosted job after six hours (the default timeout-minutes, 360), and drops a queued job after a day
hosted_job=21600
# The Rust PTY host job asks for a label only the runners whose image has the Rust toolchain carry (one slot each
# on the hosts that run them, scripts/self-hosted-runner/README.md "Routing jobs to it"). It takes about a minute on
# either side, and GitHub's hosted queue holds it for seconds: once one has waited a minute for those runners (busy),
# the next run's goes hosted. The workflow token cannot list runners, so whether one is online at all comes from the
# repository variable CI_RUST_RUNNER_SEEN: the epoch seconds at which scripts/self-hosted-runner/rust-heartbeat.sh,
# run every minute with an admin token, last saw one online. Unset, not a number or older than rust_seen_limit sends
# the job hosted before it queues, so a run never waits for runners that are all gone.
rust_label=self-hosted-ovis-rust
rust_labels="[\"self-hosted\",\"$rust_label\"]"
rust_queue_limit=60
rust_seen_limit=300
# a heartbeat this far ahead of the route's clock is not believed (the two clocks differ by seconds)
rust_seen_ahead=120
# Fast checks and Integration tests may prefer the fastest machine's own label (CI_FAST_SELF_HOSTED_LABELS,
# CI_INTEGRATION_SELF_HOSTED_LABELS; "prefer" below): they take about half as long there, so a wait of up to two minutes
# for it still wins, and a longer one sends them to the Linux jobs' runners.
prefer_queue_limit=120
# The cloud VM runners (CI_VM_LABELS, scripts/self-hosted-runner/vm-runner.sh) take a same-repository pull request's
# Linux jobs while the shared pool is busy: one of its jobs has waited vm_after, or vm_busy of its jobs run (about one
# run's herdr-backed jobs, what the pool's host takes at once). Only while their heartbeat CI_VM_RUNNER_SEEN (written
# like CI_RUST_RUNNER_SEEN) is fresh and none of their jobs has waited vm_queue_limit; otherwise the pool's own rule.
vm_after=60
vm_busy=6
vm_queue_limit=120
# With the repository variable CI_VM_FIRST exactly "true" (an opt-in: unset or anything else keeps the rule above, and
# deleting it is the way back) the VMs come first instead: a same-repository pull request's or an opted-in merge queue
# run's browser jobs (vm_run_jobs of them: ui-regression and six parts) go there whenever that many VM runners can take
# them now and vm_reserve more stay free, busy pool or not, and herdr-core live contract (hc=) goes there instead of
# GitHub-hosted when one more job fits. The free runners come from the heartbeat CI_VM_RUNNERS (vm_free_runners below): a
# VM a lane's remote check holds offers no runner, and a job sent to more VMs than are listening is never taken (seen
# 2026-12-06: six parts and the live contract for five free runners). vm_reserve keeps VMs free for the lanes' remote
# checks (dori heavy takes a VM whose runner has no job, and waits while none has). VMs no lane uses carry a label of
# their own instead of ovis-vm (CI_VM_CI_LABELS, ["self-hosted","ovis-vm-ci"]): a merge queue run's batches go there
# whenever their free runners take them, where no pull request's batch goes; any other batch takes the shared VMs under
# the reserve. Each kind is ready on its own jobs' queue. Browser jobs that
# do not go there (too few free runners, or the VMs not ready: no heartbeat, a long queue, none running) go
# GitHub-hosted, never to the pool: they take as long there (about 480 s a part), and the pool's host is the
# maintainer's PC, which keeps Fast checks and Integration tests.
vm_first=false
if [[ "${VM_FIRST:-}" == true ]]; then vm_first=true; fi
vm_run_jobs=7
vm_reserve=2

# One label list the self-hosted runners can take, compacted, or nothing.
label_list() {
  jq -sce 'if length == 1 and (.[0] | type == "array" and length > 0 and all(.[]; type == "string") and any(.[]; . == "self-hosted")) then .[0] else error("invalid") end' <<<"$1" 2>/dev/null
}
# the preferred label lists the jobs read counts: [] when unset, not a label list or the pool's own labels
fast_prefer=$(label_list "${FAST_LABELS:-}") && [[ "$fast_prefer" != "$default_labels" ]] || fast_prefer='[]'
integration_prefer=$(label_list "${INTEGRATION_LABELS:-}") && [[ "$integration_prefer" != "$default_labels" ]] || integration_prefer='[]'
vm_labels=$(label_list "${VM_LABELS:-}") && [[ "$vm_labels" != "$default_labels" ]] || vm_labels='[]'
# the CI-only VMs' labels: ["self-hosted","ovis-vm-ci"] exactly (in any case or order), else []: ovis-vm-ci is the one
# label rust-heartbeat.sh counts them by, so the runners counted and the runners a batch asks for are the same
if jq -se 'length == 1 and (.[0] | type == "array" and length == 2 and all(.[]; type == "string")
      and ([.[] | ascii_downcase] | sort) == ["ovis-vm-ci","self-hosted"])' <<<"${VM_CI_LABELS:-}" >/dev/null 2>&1; then
  vm_ci_labels='["self-hosted","ovis-vm-ci"]'
else
  vm_ci_labels='[]'
fi
# Hook kill tests' VM route (CI_HOOK_VM_LABELS): the CI-only VMs' labels exactly, as for their batches, else [] (hosted)
if jq -se 'length == 1 and (.[0] | type == "array" and length == 2 and all(.[]; type == "string")
      and ([.[] | ascii_downcase] | sort) == ["ovis-vm-ci","self-hosted"])' <<<"${HOOK_LABELS:-}" >/dev/null 2>&1; then
  hook_labels='["self-hosted","ovis-vm-ci"]'
else
  hook_labels='[]'
fi
overflow_age=120
overflow_jobs=8
# GitHub's machines first (HOSTED_LIMIT, ci.yml): a same-repository pull request's or an opted-in merge queue run's jobs
# all go there while the hosted jobs that run or wait now, the run_jobs that each earlier run still in Detect changes is
# about to queue, and this run's own run_jobs stay within the limit; the rest take our runners by the rules below.
# GitHub's plan runs 60 at once and the other workflows take some of them. Once overflow_jobs wait for our runners too, a
# run goes to GitHub whatever the limit says: its queue moves three times as many jobs. A count that cannot be read is
# neither room nor a full house: route_pull_request then takes our runners, which run one job each whatever is queued.
run_jobs=21
hosted_limit=0
# a run that nothing has updated for this long is not read. GitHub updates a run when its jobs are made, not when they
# start, so a hosted job that counts can belong to a run last updated a day in the queue and its own six hours ago.
stale_run=86400
if [[ "${HOSTED_LIMIT:-}" =~ ^[1-9][0-9]{0,2}$ ]]; then hosted_limit=$HOSTED_LIMIT; stale_run=$((86400 + hosted_job)); fi
if jq -se 'length == 1 and (.[0] | type == "array" and length == 2 and all(.[]; type == "string")
      and ([.[] | ascii_downcase] | sort) == ["ovis-linux","self-hosted"])' <<<"${LINUX_COMMON_LABELS:-}" >/dev/null 2>&1; then
  linux_labels='["self-hosted","ovis-linux"]'
else
  linux_labels='[]'
fi
# the common label's routing is the VMs first under their reserve, then it: CI_VM_FIRST's, whatever that variable says
if [[ "$linux_labels" != '[]' ]]; then vm_first=true; fi
# what the VM jobs' counts read: the VM runners' labels and the CI-only ones' alike, the latter even with
# CI_VM_CI_LABELS unset, so jobs a batch sent there before it was unset still count
vm_count_labels=$(jq -c 'if length > 0 then . + ["self-hosted","ovis-vm-ci"] | unique else . end' <<<"$vm_labels")
# when the heartbeat counted the VM runners (CI_VM_RUNNERS' first field): VM jobs started since then are counted apart
vm_counted_at=$(read -r at _ <<<"${VM_RUNNERS:-}"; [[ "$at" =~ ^[0-9]{1,12}$ ]] && echo "$((10#$at))" || echo 0)
# The last self-hosted tier before GitHub-hosted (CI_OVERFLOW_SELF_HOSTED_LABELS, the maintainer PC's own label): a
# same-repository pull request's or an opted-in merge queue run's browser jobs that CI_VM_FIRST would send GitHub-hosted
# (too few VM runners free), and herdr-core live contract when neither the fastest machines nor the VMs take it, go there
# while a job asking for it has waited at most prefer_queue_limit and one of its jobs runs or none waited offline_wait.
# Unset keeps GitHub-hosted there, and so do labels that name no runner of their own (set below, after pool_labels).

# Prints "<output>=<labels>"; the output is linux unless a third argument names another.
choose_labels() {
  local source="$1" value="$2" output="${3:-linux}" compact
  if ! compact=$(jq -ce 'if type == "array" and length > 0 and all(.[]; type == "string") and any(.[]; . == "self-hosted") then . else error("invalid") end' <<<"$value" 2>/dev/null); then
    echo "::error::$source must be a JSON array of strings that contains \"self-hosted\", got: $value" >&2
    exit 1
  fi
  echo "Runner: self-hosted $compact (from $source)" >&2
  echo "$output=$compact"
}

# the labels of the pull requests' runners (run.sh registers them with self-hosted, Linux and X64):
# a job that asks only for labels among these can take one of them
pool_labels='["self-hosted","linux","x64","self-hosted-ovis"]'
# The last tier needs a label of its own, in any case or order: one only among the pool's would let the live contract
# take the shared pool, and one of the VM runners' would pass over their free-runner count and the runners kept free
# (ovis-vm, the label scripts/self-hosted-runner/vm-runner.sh's runners register with, even while CI_VM_LABELS is unset;
# ovis-vm-ci, the CI-only VMs' own, even while CI_VM_CI_LABELS is unset, since their free-runner count holds there too).
overflow_labels=$(label_list "${OVERFLOW_LABELS:-}") \
  && jq -e --argjson pool "$pool_labels" --argjson vm "$vm_labels" \
    '([.[] | ascii_downcase] - ["self-hosted"] - $pool) as $own | ($own | length) > 0 and ([$vm[] | ascii_downcase] + ["ovis-vm", "ovis-vm-ci", "ovis-linux"] - ["self-hosted"] | all(. as $x | $own | index($x) == null))' \
    <<<"$overflow_labels" >/dev/null || overflow_labels='[]'

# Only a whole answer is printed: pages a failed attempt got before failing would be counted twice.
# A refusal (HTTP 4xx: the token or the path) would answer the same again, so only a server error or
# no answer is asked again. All reads together have API_BUDGET seconds from the script's start, so the
# hosted fallback is printed well inside Detect changes' five minutes; each attempt is bounded by a
# minute or what is left, with timeout or gtimeout where there is one (stock macOS has neither: there
# an attempt is unbounded, and only the shared budget stops further ones). Two seconds pass before the second attempt and
# four before the third, so that a short outage does not use up all three at once.
API_BUDGET=240
bound=""
if command -v timeout >/dev/null 2>&1; then bound=timeout
elif command -v gtimeout >/dev/null 2>&1; then bound=gtimeout
fi
# A second argument "once" reads the first page only (a list without a filter would page through every run ever).
api() {
  local out errors left try paginate=--paginate
  if [[ "${2:-}" == once ]]; then paginate=""; fi
  errors=$(mktemp)
  for try in 0 2 4; do
    if [ "$try" -gt 0 ]; then sleep "$try"; fi
    left=$((API_BUDGET - SECONDS))
    if [ "$left" -le 0 ]; then break; fi
    if [ "$left" -gt 60 ]; then left=60; fi
    if out=$(${bound:+$bound "$left"} gh api ${paginate:+"$paginate"} "$1" 2>"$errors"); then rm -f "$errors"; printf '%s\n' "$out"; return 0; fi
    cat "$errors" >&2
    if grep -q 'HTTP 4[0-9][0-9]' "$errors"; then break; fi
  done
  rm -f "$errors"
  return 1
}

# Prints "<longest wait> <live> <longest Rust wait> <winvm taken>": the seconds the longest-waiting queued job of
# the pool has waited for a runner (a day at most: GitHub drops it then), how many jobs that can only run on the
# pool's label and started within the last hour are running, the seconds the longest-waiting queued job that
# asks for the Rust runners' label has waited, and how many jobs that name winvm's label are queued, or started
# within the last hour and running. A job "in progress" for longer is a stale record (some stay so for days), not
# a runner; so is a run nothing has updated for stale_run, which is not read. One read serves all three routes. Then, for
# the preferred labels of Fast checks and of Integration tests and for the VM runners' labels, "<longest wait> <live>"
# of the jobs that ask for one of their own labels (0 0 when none are set); then how many jobs asking for the VM runners'
# labels are queued, then how many jobs asking for Integration tests' preferred labels are; then the last tier's
# "<longest wait> <live>"; then how many VM jobs run now that started at or after the VM heartbeat's count; last, of the
# jobs asking for the CI-only label (ovis-vm-ci), how many are queued and how many started since that count, and how
# many of this run's own run on it now (Detect changes, which ends before the batches it routes start); then
# "<longest wait> <live>" of the jobs asking for the shared VM label alone and of those asking for the CI-only one; then,
# how many jobs asking for the common label are queued and started since that count (counted with CI_LINUX_COMMON_LABELS
# deleted too: jobs it routed there before still hold CI-only runners); last, how many jobs run or wait on GitHub's machines
# (one runs up to hosted_job there; not this run's own Detect changes, which ends before its jobs start), and how many runs older than this one have not
# decided yet: still in Detect changes, or with no job made (one CI run in ten has none for 47 s or longer); a later one
# counts this run itself. A run whose Detect changes ended with nothing after it yet (up to 27 s), or whose answer lists
# fewer jobs than it says there are, counts as run_jobs hosted jobs: too many for a moment rather than too few.
pool_jobs() {
  local ids id jobs counts wait live rust win fw fl iw il vw vl vq iq ow ol vs cq cs own sw sl cw cl lq ls common_slow hosted_slow hosted_now detecting longest=0 running=0 rust_longest=0 winvm_taken=0 fast_wait=0 fast_live=0 integration_wait=0 integration_live=0 vm_wait=0 vm_live=0 vm_queued=0 integration_queued=0 overflow_wait=0 overflow_live=0 vm_started=0 vm_ci_queued=0 vm_ci_started=0 vm_own_ci=0 vm_shared_wait=0 vm_shared_live=0 vm_ci_wait=0 vm_ci_live=0 common_queued=0 common_started=0 common_backlog=0 hosted_backlog=0 hosted_jobs=0 ahead=0
  # The lists filtered by status can leave out a run that started a minute or two before (seen live: a merge queue run
  # whose six VM jobs had run for 70 s was missing; github.com/orgs/community/discussions/53266), so the newest runs,
  # unfiltered, are read too.
  ids=$( { for status in in_progress queued; do
    api "repos/$REPOSITORY/actions/runs?status=$status&per_page=100" | jq --argjson stale "$stale_run" '.workflow_runs[] | select(now - (.updated_at | fromdateiso8601) < $stale) | .id' || exit 1
  done
  api "repos/$REPOSITORY/actions/runs?per_page=100" once | jq --argjson stale "$stale_run" '.workflow_runs[] | select(.status == "in_progress" or .status == "queued")
    | select(now - (.updated_at | fromdateiso8601) < $stale) | .id' || exit 1
  } | sort -nu) || return 1
  for id in $ids; do
    jobs=$(api "repos/$REPOSITORY/actions/runs/$id/jobs?filter=latest&per_page=100") || return 1
    counts=$(jq -s -r -e --argjson pool "$pool_labels" --argjson live "$live_job" --arg rust "$rust_label" --argjson fast "$fast_prefer" --argjson integration "$integration_prefer" --argjson vm "$vm_count_labels" --argjson overflow "$overflow_labels" --argjson since "$vm_counted_at" --argjson overflow_age "$overflow_age" --argjson common '["ovis-linux"]' --argjson run_jobs "$run_jobs" --argjson hosted_job "$hosted_job" --argjson self "$([[ "$id" == "${GITHUB_RUN_ID:-}" ]] && echo true || echo false)" '# a missing time counts as now: no wait, and a running job that is live
      def age(t): if t == null then 0 else now - (t | fromdateiso8601) end;
      # the longest wait and the live count of the jobs that ask for a label of $want other than self-hosted: the
      # label of that machine alone, which only its runners carry
      def preferred($all; $want): ([$want[] | ascii_downcase] - ["self-hosted"] - $pool) as $own | if ($own | length) == 0 then "0 0" else
        [$all[] | select([.labels[] | ascii_downcase] as $has | any($own[]; . as $x | $has | index($x) != null))] as $mine
        | "\([$mine[] | select(.status == "queued") | age(.created_at) | select(. < 86400)] | max // 0 | floor) \([$mine[] | select(.status == "in_progress" and age(.started_at) < $live)] | length)" end;
      # how many jobs asking for one of $want own labels run now and started at or after $since (epoch seconds)
      def started($all; $want; $since): ([$want[] | ascii_downcase] - ["self-hosted"] - $pool) as $own | if ($own | length) == 0 then 0 else
        [$all[] | select(.status == "in_progress" and .started_at != null and (.started_at | fromdateiso8601) >= $since and age(.started_at) < $live)
          | select([.labels[] | ascii_downcase] as $has | any($own[]; . as $x | $has | index($x) != null))] | length end;
      def queued($all; $want): ([$want[] | ascii_downcase] - ["self-hosted"] - $pool) as $own | if ($own | length) == 0 then 0 else
        [$all[] | select(.status == "queued" and age(.created_at) < 86400)
          | select([.labels[] | ascii_downcase] as $has | any($own[]; . as $x | $has | index($x) != null))] | length end;
      [.[].jobs[]] as $all
      | [$all[] | select(.status == "queued") | age(.created_at) as $age | select($age >= $overflow_age and $age < 86400)
          | [.labels[] | ascii_downcase] | sort] as $slow
      | ([$slow[] | select(. == ["ovis-linux","self-hosted"])] | length) as $common_backlog
      | ([$slow[] | select(. == ["ubuntu-24.04"])] | length) as $hosted_backlog
      | (([.[].total_count // 0] | max // 0) > ($all | length)) as $cut
      | (($all | length) > 0 and all($all[]; .name == "Detect changes" and .status == "completed")) as $ended
      | (if $self then 0 else [$all[] | select((.labels | length) > 0 and ([.labels[] | ascii_downcase] | index("self-hosted") == null))
          | select((.status == "queued" and age(.created_at) < 86400) or (.status == "in_progress" and age(.started_at) < $hosted_job))] | length
          | if $cut or $ended then [., $run_jobs] | max else . end end) as $hosted
      | (if $cut then 0 elif ($all | length) == 0 or any($all[]; .name == "Detect changes" and (.status == "queued" or .status == "in_progress")) then 1 else 0 end) as $detecting
      | [$all[] | select([.labels[] | ascii_downcase] | length > 0 and all(.[]; . as $x | $pool | index($x) != null))] as $ours
      | ([$ours[] | select(.status == "queued") | age(.created_at) | select(. < 86400)] | max // 0 | floor) as $wait
      | ([$ours[] | select(.status == "in_progress" and ([.labels[] | ascii_downcase] | index("self-hosted-ovis") != null)
          and age(.started_at) < $live)] | length) as $running
      | ([$all[] | select(.status == "queued" and ([.labels[] | ascii_downcase] | index($rust) != null))
          | age(.created_at) | select(. < 86400)] | max // 0 | floor) as $rust_wait
      | ([$all[] | select([.labels[] | ascii_downcase] | index("self-hosted-ovis-win") != null)
          | select(.status == "queued" or (.status == "in_progress" and age(.started_at) < $live))] | length) as $win
      | "\($wait) \($running) \($rust_wait) \($win) \(preferred($all; $fast)) \(preferred($all; $integration)) \(preferred($all; $vm)) \(queued($all; $vm)) \(queued($all; $integration)) \(preferred($all; $overflow)) \(started($all; $vm; $since)) \(queued($all; ["ovis-vm-ci"])) \(started($all; ["ovis-vm-ci"]; $since)) \(if $self then [$all[] | select(.status == "in_progress" and age(.started_at) < $live and ([.labels[] | ascii_downcase] | index("ovis-vm-ci") != null))] | length else 0 end) \(preferred($all; [$vm[] | select(ascii_downcase != "ovis-vm-ci")])) \(preferred($all; ["ovis-vm-ci"])) \(queued($all; $common)) \(started($all; $common; $since)) \($common_backlog) \($hosted_backlog) \($hosted) \($detecting)"' <<<"$jobs") || return 1
    read -r wait live rust win fw fl iw il vw vl vq iq ow ol vs cq cs own sw sl cw cl lq ls common_slow hosted_slow hosted_now detecting <<<"$counts"
    if (( wait > longest )); then longest=$wait; fi
    if (( rust > rust_longest )); then rust_longest=$rust; fi
    running=$((running + live))
    winvm_taken=$((winvm_taken + win))
    if (( fw > fast_wait )); then fast_wait=$fw; fi
    if (( iw > integration_wait )); then integration_wait=$iw; fi
    fast_live=$((fast_live + fl))
    integration_live=$((integration_live + il))
    if (( vw > vm_wait )); then vm_wait=$vw; fi
    vm_live=$((vm_live + vl))
    vm_queued=$((vm_queued + vq))
    integration_queued=$((integration_queued + iq))
    if (( ow > overflow_wait )); then overflow_wait=$ow; fi
    overflow_live=$((overflow_live + ol))
    vm_started=$((vm_started + vs))
    vm_ci_queued=$((vm_ci_queued + cq))
    vm_ci_started=$((vm_ci_started + cs))
    vm_own_ci=$((vm_own_ci + own))
    if (( sw > vm_shared_wait )); then vm_shared_wait=$sw; fi
    vm_shared_live=$((vm_shared_live + sl))
    if (( cw > vm_ci_wait )); then vm_ci_wait=$cw; fi
    vm_ci_live=$((vm_ci_live + cl))
    common_queued=$((common_queued + lq))
    common_started=$((common_started + ls))
    common_backlog=$((common_backlog + common_slow))
    hosted_backlog=$((hosted_backlog + hosted_slow))
    hosted_jobs=$((hosted_jobs + hosted_now))
    # run ids grow, so of two runs that start together only the later one counts the other
    if [[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ ]] && (( id < GITHUB_RUN_ID )); then ahead=$((ahead + detecting)); fi
    # the Rust route reads the scan only when opted in and the Windows route only while winvm waits; otherwise the
    # Linux route's answer is enough to stop
    if [[ "$linux_labels" == '[]' && "$hosted_limit" == 0 ]] && (( longest > queue_limit )) && { [[ "${RUST_SELF_HOSTED:-}" != true ]] || (( rust_longest > rust_queue_limit )); } \
      && { [[ -n "$winvm_why" ]] || (( winvm_taken > 0 )); } \
      && { [[ "$fast_prefer" == '[]' ]] || (( fast_wait > prefer_queue_limit )); } \
      && { [[ "$integration_prefer" == '[]' ]] || (( integration_wait > prefer_queue_limit )); } \
      && { [[ "$vm_labels" == '[]' ]] || { (( vm_shared_wait > vm_queue_limit )) && { [[ "$vm_ci_labels" == '[]' && "$hook_labels" == '[]' ]] || (( vm_ci_wait > vm_queue_limit )); }; }; } \
      && { [[ "$overflow_labels" == '[]' ]] || [[ "$event" != pull_request && "$queue_pool" != true ]] || (( overflow_wait > prefer_queue_limit )); }; then break; fi
  done
  echo "$longest $running $rust_longest $winvm_taken $fast_wait $fast_live $integration_wait $integration_live $vm_wait $vm_live $vm_queued $integration_queued $overflow_wait $overflow_live $vm_started $vm_ci_queued $vm_ci_started $vm_own_ci $vm_shared_wait $vm_shared_live $vm_ci_wait $vm_ci_live $common_queued $common_started $common_backlog $hosted_backlog $hosted_jobs $ahead"
}

# pool_jobs once for the three routes, the Linux and Rust ones each in a subshell: its answer, or "failed". Without a
# temporary file each route reads the jobs itself, as a run with only one route needing them always did.
pool_file=$(mktemp 2>/dev/null) || pool_file=""
trap '[ -z "$pool_file" ] || rm -f "$pool_file"' EXIT
pool_counts() {
  [ -n "$pool_file" ] || { pool_jobs; return; }
  if [ ! -s "$pool_file" ]; then pool_jobs > "$pool_file" || echo failed > "$pool_file"; fi
  # only a whole answer counts: a cache the disk would not take (empty, cut short) is a failed read
  local counts
  counts=$(cat "$pool_file")
  [[ "$counts" =~ ^[0-9]+(\ [0-9]+){27}$ ]] && echo "$counts"
}

# Why the VM runners cannot take a run now, or nothing when they can (their heartbeat only: the queue comes after).
vm_unready() {
  local seen="${VM_SEEN:-}" now="${ROUTE_NOW:-$(date +%s)}"
  if [[ "$vm_labels" == '[]' ]]; then echo "CI_VM_LABELS unset"
  elif ! [[ "$seen" =~ ^[0-9]{1,12}$ ]]; then echo "their heartbeat CI_VM_RUNNER_SEEN is unset or not a number"
  elif (( now - 10#$seen > rust_seen_limit )); then echo "no VM runner seen online for $(( now - 10#$seen ))s"
  elif (( 10#$seen - now > rust_seen_ahead )); then echo "their heartbeat is $(( 10#$seen - now ))s ahead of this clock"
  fi
}

# How many VM runners can take a job now: all of them, the CI-only ones (ovis-vm-ci) and the shared ones (ovis-vm), or
# nothing when it is not known. The heartbeat CI_VM_RUNNERS ("<epoch> <online> <idle> [<idle CI-only>]", written with
# CI_VM_RUNNER_SEEN by rust-heartbeat.sh from the runners list, which the workflow token cannot read, counting both
# kinds) gives at most its idle runners and its online ones less the VM jobs running now, less the VM jobs queued now.
# Each kind is its idle runners less the jobs queued for its label and those started for it since the heartbeat
# counted; the CI-only ones get back this run's own jobs there, which end before its batches start. Without a fourth
# count (an old heartbeat) none is CI-only; a malformed one stops only a run that would send a batch there
# (CI_VM_CI_LABELS set). Nothing when the value is unset, malformed or older than the VM heartbeat's limit.
# <running> <queued> <started since the heartbeat> <CI-only queued> <CI-only started since> <own CI-only jobs>
# <queued for the common label> <started on it since the heartbeat> (CI_LINUX_COMMON_LABELS: those may hold CI-only runners)
vm_free_runners() {
  local at online idle ci_only now="${ROUTE_NOW:-$(date +%s)}" free ci shared
  read -r at online idle ci_only _ <<<"${VM_RUNNERS:-}"
  if [[ "$vm_ci_labels" == '[]' && ! "${ci_only:-0}" =~ ^[0-9]{1,4}$ ]]; then ci_only=0; fi
  [[ "$at" =~ ^[0-9]{1,12}$ && "$online" =~ ^[0-9]{1,4}$ && "$idle" =~ ^[0-9]{1,4}$ && "${ci_only:-0}" =~ ^[0-9]{1,4}$ ]] || return 1
  (( now - 10#$at <= rust_seen_limit && 10#$at - now <= rust_seen_ahead )) || return 1
  ci_only=$(( 10#${ci_only:-0} ))
  if (( ci_only > 10#$idle )); then ci_only=$(( 10#$idle )); fi
  free=$(( 10#$online - $1 + $6 ))
  if (( 10#$idle + $6 < free )); then free=$(( 10#$idle + $6 )); fi
  local whole=$free cap
  free=$(( free - $2 ))
  if [[ "${ci_only:-}" =~ ^[0-9]+$ ]] && read -r _ _ _ c _ <<<"${VM_RUNNERS:-}" && [[ "$c" =~ ^[0-9]{1,4}$ ]]; then
    # a job queued for, or started on, the Linux runners' common label may have taken a CI-only runner too
    ci=$(( ci_only - $4 - $5 + $6 - ${7:-0} - ${8:-0} ))
    shared=$(( 10#$idle - ci_only - ($2 - $4) - ($3 - $5) ))
    # a job queued for the CI-only label takes no shared runner
    cap=$(( whole - ($2 - $4) ))
  else
    # no fourth count: which kind a job took is not known, so every one counts against the shared runners
    ci=0
    shared=$(( 10#$idle - $2 - $3 ))
    cap=$free
  fi
  # the shared ones also no more than the whole less the jobs queued for them (a heartbeat behind the running jobs);
  # the CI-only ones only their own
  if (( shared > cap )); then shared=$cap; fi
  echo "$(( free > 0 ? free : 0 )) $(( ci > 0 ? ci : 0 )) $(( shared > 0 ? shared : 0 ))"
}

# Where a batch of <jobs> VM jobs goes, or nothing: a merge queue run's to CI_VM_CI_LABELS when its free runners take
# them all, else the shared VM runners when their free ones less the batch leave vm_reserve for the lanes. The CI-only
# runners carry no ovis-vm, so a batch sent to the shared ones cannot take them. <jobs>
vm_batch() {
  if [[ "$vm_ci_labels" != '[]' && "$queue_pool" == true ]] && (( ci_free - $1 >= 0 )); then echo "$vm_ci_labels"
  elif (( shared_free - $1 >= vm_reserve )); then echo "$vm_labels"
  fi
}

# Why the last self-hosted tier (CI_OVERFLOW_SELF_HOSTED_LABELS) cannot take a job now, or nothing when it can.
# <its longest wait> <its live jobs>
overflow_closed() {
  if [[ "$overflow_labels" == '[]' ]]; then echo "CI_OVERFLOW_SELF_HOSTED_LABELS unset"
  elif (( $1 > prefer_queue_limit )); then echo "a job of CI_OVERFLOW_SELF_HOSTED_LABELS has waited ${1}s"
  elif (( $2 == 0 && $1 > offline_wait )); then echo "a job of CI_OVERFLOW_SELF_HOSTED_LABELS has waited ${1}s and none of theirs is running"
  fi
}

# Whether this run's jobs go to GitHub's machines first (HOSTED_LIMIT, above run_jobs). Unset, 0 or not a number is no, and
# so is a count that is not known: route_pull_request decides both.
hosted_first() {
  local limit=$hosted_limit counts expected
  local -a all
  if (( limit == 0 )); then return 1; fi
  if ! counts=$(pool_counts); then return 1; fi
  read -r -a all <<<"$counts"
  expected=$(( all[26] + (all[27] + 1) * run_jobs ))
  if (( expected <= limit )); then
    echo "Runner: ubuntu-24.04 (GitHub first: ${all[26]} hosted jobs run or wait, ${all[27]} earlier runs are about to queue theirs; $expected with this run's, limit $limit)" >&2
  elif (( all[22] >= overflow_jobs )); then
    echo "Runner: ubuntu-24.04 (GitHub first: $expected hosted jobs with this run's are over the limit $limit, but ${all[22]} jobs wait for our runners too)" >&2
  else
    echo "GitHub first: $expected hosted jobs with this run's (${all[26]} now, ${all[27]} earlier runs about to queue theirs) are over the limit $limit: our runners" >&2
    return 1
  fi
}

# Whether one of the pool's runners ($default_labels) is known to be up without asking the API: this very step runs on one
# (Detect changes asks for the pool's label unless CI_LIGHT_LABELS, LIGHT_LABELS here, names others), or the Rust runners'
# heartbeat is fresh (a host with a Rust slot has pool slots beside it).
pool_up() {
  local seen="${RUST_SEEN:-}" now="${ROUTE_NOW:-$(date +%s)}" light
  if [[ "${RUNNER_ENVIRONMENT:-}" == self-hosted ]]; then
    if [[ -z "${LIGHT_LABELS:-}" ]] || { light=$(label_list "$LIGHT_LABELS") && [[ "$light" == "$default_labels" ]]; }; then return 0; fi
  fi
  [[ "$seen" =~ ^[0-9]{1,12}$ ]] && (( now - 10#$seen <= rust_seen_limit && 10#$seen - now <= rust_seen_ahead ))
}

route_pull_request() {
  # the common route: Fast checks, Integration tests and the live contract take no preferred label set (prefer)
  if [[ "$linux_labels" != '[]' ]]; then echo "common=true"; fi
  local counts waited running vm_wait vm_live vm_queued overflow_wait overflow_live vm_started vm_ci_queued vm_ci_started vm_own_ci vm_shared_wait vm_shared_live vm_ci_wait vm_ci_live common_queued common_started common_backlog hosted_backlog closed who="pull request"
  if [[ "$queue_pool" == true ]]; then who="merge queue run"; fi
  if ! counts=$(pool_counts); then
    if [[ "$linux_labels" != '[]' ]]; then
      echo "::warning::could not read the self-hosted runners' jobs; using CI_LINUX_COMMON_LABELS $linux_labels" >&2
      echo "linux=$linux_labels"
      echo "pool=$linux_labels"
      echo "hc=$linux_labels"
      return
    fi
    # HOSTED_LIMIT cannot be kept without a count, so the run waits for our runners rather than join GitHub's queue unseen
    if (( hosted_limit > 0 )); then
      if pool_up; then
        echo "::warning::how many hosted jobs run is unknown, so the limit $hosted_limit cannot be kept; using our runners $default_labels" >&2
        echo "linux=$default_labels"
        echo "hc=$default_labels"
        return
      fi
      echo "::warning::how many hosted jobs run is unknown, and none of ours is known to be up; using ubuntu-24.04, the only runners sure to take the jobs" >&2
      echo "linux=$hosted"
      return
    fi
    echo "::warning::could not read the self-hosted runners' jobs; using ubuntu-24.04" >&2
    echo "linux=$hosted"
    return
  fi
  read -r waited running _ _ _ _ _ _ vm_wait vm_live vm_queued _ overflow_wait overflow_live vm_started vm_ci_queued vm_ci_started vm_own_ci vm_shared_wait vm_shared_live vm_ci_wait vm_ci_live common_queued common_started common_backlog hosted_backlog _ <<<"$counts"
  closed=$(overflow_closed "$overflow_wait" "$overflow_live")
  local last_why=""
  if [[ "$overflow_labels" != '[]' ]]; then last_why="; last tier: $closed"; fi
  local pool
  if [[ "$linux_labels" != '[]' ]]; then
    echo "Runner: self-hosted $linux_labels (CI_LINUX_COMMON_LABELS: $common_queued queued, $common_backlog waiting at least ${overflow_age}s, $hosted_backlog waiting that long for ubuntu-24.04, $who)" >&2
    pool=$linux_labels
  elif (( waited > queue_limit )); then
    echo "Runner: ubuntu-24.04 (a self-hosted job has waited ${waited}s for a runner, $who)" >&2
    pool=$hosted
  elif (( running == 0 && waited > offline_wait )); then
    echo "Runner: ubuntu-24.04 (no self-hosted job is running and one has waited ${waited}s: no runner looks online, $who)" >&2
    pool=$hosted
  else
    echo "Runner: self-hosted $default_labels (longest self-hosted wait ${waited}s, $running running, $who)" >&2
    pool=$default_labels
  fi
  # Without the common label only the browser jobs go to the VMs (pool= keeps Fast checks' and Integration tests' route);
  # with it, pool= is the common label too.
  local vm_ready=false browser_vm="" free="" ci_free=0 shared_free=0 vm_free hc_vm="" hook_vm=false
  if [[ -z "$(vm_unready)" ]] && (( vm_wait <= vm_queue_limit )) && ! (( vm_live == 0 && vm_wait > offline_wait )); then vm_ready=true; fi
  if [[ "$vm_first" == true && -z "$(vm_unready)" ]] && vm_free=$(vm_free_runners "$vm_live" "$vm_queued" "$vm_started" "$vm_ci_queued" "$vm_ci_started" "$vm_own_ci" "$common_queued" "$common_started"); then
    read -r free ci_free shared_free <<<"$vm_free"
    # each kind on its own queue: a long wait, or a wait with none of its jobs running, closes that kind alone
    if (( vm_shared_wait > vm_queue_limit )) || (( vm_shared_live == 0 && vm_shared_wait > offline_wait )); then shared_free=0; fi
    if (( vm_ci_wait > vm_queue_limit )) || (( vm_ci_live == 0 && vm_ci_wait > offline_wait )); then ci_free=0; fi
    # Hook kill tests first: it has only a CI-only VM or GitHub-hosted, while the browser and live contract jobs can take
    # any Linux runner, so it takes its CI-only runner before they are counted
    if [[ "$hook_labels" != '[]' ]] && (( ci_free >= 1 )); then hook_vm=true; ci_free=$((ci_free - 1)); fi
    browser_vm=$(vm_batch "$vm_run_jobs")
  fi
  if [[ "$vm_first" == true ]]; then
    if [[ -n "$browser_vm" ]]; then
      echo "Browser regression: self-hosted $browser_vm (CI_VM_FIRST: $free VM runners free, $ci_free CI-only and $shared_free shared, $vm_live VM jobs running, $vm_queued queued; $vm_reserve shared kept free)" >&2
    elif [[ "$linux_labels" != '[]' ]]; then
      echo "Browser regression: self-hosted $linux_labels (CI_LINUX_COMMON_LABELS: whichever Linux runner frees first; ${free:-unknown} VM runners free for $vm_run_jobs jobs, $ci_free CI-only and $shared_free shared)" >&2
      echo "linux=$linux_labels"
      echo "pool=$pool"
      if (( common_backlog >= overflow_jobs && hosted_backlog == 0 )); then
        echo "Fast checks and browser shards 1-4: ubuntu-24.04 (shared Linux backlog)" >&2
        echo 'hosted_shards=[1,2,3,4]'
      fi
      # they may take CI-only runners, as any job of the common label may
      ci_free=$(( ci_free > vm_run_jobs ? ci_free - vm_run_jobs : 0 ))
    elif [[ -z "$closed" ]]; then
      echo "Browser regression: self-hosted $overflow_labels (CI_OVERFLOW_SELF_HOSTED_LABELS, the last self-hosted tier: ${free:-unknown} VM runners free for $vm_run_jobs jobs and $vm_reserve kept free; its longest wait ${overflow_wait}s)" >&2
      echo "linux=$overflow_labels"
      echo "pool=$pool"
    else
      echo "Browser regression: ubuntu-24.04 (CI_VM_FIRST: ${free:-unknown} VM runners free for $vm_run_jobs jobs and $vm_reserve kept free; CI_VM_RUNNERS ${VM_RUNNERS:-unset}, $vm_live VM jobs running, $vm_queued queued; VM runners ready: $vm_ready, longest wait ${vm_wait}s${last_why})" >&2
      echo "linux=$hosted"
      echo "pool=$pool"
    fi
  elif (( waited > vm_after || running >= vm_busy )) && [[ "$vm_ready" == true ]]; then
    browser_vm=$vm_labels
    echo "Browser regression: self-hosted $vm_labels (the pool is busy: longest wait ${waited}s, $running running; VM runners' longest wait ${vm_wait}s, $vm_live running)" >&2
  fi
  if [[ -n "$browser_vm" ]]; then
    echo "linux=$browser_vm"
    echo "pool=$pool"
    # what the browser jobs take: the CI-only runners when they went to their label, the shared ones else
    if [[ -n "$free" ]]; then
      free=$((free - vm_run_jobs))
      if [[ "$browser_vm" == "$vm_ci_labels" ]]; then ci_free=$((ci_free - vm_run_jobs)); else shared_free=$((shared_free - vm_run_jobs)); fi
    fi
  elif [[ "$vm_first" != true ]]; then
    echo "linux=$pool"
  fi
  if [[ "$vm_first" == true && -n "$free" ]]; then hc_vm=$(vm_batch 1); fi
  # Hook kill tests: a CI-only VM's Docker API of its own (scripts/self-hosted-runner/hook-docker-proxy.ts) when
  # CI_HOOK_VM_LABELS opts in and one of those runners was free (taken above, before this run's other jobs);
  # GitHub-hosted else, as before
  if [[ "$hook_vm" == true ]]; then
    echo "Hook kill tests: self-hosted $hook_labels (CI_HOOK_VM_LABELS: a CI-only runner free, taken before this run's other VM jobs)" >&2
    echo "hook=$hook_labels"
  elif [[ "$hook_labels" != '[]' ]]; then
    echo "Hook kill tests: ubuntu-24.04 (CI_HOOK_VM_LABELS: no CI-only runner free)" >&2
  fi
  if [[ -n "$hc_vm" ]]; then
    echo "herdr-core live contract: self-hosted $hc_vm (CI_VM_FIRST, $free VM runners free after this run's browser jobs, $ci_free CI-only and $shared_free shared)" >&2
    echo "hc=$hc_vm"
  elif [[ "$linux_labels" != '[]' ]]; then
    echo "herdr-core live contract: self-hosted $linux_labels when not the fastest machines' (CI_LINUX_COMMON_LABELS)" >&2
    echo "hc=$linux_labels"
  elif [[ -z "$closed" ]]; then
    echo "herdr-core live contract: self-hosted $overflow_labels when not the fastest machines' (CI_OVERFLOW_SELF_HOSTED_LABELS, its longest wait ${overflow_wait}s)" >&2
    echo "hc=$overflow_labels"
  fi
}

route_linux() {
if [[ "${HOSTED_ONLY:-}" == true ]]; then
  echo "Runner: ubuntu-24.04 (called with hosted_only)" >&2
  echo "linux=$hosted"
elif [[ ("$event" == "pull_request" || "$event" == "pull_request_target") && "${HEAD_REPO:-}" != "${REPOSITORY:-}" ]]; then
  echo "Runner: ubuntu-24.04 (pull request from fork ${HEAD_REPO:-unknown})" >&2
  echo "linux=$hosted"
elif [[ -n "${requested//[[:space:]]/}" ]]; then
  choose_labels "workflow_dispatch input self_hosted_labels" "$requested"
elif [[ "${configured//[[:space:]]/}" == "$hosted" ]]; then
  echo "Runner: ubuntu-24.04 (from repository variable $configured_from)" >&2
  echo "linux=$hosted"
elif [[ "$event" == push && "${REF:-}" == refs/heads/main && -n "${main_configured//[[:space:]]/}" ]]; then
  if [[ "${main_configured//[[:space:]]/}" == "$hosted" ]]; then
    echo "Runner: ubuntu-24.04 (push to main, from repository variable CI_MAIN_SELF_HOSTED_LABELS)" >&2
    echo "linux=$hosted"
  else
    choose_labels "repository variable CI_MAIN_SELF_HOSTED_LABELS" "$main_configured"
  fi
elif [[ -n "${configured//[[:space:]]/}" ]]; then
  choose_labels "repository variable $configured_from" "$configured"
elif [[ "$event" == push ]]; then
  choose_labels "default for $event (CI_SELF_HOSTED_LABELS unset)" "$default_labels"
elif [[ "$event" == pull_request || "$queue_pool" == true ]]; then
  if hosted_first; then
    echo "linux=$hosted"
    echo "github=true"
  else
    route_pull_request
  fi
else
  echo "Runner: ubuntu-24.04 ($event, CI_SELF_HOSTED_LABELS unset)" >&2
  echo "linux=$hosted"
fi
}

# The Rust PTY host job: hosted unless the repository variable CI_RUST_SELF_HOSTED is "true" (an opt-in: unset,
# empty or "false" is the hosted image, as before the Rust runners existed), and hosted wherever the Linux jobs are by
# a rule (hosted_only, a fork, CI_SELF_HOSTED_LABELS naming the hosted image, an event other than a pull request, a
# push or an opted-in merge queue run) whatever it says. Opted in, the job goes to the Rust runners while their heartbeat is fresh and none of
# their jobs has waited too long.
route_rust() {
  local opted_in="${RUST_SELF_HOSTED:-}" configured_all="${CONFIGURED_LABELS:-}" seen="${RUST_SEEN:-}" now="${ROUTE_NOW:-$(date +%s)}" counts waited
  if [[ "${HOSTED_ONLY:-}" == true ]]; then
    echo "Rust PTY host: ubuntu-24.04 (called with hosted_only)" >&2
    echo "rust=$hosted"
  elif [[ ("$event" == "pull_request" || "$event" == "pull_request_target") && "${HEAD_REPO:-}" != "${REPOSITORY:-}" ]]; then
    echo "Rust PTY host: ubuntu-24.04 (pull request from fork ${HEAD_REPO:-unknown})" >&2
    echo "rust=$hosted"
  elif [[ "${configured_all//[[:space:]]/}" == "$hosted" ]]; then
    echo "Rust PTY host: ubuntu-24.04 (from repository variable CI_SELF_HOSTED_LABELS)" >&2
    echo "rust=$hosted"
  elif [[ "$github_route" == true ]]; then
    echo "Rust PTY host: ubuntu-24.04 (GitHub first)" >&2
    echo "rust=$hosted"
  elif [[ "$event" != pull_request && "$event" != push && "$queue_pool" != true ]]; then
    echo "Rust PTY host: ubuntu-24.04 ($event)" >&2
    echo "rust=$hosted"
  elif [[ "$opted_in" != true ]]; then
    if [[ -n "$opted_in" && "$opted_in" != false ]]; then
      echo "::error::repository variable CI_RUST_SELF_HOSTED may only be \"true\" or \"false\" (or unset), got: $opted_in" >&2
      exit 1
    fi
    echo "Rust PTY host: ubuntu-24.04 (CI_RUST_SELF_HOSTED is not \"true\")" >&2
    echo "rust=$hosted"
  elif ! [[ "$seen" =~ ^[0-9]{1,12}$ ]]; then
    echo "Rust PTY host: ubuntu-24.04 (the Rust runners' heartbeat CI_RUST_RUNNER_SEEN is unset or not a number)" >&2
    echo "rust=$hosted"
  elif (( now - 10#$seen > rust_seen_limit )); then
    echo "Rust PTY host: ubuntu-24.04 (no Rust runner seen online for $(( now - 10#$seen ))s)" >&2
    echo "rust=$hosted"
  elif (( 10#$seen - now > rust_seen_ahead )); then
    echo "Rust PTY host: ubuntu-24.04 (the Rust runners' heartbeat is $(( 10#$seen - now ))s ahead of this clock)" >&2
    echo "rust=$hosted"
  elif ! counts=$(pool_counts); then
    echo "::warning::could not read the self-hosted runners' jobs; the Rust PTY host uses ubuntu-24.04" >&2
    echo "rust=$hosted"
  else
    read -r _ _ waited _ <<<"$counts"
    if (( waited > rust_queue_limit )); then
      echo "Rust PTY host: ubuntu-24.04 (a job has waited ${waited}s for the Rust runners)" >&2
      echo "rust=$hosted"
    else
      echo "Rust PTY host: self-hosted $rust_labels (longest wait for the Rust runners ${waited}s)" >&2
      echo "rust=$rust_labels"
    fi
  fi
}

# Native Windows install: winvm, the Windows 11 VM on the maintainer's PC, while its launcher says its one runner
# waits for a job (scripts/self-hosted-runner/winvm-runner.sh writes the Unix time into the repository variable
# CI_WINVM_READY every minute while it listens, and 0 once a job starts or it stops), for a merge queue run whose
# repository opted winvm in (CI_QUEUE_WINVM "true", apart from the Linux jobs' CI_QUEUE_SELF_HOSTED: a queued change
# runs on the maintainer's PC there, ovis-sh/ovis#5998) and a push: winvm runs one job a round,
# and the merge queue waits on this required job, so a pull request's run keeps windows-latest and leaves winvm to the
# queue. Anything else gets windows-latest: hosted_only, any pull request, another event (WINVM_READY is empty for a
# workflow that calls ci.yml), a mark that is missing or older than three minutes, and a job of winvm's
# label already queued or running (winvm runs one job a round; a second would wait for the next round, or forever
# when the launcher stops after the first) or a jobs list the API does not give. winvm_why is decided before the
# routes read the jobs, so their one read knows whether winvm's jobs matter: empty while they do.
windows_hosted='"windows-latest"'
windows_labels='["self-hosted","self-hosted-ovis-win"]'
ready="${WINVM_READY:-}"
now=$(date +%s)
winvm_why=""
if [[ "${HOSTED_ONLY:-}" == true ]]; then
  winvm_why="called with hosted_only"
elif [[ "$event" == pull_request || "$event" == pull_request_target ]]; then
  winvm_why="a pull request: winvm is kept for the merge queue"
elif [[ "$event" == merge_group && "${QUEUE_WINVM:-}" != true ]]; then
  winvm_why="a merge queue run, and CI_QUEUE_WINVM does not opt winvm in"
elif [[ "$event" != merge_group && "$event" != push ]]; then
  winvm_why="${event:-no event}"
elif ! [[ "$ready" =~ ^[1-9][0-9]{0,11}$ ]]; then
  winvm_why="winvm's runner is not waiting for a job (CI_WINVM_READY ${ready:-unset})"
elif (( now - ready > 180 || ready - now > 60 )); then
  winvm_why="winvm's runner last said it was waiting $((now - ready))s ago"
fi

line=$(route_linux)
# the Linux jobs' route for Fast checks and Integration tests when the browser jobs alone go to the VM runners
pool_line=$(sed -n 's/^pool=//p' <<<"$line")
# herdr-core live contract: the VM runners when CI_VM_FIRST sent it there, else GitHub-hosted (ci.yml reads
# CI_HC_LIVE_LABELS first, and keeps a fork's run hosted before reading either)
hc_line=$(sed -n 's/^hc=//p' <<<"$line")
hook_line=$(sed -n 's/^hook=//p' <<<"$line")
hosted_shards=$(sed -n 's/^hosted_shards=//p' <<<"$line")
common_route=$(sed -n 's/^common=//p' <<<"$line")
github_route=$(sed -n 's/^github=//p' <<<"$line")
line=$(grep -m 1 '^linux=' <<<"$line")
rust_line=$(route_rust)
echo "$line"
# Fast checks and Integration tests: the Linux jobs' runners, or the labels of a repository variable naming the
# fastest machine's own runners (scripts/self-hosted-runner/README.md), which only a same-repository pull request or a
# push whose Linux jobs take the shared pool ($default_labels) uses (never a fork's or a hosted_only run's: those are
# hosted; never main's reserved runners or the VM runners, which keep their own), and only while that machine's queue
# is short: once a job asking for its label has waited more than prefer_queue_limit, or one has waited a minute and
# none of theirs runs, the job follows the Linux jobs. A job already sent there waits for that machine.
# Prints the labels; <name> <variable> <value> <field of the jobs read: its longest wait, then its live count>.
prefer() {
  local name="$1" variable="$2" value="$3" field="$4" chosen counts wait live
  local -a all
  if [[ -z "${value//[[:space:]]/}" || ("$event" != pull_request && "$event" != push && "$queue_pool" != true) || "$linux" != "$default_labels" ]]; then echo "$linux"; return; fi
  if ! chosen=$(label_list "$value"); then
    echo "::warning::repository variable $variable must be a JSON array of strings that contains \"self-hosted\", got: $value; $name follow the Linux jobs" >&2
    echo "$linux"; return
  fi
  if [[ "$chosen" == "$linux" ]]; then echo "$linux"; return; fi
  # on the common route (route_pull_request with CI_LINUX_COMMON_LABELS) the jobs wait for the pool, or for the VMs-first
  # route: a preferred label set (a VM's, the main runs' reserved one) is not taken; any other route keeps it
  if [[ "$common_route" == true ]]; then
    echo "$name: self-hosted $linux (CI_LINUX_COMMON_LABELS: $variable is not taken)" >&2
    echo "$linux"; return
  fi
  if ! counts=$(pool_counts); then
    echo "::warning::could not read the self-hosted runners' jobs; $name follow the Linux jobs" >&2
    echo "$linux"; return
  fi
  read -r -a all <<<"$counts"
  wait=${all[$field]} live=${all[$field + 1]}
  if (( wait > prefer_queue_limit )); then
    echo "$name: self-hosted $linux (a job of $variable has waited ${wait}s)" >&2
    echo "$linux"
  elif (( live == 0 && wait > offline_wait )); then
    echo "$name: self-hosted $linux (a job of $variable has waited ${wait}s and none of theirs is running)" >&2
    echo "$linux"
  else
    echo "$name: self-hosted $chosen (from repository variable $variable, longest wait ${wait}s)" >&2
    echo "$chosen"
  fi
}

# The cloud VM runners (label ovis-vm) keep Fast checks' own rule: CI_FAST_SELF_HOSTED_LABELS applies as it is, without
# the queue check, so a fork's Fast checks always follow its hosted Linux jobs.
linux=${line#linux=}
# the browser jobs alone took the VM runners: the rest follow the pool's own route
if [[ -n "$pool_line" ]]; then linux=$pool_line; fi
fast_labels="${FAST_LABELS:-}"
if [[ -n "$hosted_shards" ]]; then
  fast=$hosted
elif [[ ("$event" == pull_request || "$event" == push) && -z "$pool_line" && "$linux" == *'"ovis-vm"'* && -n "${fast_labels//[[:space:]]/}" ]]; then
  fast=$linux
  if chosen=$(label_list "$fast_labels"); then
    echo "Fast checks: self-hosted $chosen (from repository variable CI_FAST_SELF_HOSTED_LABELS)" >&2
    fast=$chosen
  else
    echo "::warning::repository variable CI_FAST_SELF_HOSTED_LABELS must be a JSON array of strings that contains \"self-hosted\", got: $fast_labels; Fast checks follow the Linux jobs" >&2
  fi
else
  fast=$(prefer "Fast checks" CI_FAST_SELF_HOSTED_LABELS "$fast_labels" 4)
fi
echo "fast=$fast"
echo "$rust_line"
echo "integration=$(prefer "Integration tests" CI_INTEGRATION_SELF_HOSTED_LABELS "${INTEGRATION_LABELS:-}" 6)"
# The herdr-core live contract takes the fastest machines' labels like Integration tests, but
# only while none of their jobs runs or waits: the workflow token cannot count their runners, and this run's own Fast
# checks and Integration tests may already fill them. Otherwise it takes a free VM runner
# (hc_line), else GitHub-hosted. It never takes the shared pool, where it took a slot of every run.
hc=$(prefer "herdr-core live contract" CI_INTEGRATION_SELF_HOSTED_LABELS "${INTEGRATION_LABELS:-}" 6)
if [[ "$hc" != "$linux" ]]; then
  # prefer read the jobs already, so this is its cached answer
  read -r -a all <<<"$(pool_counts || true)"
  # how many jobs wait, not the longest wait: a job queued less than a second ago, or with no time, waits 0 s
  if (( ${#all[@]} < 12 || all[11] > 0 || all[7] > 0 )); then
    echo "herdr-core live contract: the fastest machines' labels are in use (${all[11]:-unknown} queued, ${all[7]:-unknown} running)" >&2
    hc=$linux
  fi
fi
if [[ "$hc" == "$linux" ]]; then
  hc=${hc_line:-$hosted}
  echo "herdr-core live contract: $hc (not the fastest machines' labels, and never the shared pool)" >&2
fi
echo "hc=$hc"
# Hook kill tests: a CI-only VM when the route found one free for it (route_pull_request), else GitHub-hosted
echo "hook=${hook_line:-$hosted}"
if [[ -n "$hosted_shards" ]]; then echo "hosted_shards=$hosted_shards"; fi

if [[ -n "$winvm_why" ]]; then
  why=$winvm_why
elif ! counts=$(pool_counts); then
  why="could not read the jobs of winvm's label"
elif read -r _ _ _ taken _ <<<"$counts"; (( taken > 0 )); then
  # the read stops at the first run that settles every route, so this is how many it saw, at least one
  why="$taken job(s) of winvm's label already queued or running"
# the read may have taken minutes: the mark is checked again against the clock now
elif now=$(date +%s); (( now - ready > 180 || ready - now > 60 )); then
  why="winvm's runner last said it was waiting $((now - ready))s ago"
else
  echo "Windows: self-hosted $windows_labels (winvm's runner said it was waiting $((now - ready))s ago)" >&2
  echo "windows=$windows_labels"
  exit 0
fi
echo "Windows: windows-latest ($why)" >&2
echo "windows=$windows_hosted"
