import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseWorkflow, root, topLevelTerms, type Job, type Workflow } from "./shell-workflow-rules.ts";

/**
 * A workflow that publishes a build of a commit the release check never saw (release.yml's `--release`) runs the strict
 * gate check on that exact commit first, pending gates included: `bun scripts/release-guards.ts --gates-at "$SHA"` in a
 * read-only job that each of its privileged jobs waits for. Main's tree check lets a pending gate's first half stand
 * alone, so without it a nightly, a site or a bundle could ship that half without its rest.
 */
const dir = join(root, ".github/workflows");
const GATE_RUN = 'bun scripts/release-guards.ts --gates-at "$SHA"';
const checkoutRef = (job: Job): string | undefined => job.steps?.find((step) => step.uses?.startsWith("actions/checkout@"))?.with?.["ref"];

/**
 * Each gated workflow: the read-only job that runs the check, the commit the workflow publishes, and the artifact kinds
 * it ships (scripts/release-gates.ts), so a gate on one kind holds only the workflows that ship it.
 */
const GATED: Record<string, { job: string; published: (workflow: Workflow) => string | undefined; kinds: string }> = {
  // every publishing job of the beta builds needs.pick.outputs.sha: the beta tag installs take the host from, the PTY
  // host and launcher, the desktop beta (which bundles the server) and the Android nightly
  "beta.yml": { job: "pick", published: (workflow) => workflow.jobs["pick"]!.outputs?.["sha"], kinds: "host,desktop,mobile" },
  // the site and its demo, built from apps/web like the hosted client
  "pages.yml": { job: "build", published: (workflow) => checkoutRef(workflow.jobs["build"]!), kinds: "site" },
  "shell-preview.yml": { job: "shell-build", published: (workflow) => checkoutRef(workflow.jobs["shell-build"]!), kinds: "site" },
  // the tag's commit, which every bundle job checks out; ssh, not a job of its own, so no Bun pin is added (bunPins).
  // A remote bundle carries the host server (BUNDLE_PATHSPECS) besides the bridge.
  "remote-bundles.yml": { job: "ssh", published: () => "${{ github.sha }}", kinds: "host,bridge" },
  "relay-deploy.yml": { job: "gates", published: (workflow) => checkoutRef(workflow.jobs["deploy"]!), kinds: "relay" },
};
// a release or Pages write token, or a deploy by command (a Cloudflare token, an App Store Connect API key or a Play service account comes from a secret, not a permission)
const DEPLOYS = /gh release (?:create|upload|edit)\b|\bwrangler\S* (?:pages )?deploy\b|actions\/deploy-pages@|\bxcodebuild -exportArchive\b|\bscripts\/google-play\.ts upload\b/;
const PUBLISH_SCOPES = ["contents", "pages", "packages", "deployments"];
/** Whether a permissions value can publish: a publishing scope that is not read or none, write-all, any other string, or none set (the repository default). */
const canPublish = (permissions: unknown): boolean =>
  permissions === undefined || (typeof permissions === "object" && permissions !== null
    ? Object.entries(permissions).some(([scope, access]) => PUBLISH_SCOPES.includes(scope) && access !== "read" && access !== "none")
    : permissions !== "read-all");
// a job's effective permissions: its own, else its workflow's, else the repository default (canPublish's undefined)
const writeJobs = (workflow: Workflow): string[] => Object.keys(workflow.jobs).filter((id) => canPublish(workflow.jobs[id]!.permissions ?? workflow.permissions));
const publishes = (file: string): boolean => {
  const workflow = parseWorkflow(join(dir, file));
  return DEPLOYS.test(readFileSync(join(dir, file), "utf8")) || canPublish(workflow.permissions) || writeJobs(workflow).length > 0;
};
const runs = (job: Job | undefined, text: string): boolean => (job?.steps ?? []).some((step) => step.run?.includes(text) ?? false);

