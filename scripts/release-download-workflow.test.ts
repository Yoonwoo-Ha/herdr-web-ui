import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { root, workflowAndActionFiles, type Job, type Step, type Workflow } from "./shell-workflow-rules.ts";

const actionlint = "bun ./scripts/actionlint-asset.ts";
const bundle = "bun ./scripts/remote-bundle-assets.ts";
const allowed: Record<string, string> = {
  "ci.yml/fast/Pinned actionlint": actionlint,
  "release-validate.yml/fast/Pinned actionlint": actionlint,
  "remote-bundles.yml/bundle/Pinned bundle herdr": bundle,
  "remote-bundles.yml/bundle-linux/Pinned bundle herdr": bundle,
  "remote-bundles.yml/ssh/Pinned bundle herdr": bundle,
  "remote-bundles-platforms.yml/bundle/Pinned bundle herdr": bundle,
  "setup-ci/action.yml/composite/Fetch released Rust PTY host": "bash ./scripts/ci-pty-host.sh",
  "setup-ci/action.yml/composite/Install checksum-pinned herdr 0.9.3": [
    "release_token=${GITHUB_TOKEN-}",
    "export -n release_token",
    "unset GITHUB_TOKEN",
    'mkdir -p "$RUNNER_TEMP/herdr-bin"',
    'GITHUB_TOKEN="$release_token" bun ./scripts/release-asset.ts https://github.com/herdrdev/herdr/releases/download/v0.9.3/herdr-linux-x86_64 "$RUNNER_TEMP/herdr-bin/herdr"',
    'echo "18a8dc65f1c2fa485884344356dea1cfd911c6f06cf46fa78e193f4087f4dba7  $RUNNER_TEMP/herdr-bin/herdr" | sha256sum --check',
    'chmod +x "$RUNNER_TEMP/herdr-bin/herdr"',
    'echo "$RUNNER_TEMP/herdr-bin" >> "$GITHUB_PATH"',
  ].join("\n"),
  "ci.yml/browser-other/Pinned ffmpeg for the relay media run": "bash scripts/ci-ffmpeg.sh --pinned",
  "soak.yml/soak/Pinned ffmpeg for the relay media run": "bash scripts/ci-ffmpeg.sh --pinned",
  "windows-terminal-qa.yml/qa/Install checksum-pinned herdr 0.9.3": [
    "$zip = Join-Path $env:RUNNER_TEMP 'herdr-windows-x86_64.zip'",
    "$dir = Join-Path $env:RUNNER_TEMP 'herdr-bin'",
    "bun ./scripts/release-asset.ts https://github.com/herdrdev/herdr/releases/download/v0.9.3/herdr-windows-x86_64.zip $zip",
    "if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
    "$hash = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()",
    "if ($hash -ne 'c75b1fa49f7a3ba4b8b11789912a6147e4214a3b6fd3556d0f80076c8887d795') {",
    '  Write-Output "::error::herdr-windows-x86_64.zip has SHA-256 $hash, not the pinned one."',
    "  exit 1",
    "}",
    "Expand-Archive -Path $zip -DestinationPath $dir",
    "$dir | Out-File -Append -Encoding utf8 $env:GITHUB_PATH",
  ].join("\n"),
};

