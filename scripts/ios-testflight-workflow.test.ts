import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backgroundProblems, parseWorkflow, root, runScript, scriptProblems } from "./shell-workflow-rules.ts";

const WORKFLOW_PATH = join(root, ".github/workflows/ios-testflight.yml");
const SCHEME_PATH = join(root, "apps/mobile/ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme");
const workflow = parseWorkflow(WORKFLOW_PATH);
const verify = workflow.jobs["verify"]!;
const prepare = workflow.jobs["prepare"]!;
const upload = workflow.jobs["upload"]!;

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

  test("checks out the verified immutable commit SHA and validates duplicate builds scoped to marketing version + IOS", () => {
    for (const job of [prepare, upload]) {
      const checkout = job.steps?.find((step) => step.uses?.startsWith("actions/checkout@"));
      expect(checkout?.with?.["ref"]).toBe("${{ needs.verify.outputs.sha }}");
      expect(checkout?.with?.["persist-credentials"] as unknown).toBe(false);
    }

    const prepCreds = upload.steps?.find((step) => step.name === "Prepare App Store Connect credentials and check build number");
    expect(prepCreds?.env?.["APP_VERSION"]).toBe("${{ needs.prepare.outputs.version }}");
    expect(prepCreds?.run).toContain('"filter[bundleId]": "sh.ovis.app"');
    expect(prepCreds?.run).toContain('"filter[preReleaseVersion.platform]": "IOS"');
    expect(prepCreds?.run).toContain('"filter[preReleaseVersion.version]": process.env.APP_VERSION!');
    expect(prepCreds?.run).toContain("/v1/builds?");
    expect(prepCreds?.run).not.toContain("key_id=");
    expect(prepCreds?.run).not.toContain("issuer_id=");
    expect(prepCreds?.run).not.toContain("AuthKey_${");

    const exportStep = upload.steps?.find((step) => step.name === "Upload to TestFlight");
    expect(exportStep?.run).toContain("<string>app-store-connect</string>");
    expect(exportStep?.run).toContain("<string>upload</string>");
    expect(exportStep?.run).toContain("<key>manageAppVersionAndBuildNumber</key>");
    expect(exportStep?.run).toContain("<false/>");

    const cleanup = upload.steps?.find((step) => step.name === "Clean up signing credentials");
    expect(cleanup?.if).toBe("always()");
    expect(cleanup?.run).toContain('rm -rf "$RUNNER_TEMP/asc"');
    expect(cleanup?.run).toContain('security delete-keychain "$RUNNER_TEMP/ovis-ios-build.keychain-db"');
  });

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
