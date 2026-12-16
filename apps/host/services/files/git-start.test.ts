import { describe, expect, it } from "bun:test";
import { normalizeRemoteKey, parseGitTarget } from "./git-start.ts";

describe("parseGitTarget", () => {
  it("parses GitHub shorthand owner/repo", () => {
    expect(parseGitTarget("ovis-sh/herdr")).toEqual({
      kind: "repo",
      host: "github",
      host_name: "GitHub",
      repo: "ovis-sh/herdr",
      repo_name: "herdr",
      remote_key: "github.com/ovis-sh/herdr",
      clone_url: "https://github.com/ovis-sh/herdr.git",
      ssh_url: "git@github.com:ovis-sh/herdr.git",
    });
  });

  it("parses GitHub PR and Issue URLs", () => {
    expect(parseGitTarget("https://github.com/ovis-sh/ovis/pull/6727/files")).toMatchObject({
      kind: "pr",
      host: "github",
      repo: "ovis-sh/ovis",
      number: 6727,
      fetch_ref: "refs/pull/6727/head",
    });
    expect(parseGitTarget("https://github.com/ovis-sh/ovis/issues/585#issuecomment-123")).toMatchObject({
      kind: "issue",
      host: "github",
      repo: "ovis-sh/ovis",
      number: 585,
    });
  });

  it("parses GitLab MR and Issue URLs including nested groups", () => {
    expect(parseGitTarget("https://gitlab.com/acme/core/payments/-/merge_requests/142")).toMatchObject({
      kind: "pr",
      host: "gitlab",
      repo: "acme/core/payments",
      repo_name: "payments",
      number: 142,
      fetch_ref: "refs/merge-requests/142/head",
    });
    expect(parseGitTarget("https://gitlab.com/acme/payments/-/issues/19")).toMatchObject({
      kind: "issue",
      host: "gitlab",
      repo: "acme/payments",
      number: 19,
    });
  });

  it("parses SSH and HTTPS repo URLs and rejects invalid or credentialed URLs", () => {
    expect(parseGitTarget("git@github.com:ovis-sh/ovis.git")).toMatchObject({
      kind: "repo",
      remote_key: "github.com/ovis-sh/ovis",
    });
    expect(parseGitTarget("https://user:pass@github.com/ovis-sh/ovis.git")).toBeNull();
    expect(parseGitTarget("not a valid url!!!")).toBeNull();
  });

  it("normalizes SSH and HTTPS remotes identically", () => {
    expect(normalizeRemoteKey("git@github.com:Ovis-SH/Ovis.git")).toBe("github.com/ovis-sh/ovis");
    expect(normalizeRemoteKey("https://github.com/ovis-sh/ovis.git")).toBe("github.com/ovis-sh/ovis");
    expect(normalizeRemoteKey("ssh://git@github.com/ovis-sh/ovis")).toBe("github.com/ovis-sh/ovis");
  });
});