const files = workflowAndActionFiles()
  .filter((path) => /^\.github\/(?:workflows\/[^/]+|actions\/.+\/action)\.ya?ml$/i.test(path))
  .map((path) => [
    path.replace(/^\.github\/(?:workflows|actions)\//, ""),
    Bun.YAML.parse(readFileSync(join(root, path), "utf8")) as Partial<Workflow> & { runs?: { steps?: Step[] } },
  ] as const);

// This command allow-list covers the job token explicitly given to release downloads as env.GITHUB_TOKEN.
// Other references to the same credential (including action inputs) are inventoried separately below.
test("the GitHub job token given to release downloads is step-local and runs only reviewed download commands", () => {
  const hasToken = (env: Step["env"]) => Boolean(env?.["GITHUB_TOKEN"]);
  const actual: [string, string | undefined][] = [];
  for (const [name, task] of files) {
    expect(hasToken(task.env), name).toBe(false);
    const jobs: Record<string, Job> = task.jobs ?? { composite: { steps: task.runs?.steps ?? [] } };
    for (const [job, data] of Object.entries(jobs)) {
      expect(hasToken(data.env), `${name}/${job}`).toBe(false);
      for (const step of data.steps ?? []) {
        if (!hasToken(step.env)) continue;
        const label = `${name}/${job}/${step.name ?? step.id ?? "(unnamed)"}`;
        expect(step.uses, label).toBeUndefined();
        expect(step["working-directory"], label).toBeUndefined();
        const { shell } = step as Step & { shell?: string };
        expect(shell, label).toBe(name === "windows-terminal-qa.yml" ? "pwsh" : name === "setup-ci/action.yml" ? "bash" : undefined);
        expect(step.env, label).toEqual({
          GITHUB_TOKEN: "${{ github.token }}",
          ...(step.name === "Fetch released Rust PTY host" ? {
            REPOSITORY: "${{ github.repository }}",
            PTY_TREE: "${{ steps.pty-trees.outputs.pty }}",
            LAUNCHER_TREE: "${{ steps.pty-trees.outputs.launcher }}",
          } : {}),
          ...(label === "ci.yml/browser-other/Pinned ffmpeg for the relay media run" ? {
            FFMPEG_PREBAKED: "/opt/ffmpeg-static/b6.1.1/ffmpeg.gz",
          } : {}),
        });
        actual.push([label, step.run?.trim()]);
      }
    }
  }
  expect(actual.sort(([left], [right]) => left.localeCompare(right))).toEqual(Object.entries(allowed).sort(([left], [right]) => left.localeCompare(right)));
});

// Existing non-download uses, each allowed only at this step's env.GH_TOKEN.
const otherUses = [
  "android-play.yml/verify/Verify release and download attested shell",
  "android-play.yml/upload/Pick versionCode and versionName from Google Play",
  "android-play.yml/upload/Upload to Google Play",
  "beta.yml/pick/Pick the beta version",
  "beta.yml/pick/Find the nightly APK",
  "beta.yml/pick/Find the Rust PTY host",
  "beta.yml/host-publish/Attach the binaries to their crate trees' prerelease",
  "beta.yml/tag/Tag the beta",
  "beta.yml/desktop-publish/Upload to the desktop-beta prerelease",
  "beta.yml/android-publish/Upload to the android-nightly prerelease",
  "ci-flakes.yml/report/Update the CI flakes issue",
  "ci-flakes.yml/report/Write the flake ledger's daily report",
  "ci.yml/changes/Choose the Linux runners",
  "ci.yml/changes/Find the last main commit CI passed",
  "ci.yml/changes/Find the merge queue run that passed this commit",
  "ci.yml/verdict/Check the pull request's current title and description",
  "desktop-rollout.yml/plan/Work out the release's share",
  "desktop-rollout.yml/attach/Replace the release's update feeds",
  "desktop.yml/attach/Attach the desktop app to the release",
  "desktop.yml/feed/Read the release's files",
  "ios-testflight.yml/verify/Verify release and download attested shell",
  "ios-testflight.yml/upload/Prepare signing keychain, build number and App Store profiles",
  "ios-testflight.yml/submit/Wait for the build and submit it for review",
  "metrics.yml/report/Update the daily throughput issue",
  "metrics.yml/report/Update the weekly CI report issue",
  "pages.yml/current/Check the built commit is main's head",
  "pages.yml/deploy/Verify deployment SHA is current",
  "pty-sidecar-attach.yml/attach/Attach the Rust PTY host to the release",
  "pty-sidecar-attach.yml/prepare/Stage the Rust PTY host for the release",
  "queue-flakes.yml/import/Fold pr-merge's flakes.log in",
  "queue-flakes.yml/import/Fold the old tracking issue in and close it",
  "queue-flakes.yml/record/Look for anything to record",
  "queue-flakes.yml/record/Record the run's flakes in the ledger",
  "relay-deploy.yml/changes/Compare with the newest deploy's receipt",
  "release-validate.yml/reuse/Ask whether main's CI already passed this commit",
  "release-validate.yml/render/Find the last published Ovis release",
  "release.yml/publish/Publish the validated commit",
  "release.yml/shell-attach/Attach the shell tarball and its SHA-256 to the release",
  "release.yml/shell-deploy/Fetch the previous release's shell",
  "remote-bundles.yml/release/Publish versioned bundles",
  "shell-preview.yml/shell-deploy/Fetch the previous release's shell",
];

function tokenReferences(value: unknown, at: string, steps = false): string[] {
  if (typeof value === "string") {
    // An `if:` can use an expression without `${{ }}`, so scan the whole YAML scalar.
    const references = value.match(/\b(?:github\s*(?:\.\s*token\b|\[\s*['"]token['"]\s*\])|secrets\s*(?:\.\s*GITHUB_TOKEN\b|\[\s*['"]GITHUB_TOKEN['"]\s*\]))/gi) ?? [];
    return references.map(() => `${at} = ${value}`);
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => {
      const step = entry as Step | null;
      const part = steps && step ? step.name ?? step.id ?? index : index;
      return tokenReferences(entry, `${at}/${part}`);
    });
  }
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, item]) => [
      ...tokenReferences(key, `${at}/(key)`),
      ...tokenReferences(item, `${at}/${key}`, key === "steps"),
    ]);
  }
  return [];
}

test("every explicit GitHub job-token reference is inventoried, including action inputs and environment aliases", () => {
  const actual = files.flatMap(([file, config]) => tokenReferences(config, file));
  const location = (step: string, variable: string) => {
    if (step.startsWith("setup-ci/action.yml/composite/")) {
      return `${step.replace("/composite/", "/runs/steps/")}/env/${variable}`;
    }
    const [file, job, ...name] = step.split("/");
    return `${file}/jobs/${job}/steps/${name.join("/")}/env/${variable}`;
  };
  const expected = [
    ...Object.keys(allowed).map((step) => location(step, "GITHUB_TOKEN")),
    ...otherUses.map((step) => location(step, "GH_TOKEN")),
  ].map((field) => `${field} = \${{ github.token }}`);
  expect(actual.sort()).toEqual(expected.sort());
});

test("the job-token inventory sees action inputs, aliases and implicit conditions", () => {
  const input = "${{ github.token }}";
  const alias = "${{ inputs.use_token && secrets['GITHUB_TOKEN'] || '' }}";
  const condition = "secrets.GITHUB_TOKEN != ''";
  expect(tokenReferences({ with: { token: input }, env: { OTHER: alias }, if: condition }, "step"))
    .toEqual([`step/with/token = ${input}`, `step/env/OTHER = ${alias}`, `step/if = ${condition}`]);
});
