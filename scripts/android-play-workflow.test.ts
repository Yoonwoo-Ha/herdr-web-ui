import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { backgroundProblems, parseWorkflow, root, runScript, scriptProblems, type Step } from "./shell-workflow-rules.ts";

const workflow = parseWorkflow(join(root, ".github/workflows/android-play.yml"));
const ios = parseWorkflow(join(root, ".github/workflows/ios-testflight.yml"));
const verify = workflow.jobs["verify"]!;
const prepare = workflow.jobs["prepare"]!;
const upload = workflow.jobs["upload"]!;
type Inputs = Record<string, { type?: string; default?: unknown; required?: boolean; options?: string[] }>;
type Secrets = Record<string, { required?: boolean }>;
const triggers = workflow.on as { workflow_dispatch: { inputs: Inputs }; workflow_call: { inputs: Inputs; secrets: Secrets } };
const step = (steps: Step[] | undefined, name: string): Step => {
  const found = steps?.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no step named ${name}`);
  return found;
};
const SECRETS = ["ANDROID_GOOGLE_SERVICES_JSON", "ANDROID_UPLOAD_KEYSTORE", "ANDROID_UPLOAD_KEY_ALIAS", "ANDROID_UPLOAD_KEY_PASSWORD", "ANDROID_UPLOAD_STORE_PASSWORD", "PLAY_SERVICE_ACCOUNT_JSON"];

describe("android-play.yml", () => {
  test("isolates release verification and package installation from the upload key and Play credentials", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    // one group for every tag: a second run's Play edit would end the open edit of one still uploading
    expect(workflow.concurrency).toEqual({ group: "android-play", "cancel-in-progress": false });
    expect([verify, prepare, upload].map((job) => job["runs-on"])).toEqual(["ubuntu-24.04", "ubuntu-24.04", "ubuntu-24.04"]);
    expect(scriptProblems(workflow)).toEqual([]);
    for (const [name, job] of Object.entries(workflow.jobs)) expect(backgroundProblems(name, job)).toEqual([]);

    for (const job of [verify, prepare]) {
      expect(job.environment).toBeUndefined();
      expect(JSON.stringify(job)).not.toContain("secrets.");
    }
    expect(verify.steps?.some((candidate) => candidate.uses?.startsWith("actions/checkout@"))).toBe(false);
    expect(upload.environment).toBe("android-release");
    expect(upload.permissions).toEqual({});
    expect(upload.needs).toEqual(["verify", "prepare"]);
    expect(upload.steps?.some((candidate) => /\bbun install\b|\bcap sync\b/.test(candidate.run ?? ""))).toBe(false);
    expect([...new Set(JSON.stringify(upload).match(/secrets\.\w+/g))].sort()).toEqual(SECRETS.map((name) => `secrets.${name}`));
    expect(upload.steps?.[0]?.name).toBe("Check Android release credentials");
    expect(Object.keys(upload.steps?.[0]?.env ?? {}).sort()).toEqual([...SECRETS].sort());
    expect(upload.steps?.[0]?.run).toContain("for name in ANDROID_UPLOAD_KEYSTORE ANDROID_UPLOAD_STORE_PASSWORD ANDROID_UPLOAD_KEY_ALIAS ANDROID_UPLOAD_KEY_PASSWORD ANDROID_GOOGLE_SERVICES_JSON PLAY_SERVICE_ACCOUNT_JSON; do");
  });

  test("verifies the release exactly as the iOS workflow does", () => {
    const name = "Verify release and download attested shell";
    expect(step(verify.steps, name).run).toBe(step(ios.jobs["verify"]!.steps, name).run);
    expect(step(prepare.steps, "Build the pages with the verified release shell and sync them into Android").run).toBe("bun run build:web && bunx cap sync android");
    for (const job of [prepare, upload]) {
      expect(job.steps?.find((candidate) => candidate.uses?.startsWith("actions/checkout@"))?.with?.["ref"]).toBe("${{ needs.verify.outputs.sha }}");
    }
  });

  test("ships only the newest published release, so a retried older one cannot go out over it", async () => {
    const run = step(verify.steps, "Verify release and download attested shell").run ?? "";
    const guard = /newest=\$\(gh release list [^|]*\|([\s\S]*?\n\s*fi\n)/.exec(run);
    expect(guard).not.toBeNull();
    const pick = async (tags: string[], tag: string) => {
      const dir = mkdtempSync(join(tmpdir(), "store-newest-release-"));
      try {
        return await runScript(`newest=$(printf '%s\\n' $TAGS |${guard![1]}`, dir, { TAGS: tags.join(" "), RELEASE_TAG: tag });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    expect((await pick(["v0.5.9", "v0.5.18", "v0.5.10", "desktop-v9.9.9"], "v0.5.18")).code).toBe(0);
    const older = await pick(["v0.5.19", "v0.5.18", "v0.4.99"], "v0.5.18");
    expect(older.code).not.toBe(0);
    expect(older.output).toContain("v0.5.18 is not the newest release (v0.5.19)");
    expect((await pick(["v1.0.0", "v0.10.0"], "v0.10.0")).code).not.toBe(0);
  });

  test("takes the same inputs from Actions and from Release, on the internal track unless told otherwise", () => {
    const { workflow_dispatch: dispatch, workflow_call: call } = triggers;
    expect(Object.keys(dispatch.inputs)).toEqual(["tag", "version_code", "version_name", "track", "release_notes", "release_notes_ko"]);
    expect(Object.keys(call.inputs)).toEqual(Object.keys(dispatch.inputs));
    expect(dispatch.inputs["track"]).toMatchObject({ type: "choice", options: ["internal", "production"], default: "internal" });
    expect(call.inputs["track"]).toMatchObject({ type: "string", default: "internal" });
    for (const inputs of [dispatch.inputs, call.inputs]) expect([inputs["release_notes"]?.default, inputs["release_notes_ko"]?.default]).toEqual(["Bug fixes and stability improvements.", "버그 수정 및 안정성 개선."]);
    expect(Object.keys(triggers.workflow_call.secrets).sort()).toEqual([...SECRETS].sort());
    expect(Object.values(triggers.workflow_call.secrets).every((secret) => secret.required === false)).toBe(true);
  });

  test("signs through Gradle with the upload properties, versioned from Play, and uploads with the workflow's own script", () => {
    const tools = upload.steps?.find((candidate) => candidate.with?.["path"] === "store-tools");
    expect(tools?.with as unknown).toEqual({ ref: "${{ github.sha }}", path: "store-tools", "persist-credentials": false, "sparse-checkout": "scripts/google-play.ts\nscripts/store-api.ts\n", "sparse-checkout-cone-mode": false });
    const secrets = step(upload.steps, "Write the upload key, Firebase config and Play credentials");
    expect(secrets.run).toContain('bun store-tools/scripts/google-play.ts upload-properties "$dir/upload.properties" "$dir/upload.jks"');
    expect(secrets.run).not.toContain('> "$dir/upload.properties"');
    const version = step(upload.steps, "Pick versionCode and versionName from Google Play");
    expect(version.run).toBe('bun store-tools/scripts/google-play.ts version "$MOBILE_ROOT/android/app/build.gradle"');
    expect([version.env?.["TRACK"], version.env?.["RELEASE_TAG"], version.env?.["GH_TOKEN"]]).toEqual(["${{ inputs.track }}", "${{ inputs.tag }}", "${{ github.token }}"]);
    const build = step(upload.steps, "Build the signed app bundle");
    expect(build.env).toEqual({ OVIS_UPLOAD_PROPERTIES: "${{ runner.temp }}/android-signing/upload.properties", OVIS_GOOGLE_SERVICES: "${{ runner.temp }}/android-signing/google-services.json" });
    expect(build.run).toContain('export JAVA_HOME="$JAVA_HOME_21_X64"');
    expect(build.run).toContain("./gradlew --no-daemon bundleRelease");
    const send = step(upload.steps, "Upload to Google Play");
    expect(send.run).toBe('bun store-tools/scripts/google-play.ts upload "$MOBILE_ROOT/android/app/build/outputs/bundle/release/app-release.aab"');
    expect(send.env?.["VERSION_CODE"]).toBe("${{ steps.version.outputs.version_code }}");
    // the track as the version step saw it, compared again before the track changes
    expect(send.env?.["TRACK_STATE"]).toBe("${{ steps.version.outputs.track_state }}");
    // a tag already released, completed (a retry after a commit whose answer was lost), builds and uploads nothing
    for (const name of ["Build the signed app bundle", "Verify the bundle's signer and carried shell", "Upload to Google Play"]) {
      expect(step(upload.steps, name).if).toBe("steps.version.outputs.done != 'true'");
    }
    expect([send.env?.["TRACK"], send.env?.["RELEASE_TAG"], send.env?.["GH_TOKEN"]]).toEqual(["${{ inputs.track }}", "${{ inputs.tag }}", "${{ github.token }}"]);
    const cleanup = step(upload.steps, "Clean up signing credentials");
    expect([cleanup.if, cleanup.run]).toEqual(["always()", 'rm -rf "$RUNNER_TEMP/android-signing"']);
  });

  test("the bundle check refuses a carried shell that differs from the prepared one", async () => {
    const run = step(upload.steps, "Verify the bundle's signer and carried shell").run ?? "";
    const match = /(bun -e '[\s\S]*')\s*$/.exec(run);
    expect(match).not.toBeNull();
    const TAG = "v0.5.17";
    const SHA = "7ebb01a41f053f16f92812e54d2b558cffd93cd2";
    const DIGEST = "8333b4d8036ae33cc9508dcb12cfa2f5455029f3c1a9533b855664da23da5e51";
    const provenance = `${JSON.stringify({ source: "release", tag: TAG, sha256: DIGEST, revision: SHA, dirty: false })}\n`;
    const files: Record<string, string> = { "shell/index.html": "<!doctype html>", "shell/assets/app.js": "ok", "shell-policy.json": "{}\n", "shell-provenance.json": provenance };
    const check = async (change: (assets: string) => void): Promise<number> => {
      const dir = mkdtempSync(join(tmpdir(), "android-bundle-verify-"));
      try {
        const assets = join(dir, "base/assets");
        for (const [rel, body] of Object.entries(files)) {
          mkdirSync(dirname(join(assets, rel)), { recursive: true });
          writeFileSync(join(assets, rel), body);
        }
        const manifest = join(dir, "expected.json");
        writeFileSync(manifest, JSON.stringify({ files: Object.fromEntries(Object.entries(files).map(([rel, body]) => [rel, createHash("sha256").update(body).digest("hex")])) }));
        change(assets);
        return (await runScript(match![1]!, dir, { ASSETS: assets, EXPECTED_MANIFEST: manifest, RELEASE_TAG: TAG, SHELL_SHA256: DIGEST, EXPECTED_SHA: SHA })).code;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    expect(await check(() => {})).toBe(0);
    expect(await check((assets) => writeFileSync(join(assets, "shell/assets/app.js"), "tampered"))).not.toBe(0);
    expect(await check((assets) => writeFileSync(join(assets, "shell/extra.js"), "extra"))).not.toBe(0);
    expect(await check((assets) => rmSync(join(assets, "shell-policy.json")))).not.toBe(0);
  });
});
