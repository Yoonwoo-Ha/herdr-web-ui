import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { backgroundProblems, parseWorkflow, root, runScript, scriptProblems } from "./shell-workflow-rules.ts";

const WORKFLOW_PATH = join(root, ".github/workflows/ios-testflight.yml");
const SCHEME_PATH = join(root, "apps/mobile/ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme");
const workflow = parseWorkflow(WORKFLOW_PATH);
const verify = workflow.jobs["verify"]!;
const prepare = workflow.jobs["prepare"]!;
const upload = workflow.jobs["upload"]!;
const submit = workflow.jobs["submit"]!;
const STORE_TOOLS = { ref: "${{ github.sha }}", path: "store-tools", "persist-credentials": false, "sparse-checkout-cone-mode": false };
type Inputs = Record<string, { type?: string; default?: unknown; required?: boolean }>;
type Secrets = Record<string, { required?: boolean }>;
const triggers = workflow.on as { workflow_dispatch: { inputs: Inputs }; workflow_call: { inputs: Inputs; secrets: Secrets } };

describe("ios-testflight.yml", () => {
  test("isolates release verification and package installation from signing credentials", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(verify["runs-on"]).toBe("ubuntu-24.04");
    expect(prepare["runs-on"]).toBe("macos-15");
    expect(upload["runs-on"]).toBe("macos-15");
    expect(scriptProblems(workflow)).toEqual([]);
    for (const [name, job] of Object.entries(workflow.jobs)) {
      expect(backgroundProblems(name, job)).toEqual([]);
    }

    // verify and prepare hold zero secrets and no deployment environment
    expect(verify.environment).toBeUndefined();
    expect(prepare.environment).toBeUndefined();
    expect(JSON.stringify(verify)).not.toContain("secrets.");
    expect(JSON.stringify(prepare)).not.toContain("secrets.");
    expect(verify.steps?.some((step) => step.uses?.startsWith("actions/checkout@"))).toBe(false);

    // upload runs strictly in the dedicated main-only environment, waits for verify + prepare,
    // never reuses desktop notarization secrets, and never runs bun install or Swift tests
    expect(upload.environment).toBe("ios-release");
    expect(upload.permissions).toEqual({});
    expect(upload.needs).toEqual(["verify", "prepare"]);
    expect(JSON.stringify(upload)).not.toContain("MAC_NOTARY");
    expect(upload.steps?.some((step) => /\bbun install\b/.test(step.run ?? ""))).toBe(false);
    expect(upload.steps?.some((step) => /check\.sh/.test(step.run ?? ""))).toBe(false);
    const credentialCheck = upload.steps?.[0];
    expect(credentialCheck?.name).toBe("Check iOS release credentials");
    expect(Object.keys(credentialCheck?.env ?? {}).sort()).toEqual(["IOS_ASC_ISSUER_ID", "IOS_ASC_KEY_ID", "IOS_ASC_KEY_P8", "IOS_DIST_CERT_P12", "IOS_DIST_CERT_P12_PASSWORD"]);
    expect(credentialCheck?.run).toContain('if [ -z "$IOS_ASC_KEY_P8" ] || [ -z "$IOS_ASC_KEY_ID" ] || [ -z "$IOS_ASC_ISSUER_ID" ]; then');
    expect(credentialCheck?.run).toContain('if [ -z "$IOS_DIST_CERT_P12" ] || [ -z "$IOS_DIST_CERT_P12_PASSWORD" ]; then');

    // submit waits for the upload on a Linux runner in the same environment, and installs nothing
    expect(submit["runs-on"]).toBe("ubuntu-24.04");
    expect(submit.environment).toBe("ios-release");
    expect(submit.permissions).toEqual({});
    expect(submit.needs).toBe("upload");
    expect(submit.if).toBe("inputs.submit_for_review");
    expect(submit.steps?.some((step) => /\bbun install\b/.test(step.run ?? ""))).toBe(false);
    expect(Object.keys(workflow.jobs)).toEqual(["verify", "prepare", "upload", "submit"]);
  });

  test("takes the same inputs from Actions and from Release, with submission off and the release notes defaulted", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch", "workflow_call"]);
    const dispatch = triggers.workflow_dispatch.inputs;
    const call = triggers.workflow_call.inputs;
    expect(Object.keys(call)).toEqual(Object.keys(dispatch));
    expect(Object.keys(dispatch)).toEqual(["tag", "version", "build_number", "upload", "submit_for_review", "release_notes", "release_notes_ko"]);
    for (const inputs of [dispatch, call]) {
      expect(inputs["submit_for_review"]).toMatchObject({ type: "boolean", default: false });
      expect(inputs["upload"]).toMatchObject({ type: "boolean", default: true });
      expect(inputs["release_notes"]?.default).toBe("Bug fixes and stability improvements.");
      expect(inputs["release_notes_ko"]?.default).toBe("버그 수정 및 안정성 개선.");
      expect(inputs["tag"]?.required).toBe(true);
    }
    expect(Object.keys(triggers.workflow_call.secrets).sort()).toEqual(["IOS_ASC_ISSUER_ID", "IOS_ASC_KEY_ID", "IOS_ASC_KEY_P8", "IOS_DIST_CERT_P12", "IOS_DIST_CERT_P12_PASSWORD"]);
    expect(Object.values(triggers.workflow_call.secrets).every((secret) => secret.required === false)).toBe(true);
  });

  test("runs one at a time for the app, and ships only the newest published release", async () => {
    // two runs would pick the same version and build number on App Store Connect
    expect(workflow.concurrency).toEqual({ group: "ios-testflight", "cancel-in-progress": false });

    const run = verify.steps?.find((step) => step.name === "Verify release and download attested shell")?.run ?? "";
    const guard = /newest=\$\(gh release list [^|]*\|([\s\S]*?\n\s*fi\n)/.exec(run);
    expect(guard).not.toBeNull();
    const pick = async (tags: string[], tag: string) => {
      const dir = mkdtempSync(join(tmpdir(), "ios-newest-release-"));
      try {
        return await runScript(`newest=$(printf '%s\\n' $TAGS |${guard![1]}`, dir, { TAGS: tags.join(" "), RELEASE_TAG: tag });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    expect((await pick(["v0.5.9", "v0.5.18", "v0.5.10", "remote-v62"], "v0.5.18")).code).toBe(0);
    const older = await pick(["v0.5.19", "v0.5.18", "v0.4.99"], "v0.5.18");
    expect(older.code).not.toBe(0);
    expect(older.output).toContain("v0.5.18 is not the newest release (v0.5.19)");
    expect((await pick(["v1.0.0", "v0.10.0"], "v0.10.0")).code).not.toBe(0);
  });

  test("selects Xcode 26, checks iOS SDK >= 26, and locks SwiftPM resolution on both macOS jobs", () => {
    for (const job of [prepare, upload]) {
      const select = job.steps?.find((step) => step.name === "Select Xcode 26 and verify iOS SDK");
      expect(select?.run).toContain("/Applications/Xcode_26*.app");
      expect(select?.run).toContain("xcrun --sdk iphoneos --show-sdk-version");
      expect(select?.run).toContain('"$major" -lt 26');
    }

    const resolveStep = prepare.steps?.find((step) => step.name === "Resolve Swift package dependencies");
    expect(resolveStep?.run).toContain("xcodebuild -resolvePackageDependencies");
    const unsignedArchive = prepare.steps?.find((step) => step.name === "Unsigned archive verification (upload=false)");
    const signedArchive = upload.steps?.find((step) => step.name === "Archive iOS app and verify archived shell");
    expect(unsignedArchive?.run).toContain("-onlyUsePackageVersionsFromResolvedFile");
    expect(signedArchive?.run).toContain("-onlyUsePackageVersionsFromResolvedFile");
  });

  test("checks out the verified immutable commit SHA, and the store scripts from the workflow's own commit", () => {
    for (const job of [prepare, upload]) {
      const checkout = job.steps?.find((step) => step.uses?.startsWith("actions/checkout@"));
      expect(checkout?.with?.["ref"]).toBe("${{ needs.verify.outputs.sha }}");
      expect(checkout?.with?.["persist-credentials"] as unknown).toBe(false);
    }

    // the App Store Connect and signing scripts come from the workflow's own commit, nothing else of it
    const tools = (job: typeof upload) => job.steps?.filter((step) => step.uses?.startsWith("actions/checkout@") && step.with?.["path"] === "store-tools") ?? [];
    expect(tools(upload).map((step) => step.with as unknown)).toEqual([{ ...STORE_TOOLS, "sparse-checkout": "scripts/app-store-connect.ts\nscripts/ios-manual-signing.ts\nscripts/store-api.ts\n" }]);
    expect(tools(submit).map((step) => step.with as unknown)).toEqual([{ ...STORE_TOOLS, "sparse-checkout": "scripts/app-store-connect.ts\nscripts/store-api.ts\n" }]);
  });

  test("signs by hand with the required distribution certificate and fetched profiles, never automatic signing", () => {
    const prepCreds = upload.steps?.find((step) => step.name === "Prepare signing keychain, build number and App Store profiles");
    expect(Object.keys(prepCreds?.env ?? {}).sort()).toEqual(["APPLE_TEAM_ID", "APP_BUILD", "APP_VERSION", "GH_TOKEN", "IOS_ASC_ISSUER_ID", "IOS_ASC_KEY_ID", "IOS_ASC_KEY_P8", "IOS_DIST_CERT_P12", "IOS_DIST_CERT_P12_PASSWORD", "PROJECT_VERSION", "RELEASE_TAG", "SUBMIT"]);
    // the version input overrides; else the project's, its patch raised past App Store Connect's (app-store-connect.ts)
    expect(prepCreds?.env?.["APP_VERSION"]).toBe("${{ inputs.version }}");
    expect(prepCreds?.env?.["PROJECT_VERSION"]).toBe("${{ needs.prepare.outputs.version }}");
    expect(prepCreds?.env?.["SUBMIT"]).toBe("${{ inputs.submit_for_review }}");
    expect(prepCreds?.env?.["APP_BUILD"]).toBe("${{ inputs.build_number }}");
    expect(prepCreds?.run).toContain("bun store-tools/scripts/app-store-connect.ts prepare");
    expect(JSON.stringify(workflow)).not.toContain("allowProvisioningUpdates");
    expect(JSON.stringify(workflow)).not.toContain("IOS_DEV_CERT");

    const signing = upload.steps?.find((step) => step.name === "Sign the Release configurations by hand in this checkout");
    expect(signing?.run).toBe('bun store-tools/scripts/ios-manual-signing.ts "$MOBILE_ROOT/ios/App/App.xcodeproj/project.pbxproj" "$RUNNER_TEMP/ExportOptions.plist"');
    expect(signing?.env?.["APP_PROFILE"]).toBe("${{ steps.asc.outputs.app_profile }}");
    expect(signing?.env?.["NOTIFICATIONS_PROFILE"]).toBe("${{ steps.asc.outputs.notifications_profile }}");

    const archive = upload.steps?.find((step) => step.name === "Archive iOS app and verify archived shell");
    expect(archive?.run).toContain('"OTHER_CODE_SIGN_FLAGS=--keychain $KEYCHAIN"');
    expect([archive?.env?.["APP_VERSION"], archive?.env?.["APP_BUILD"]]).toEqual(["${{ steps.asc.outputs.version }}", "${{ steps.asc.outputs.build_number }}"]);
    const exportStep = upload.steps?.find((step) => step.name === "Upload to TestFlight");
    expect(exportStep?.run).toContain('-exportOptionsPlist "$RUNNER_TEMP/ExportOptions.plist"');
    expect(exportStep?.run).toContain('-authenticationKeyPath "$KEY_PATH"');
    expect(upload.outputs).toEqual({ version: "${{ steps.asc.outputs.version }}", build_number: "${{ steps.asc.outputs.build_number }}" });
    expect(JSON.stringify(upload).match(/needs\.prepare\.outputs\.version/g)).toHaveLength(1);

    const submitting = submit.steps?.find((step) => step.name === "Wait for the build and submit it for review");
    expect(submitting?.run).toBe("bun store-tools/scripts/app-store-connect.ts submit");
    expect([submitting?.env?.["APP_VERSION"], submitting?.env?.["APP_BUILD"]]).toEqual(["${{ needs.upload.outputs.version }}", "${{ needs.upload.outputs.build_number }}"]);
    // each job that changes App Store Connect asks again whether its tag is still the newest release: a re-run skips verify
    for (const env of [prepCreds?.env, submitting?.env]) expect([env?.["RELEASE_TAG"], env?.["GH_TOKEN"]]).toEqual(["${{ inputs.tag }}", "${{ github.token }}"]);
    expect(submitting?.env?.["RELEASE_NOTES_KO"]).toBe("${{ inputs.release_notes_ko }}");

    const cleanup = upload.steps?.find((step) => step.name === "Clean up signing credentials");
    expect(cleanup?.if).toBe("always()");
    expect(cleanup?.run).toContain('rm -rf "$RUNNER_TEMP/asc"');
    expect(cleanup?.run).toContain('rm -f "$HOME/Library/MobileDevice/Provisioning Profiles/$name"');
    expect(cleanup?.run).toContain('security delete-keychain "$RUNNER_TEMP/ovis-ios-build.keychain-db"');
  });

  test("both archive checks accept the pages that Carry the shell renames, including the 0.5.19 page", () => withTempDir("ios-shell-pages-", async (dir) => {
    const manifest = prepare.steps!.find((step) => step.name === "Compute expected bundled-shell manifest")!.run!;
    const checks = [
      prepare.steps!.find((step) => step.name === "Unsigned archive verification (upload=false)")!,
      upload.steps!.find((step) => step.name === "Archive iOS app and verify archived shell")!,
    ].map((step) => /bun -e '[^']+'/.exec(step.run!)![0]);
    const app = join(dir, "App.app"), bundled = join(dir, "bundled-shell");
    const env = {
      MOBILE_ROOT: dir, ARCHIVE_APP: app, EXPECTED_MANIFEST: join(dir, "expected-bundled-shell.json"),
      CARRY: join(root, "apps/mobile/ios/carry-shell.sh"), RELEASE_TAG: "v0.6.0", SHELL_SHA256: "a".repeat(64), EXPECTED_SHA: "b".repeat(40),
    };
    mkdirSync(app);
    mkdirSync(join(bundled, "shell/assets"), { recursive: true });
    writeFileSync(join(bundled, "shell-provenance.json"), JSON.stringify({
      source: "release", tag: env.RELEASE_TAG, sha256: env.SHELL_SHA256, revision: env.EXPECTED_SHA, dirty: false,
    }));
    writeFileSync(join(bundled, "shell-policy.json"), "{}");
    writeFileSync(join(bundled, "shell/assets/next.html"), "asset");
    // Start with the original two pages, then add the new screens and finally the older PC's page.
    for (const page of ["index", "render", "next", "before"]) {
      writeFileSync(join(bundled, "shell", page + ".html"), page);
      if (page === "index") continue;
      const packed = await runScript(manifest + '\nsh "$CARRY" bundled "$MOBILE_ROOT/bundled-shell" "$ARCHIVE_APP" build', dir, env);
      expect(packed.code, packed.output).toBe(0);
      for (const check of checks) {
        const verified = await runScript(check, dir, env);
        expect(verified.code, verified.output).toBe(0);
      }
    }
    writeFileSync(join(app, "bundled-shell/shell/before.shellpage"), "changed");
    for (const check of checks) expect((await runScript(check, dir, env)).code).not.toBe(0);
  }));

  test("archive provenance verifier rejects invalid metadata and stray html even with matching manifests, and rejects tampered assets", async () => {
    const archiveStep = (upload.steps ?? []).find((step) => step.name === "Archive iOS app and verify archived shell");
    expect(archiveStep).toBeDefined();
    const match = /bun -e '([\s\S]*?)'\n\s*built_version=/.exec(archiveStep?.run ?? "");
    expect(match).not.toBeNull();
    const verifier = `bun -e '${match![1]}'`;

    const TAG = "v0.5.17";
    const SHA = "7ebb01a41f053f16f92812e54d2b558cffd93cd2";
    const DIGEST = "8333b4d8036ae33cc9508dcb12cfa2f5455029f3c1a9533b855664da23da5e51";
    const h = (body: string) => createHash("sha256").update(body).digest("hex");

    const runCase = async (options?: {
      prov?: Record<string, unknown>;
      extraFiles?: Record<string, string>;
      mutateAfterManifest?: (appDir: string) => void;
    }) => {
      const dir = mkdtempSync(join(tmpdir(), "ios-archive-verify-"));
      try {
        const appDir = join(dir, "App.app");
        const bundled = join(appDir, "bundled-shell");
        mkdirSync(join(bundled, "shell/assets"), { recursive: true });
        const prov = options?.prov ?? { source: "release", tag: TAG, sha256: DIGEST, revision: SHA, dirty: false };
        const files: Record<string, string> = {
          "shell/index.shellpage": '<!doctype html><meta name="ovis-shell">',
          "shell/render.shellpage": "<!doctype html>",
          "shell/assets/app.js": "console.log('ok');",
          "shell-policy.json": '{"page":"default-src \'self\'","render":"sandbox allow-scripts"}\n',
          "shell-provenance.json": `${JSON.stringify(prov)}\n`,
          ...options?.extraFiles,
        };
        const manifestFiles: Record<string, string> = {};
        for (const [rel, body] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
          writeFileSync(join(bundled, rel), body);
          manifestFiles[rel] = h(body);
        }
        const manifestPath = join(dir, "expected.json");
        writeFileSync(manifestPath, JSON.stringify({ provenance: prov, files: manifestFiles }));
        options?.mutateAfterManifest?.(appDir);
        return await runScript(verifier, dir, {
          ARCHIVE_APP: appDir,
          EXPECTED_MANIFEST: manifestPath,
          RELEASE_TAG: TAG,
          SHELL_SHA256: DIGEST,
          EXPECTED_SHA: SHA,
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    // Valid release provenance + matching manifest passes
    expect((await runCase()).code).toBe(0);

    // Every provenance failure below uses a MATCHING manifest so provenance checks themselves are proven
    const badProvenance: Record<string, unknown>[] = [
      { source: "release", tag: TAG, sha256: "0".repeat(64), revision: SHA, dirty: false },
      { source: "release", tag: TAG, sha256: DIGEST, revision: "a".repeat(40), dirty: false },
      { source: "release", tag: "v0.5.16", sha256: DIGEST, revision: SHA, dirty: false },
      { source: "checkout", tag: TAG, sha256: DIGEST, revision: SHA, dirty: false },
      { source: "release", tag: TAG, sha256: DIGEST, revision: SHA, dirty: true },
      { source: "release", tag: TAG, sha256: DIGEST, revision: SHA },
      { source: "release", tag: TAG, sha256: DIGEST, revision: SHA, dirty: null },
      { source: "release", tag: TAG, sha256: DIGEST, revision: SHA, dirty: "false" },
    ];
    for (const prov of badProvenance) {
      expect((await runCase({ prov })).code, JSON.stringify(prov)).not.toBe(0);
    }

    // Stray HTML page must fail even when included in the manifest
    expect((await runCase({ extraFiles: { "shell/extra.html": "<html></html>" } })).code).not.toBe(0);

    // Tampered asset after manifest generation must fail manifest comparison
    expect((await runCase({
      mutateAfterManifest: (app) => {
        writeFileSync(join(app, "bundled-shell/shell/assets/app.js"), "console.log('tampered');");
      },
    })).code).not.toBe(0);
  });

  test("ships a shared Xcode App scheme matching the App native target", () => {
    expect(existsSync(SCHEME_PATH)).toBe(true);
    const scheme = readFileSync(SCHEME_PATH, "utf8");
    expect(scheme).toContain('BlueprintIdentifier = "504EC3031FED79650016851F"');
    expect(scheme).toContain('BlueprintName = "App"');
  });
});