/** Publishing workflows that only publish what passed the release check: why, and the condition in the file that makes it so. */
const COVERED: Record<string, { why: string; holds: (workflow: Workflow, text: string) => boolean }> = {
  "release.yml": {
    why: "its preflight runs the strict check, --release, and every job that publishes waits for it",
    holds: (workflow) => runs(workflow.jobs["preflight"], 'bun scripts/release-guards.ts --release "$RELEASE_VERSION"') &&
      Object.keys(workflow.jobs).filter((id) => !readOnly(workflow, workflow.jobs[id]!)).every((id) => waitsFor(workflow, id, "preflight")),
  },
  "desktop.yml": {
    why: "attaches only with a vX.Y.Z tag, the files built from refs/tags/<tag>",
    holds: (workflow) => {
      const { build, feed } = workflow.jobs;
      return JSON.stringify(writeJobs(workflow)) === '["attach"]' && waitsFor(workflow, "attach", "feed") && feed?.if === "inputs.tag != ''" &&
        checkoutRef(feed) === "refs/tags/${{ inputs.tag }}" && checkoutRef(build!) === "${{ inputs.tag != '' && format('refs/tags/{0}', inputs.tag) || '' }}" &&
        runs(build, '[[ ! "$RELEASE_TAG" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]]');
    },
  },
  "pty-sidecar-attach.yml": {
    why: "attaches only to a vX.Y.Z tag, the binaries built from refs/tags/<tag>",
    holds: (workflow) => JSON.stringify(writeJobs(workflow)) === '["attach"]' && waitsFor(workflow, "attach", "build") && waitsFor(workflow, "build", "gate") &&
      (workflow.jobs["build"] as Job & { with?: Record<string, string> }).with?.["ref"] === "refs/tags/${{ inputs.tag }}" &&
      runs(workflow.jobs["gate"], '[[ ! "$RELEASE_TAG" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]]'),
  },
  "desktop-rollout.yml": {
    why: "rewrites the update feeds of a published release and uploads nothing else",
    // gh release upload stands only in the shared release_upload (release-upload.test.ts), whose every call names the feeds
    holds: (workflow, text) => JSON.stringify(writeJobs(workflow)) === '["attach"]' && !/gh release (?:create|edit)\b/.test(text) &&
      [...text.matchAll(/^\s*release_upload "(.+)$/gm)].map((match) => match[1]).join() === '$RELEASE_TAG" "$RELEASE_FILES" latest*.yml',
  },
  "ios-testflight.yml": {
    why: "uploads only a vX.Y.Z release tag built from the verified attested commit SHA in an isolated main-only environment",
    holds: (workflow) => {
      const { verify, prepare, upload } = workflow.jobs;
      return JSON.stringify(writeJobs(workflow)) === "[]" &&
        readOnly(workflow, verify!) &&
        readOnly(workflow, prepare!) &&
        waitsFor(workflow, "prepare", "verify") &&
        waitsFor(workflow, "upload", "verify") &&
        waitsFor(workflow, "upload", "prepare") &&
        waitsFor(workflow, "submit", "upload") &&
        upload?.environment === "ios-release" &&
        workflow.jobs["submit"]?.environment === "ios-release" &&
        checkoutRef(verify!) === undefined &&
        checkoutRef(prepare!) === "${{ needs.verify.outputs.sha }}" &&
        checkoutRef(upload!) === "${{ needs.verify.outputs.sha }}" &&
        runs(verify, 'if [ "$RELEASE_REF" != refs/heads/main ]; then') &&
        runs(verify, '[[ ! "$RELEASE_TAG" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]]') &&
        runs(verify, 'gh attestation verify "$dir/dist-shell.tar.gz"') &&
        runs(verify, 'if [ "$attested_sha" != "$tag_sha" ]; then');
    },
  },
  "android-play.yml": {
    why: "releases only a vX.Y.Z release tag built from the verified attested commit SHA in an isolated main-only environment",
    holds: (workflow) => {
      const { verify, prepare, upload } = workflow.jobs;
      return JSON.stringify(writeJobs(workflow)) === "[]" &&
        readOnly(workflow, verify!) &&
        readOnly(workflow, prepare!) &&
        waitsFor(workflow, "prepare", "verify") &&
        waitsFor(workflow, "upload", "verify") &&
        waitsFor(workflow, "upload", "prepare") &&
        upload?.environment === "android-release" &&
        checkoutRef(verify!) === undefined &&
        checkoutRef(prepare!) === "${{ needs.verify.outputs.sha }}" &&
        checkoutRef(upload!) === "${{ needs.verify.outputs.sha }}" &&
        runs(verify, 'if [ "$RELEASE_REF" != refs/heads/main ]; then') &&
        runs(verify, '[[ ! "$RELEASE_TAG" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]]') &&
        runs(verify, 'gh attestation verify "$dir/dist-shell.tar.gz"') &&
        runs(verify, 'if [ "$attested_sha" != "$tag_sha" ]; then');
    },
  },
};
/** Every other workflow: it holds no publishing permission and runs no publishing command. */
const PUBLISHES_NOTHING = [
  "ci-flakes.yml", "ci.yml", "codeql.yml", "deps.yml", "desktop-check.yml", "first-run.yml", "formal-full.yml", "from-zero.yml", "growth-snapshot.yml", "image-text.yml",
  "metrics.yml", "pr-title.yml", "pty-sidecar.yml", "queue-flakes.yml", "release-validate.yml", "remote-bundles-platforms.yml", "render-bench.yml",
  "size-budgets.yml", "skill.yml", "soak.yml", "upgrade-probe.yml", "windows-install.yml", "windows-terminal-qa.yml",
];

const STATUS = /\b(always|cancelled|failure|success)\s*\(/i;
const needsOf = (job: Job): string[] => [job.needs ?? []].flat();
const readOnly = (workflow: Workflow, job: Job): boolean =>
  job.environment === undefined && !JSON.stringify(job).includes("secrets.") && Object.values(job.permissions ?? workflow.permissions ?? { all: "default" }).every((access) => access === "read" || access === "none");

/**
 * Whether `id` runs only after `gate` passed. Without a status function GitHub's implied success() asks every job it
 * needs to have passed; with one, only the needs its condition requires as a top-level `needs.<id>.result == 'success'`
 * count. Each such need must in turn wait for the gate, which is stricter than GitHub, so a pass here is a pass there.
 */
function waitsFor(workflow: Workflow, id: string, gate: string): boolean {
  const job = workflow.jobs[id]!;
  const condition = job.if ?? "";
  const required = STATUS.test(condition)
    ? topLevelTerms(condition).flatMap((term) => /^needs\.([\w-]+)\.result == 'success'$/.exec(term)?.[1] ?? []).filter((need) => needsOf(job).includes(need))
    : needsOf(job);
  return required.some((need) => need === gate || waitsFor(workflow, need, gate));
}

describe("publishing workflows check the release gates on the commit they publish", () => {
  const files = readdirSync(dir).filter((name) => name.endsWith(".yml")).sort();

  it("classifies every workflow once: gated, covered by the release check, or publishing nothing", () => {
    const classified = [...Object.keys(GATED), ...Object.keys(COVERED), ...PUBLISHES_NOTHING];
    expect(classified.slice().sort()).toEqual(files);
    expect(new Set(classified).size).toBe(classified.length);
    expect([...Object.keys(GATED), ...Object.keys(COVERED)].filter((file) => !publishes(file))).toEqual([]);
    expect(PUBLISHES_NOTHING.filter(publishes)).toEqual([]);
  });

  it.each(Object.keys(COVERED))("%s publishes only what passed the release check", (file) => {
    expect([file, COVERED[file]!.why, COVERED[file]!.holds(parseWorkflow(join(dir, file)), readFileSync(join(dir, file), "utf8"))]).toEqual([file, COVERED[file]!.why, true]);
  });

  it("names as write jobs those whose own permissions, else their workflow's, else the repository default, can publish", () => {
    const workflow = (permissions: Workflow["permissions"]): Workflow => ({ on: {}, ...(permissions && { permissions }), jobs: { inherits: {}, reads: { permissions: { contents: "read" } }, writes: { permissions: { contents: "write" } } } });
    expect(writeJobs(workflow({ contents: "write" }))).toEqual(["inherits", "writes"]);
    expect(writeJobs(workflow(undefined))).toEqual(["inherits", "writes"]);
    expect(writeJobs(workflow({ contents: "read" }))).toEqual(["writes"]);
  });

  it("counts a publishing write at the workflow's level as well as a job's, and no permissions as the repository default", () => {
    for (const permissions of [undefined, { contents: "write" }, { pages: "write" }, { packages: "write" }, { deployments: "write" }, { contents: "Write" }, "write-all", "${{ vars.P }}"]) expect([permissions, canPublish(permissions)]).toEqual([permissions, true]);
    for (const permissions of [{ contents: "read" }, { issues: "write", contents: "read" }, { "id-token": "write", attestations: "write" }, "read-all", {}]) expect([permissions, canPublish(permissions)]).toEqual([permissions, false]);
  });

  describe.each(Object.keys(GATED))("%s", (file) => {
    const workflow = parseWorkflow(join(dir, file));
    const { job: gateId, published, kinds } = GATED[file]!;
    const gate = workflow.jobs[gateId]!;

    it("runs --gates-at on the commit it publishes, for the kinds it ships, unconditionally, in a read-only job", () => {
      const steps = (gate.steps ?? []).filter((step) => step.run?.includes("--gates-at"));
      expect(steps.map((step) => [step.run, step.env?.["SHA"], step.if, step["continue-on-error"]])).toEqual([[`${GATE_RUN} --artifact ${kinds}`, published(workflow), undefined, undefined]]);
      expect(published(workflow)).toMatch(/^\$\{\{ .+ \}\}$/);
      expect(gate["continue-on-error"]).toBeUndefined();
      expect(readOnly(workflow, gate)).toBe(true);
    });

    it("holds every privileged job until the check passed", () => {
      const privileged = Object.keys(workflow.jobs).filter((id) => !readOnly(workflow, workflow.jobs[id]!));
      expect(privileged.length).toBeGreaterThan(0);
      expect(privileged.filter((id) => !waitsFor(workflow, id, gateId))).toEqual([]);
    });
  });

  it("finds a privileged job that does not wait for the gate", () => {
    const job = (extra: Partial<Job>): Job => ({ "runs-on": "ubuntu-24.04", ...extra });
    const workflow: Workflow = { on: {}, permissions: { contents: "read" }, jobs: {
      gate: job({}),
      build: job({ needs: "gate" }),
      implied: job({ needs: ["build"], permissions: { contents: "write" } }),
      stated: job({ needs: ["gate", "other"], if: "!cancelled() && needs.gate.result == 'success'" }),
      unstated: job({ needs: ["gate", "other"], if: "!cancelled() && needs.other.result == 'success'" }),
      either: job({ needs: ["gate"], if: "always() && needs.gate.result == 'success' || inputs.force" }),
      other: job({}),
    } };
    expect(["implied", "stated", "unstated", "either", "other"].map((id) => waitsFor(workflow, id, "gate"))).toEqual([true, true, false, false, false]);
    expect(readOnly(workflow, workflow.jobs["implied"]!)).toBe(false);
    expect(readOnly(workflow, job({ environment: "production" }))).toBe(false);
    expect(readOnly(workflow, job({ env: { KEY: "${{ secrets.KEY }}" } }))).toBe(false);
    expect(readOnly(workflow, workflow.jobs["build"]!)).toBe(true);
  });
});
