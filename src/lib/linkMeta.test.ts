import { describe, expect, it } from "bun:test";
import { classifyExternalLink, isBareUrlLink, linkHasVisibleText } from "./linkMeta.ts";

describe("classifyExternalLink", () => {
  it("recognizes GitHub PRs, issues, commits, and general repo URLs", () => {
    expect(classifyExternalLink("https://github.com/devswha/ovis/pull/36")).toEqual({
      kind: "github-pr", host: "github.com", shortLabel: "devswha/ovis#36",
    });
    expect(classifyExternalLink("https://github.com/devswha/ovis/issues/42#issuecomment-1")).toEqual({
      kind: "github-issue", host: "github.com", shortLabel: "devswha/ovis#42",
    });
    expect(classifyExternalLink("https://github.com/devswha/ovis/commit/9f86d081884c7d659a2feaa0")).toEqual({
      kind: "github-commit", host: "github.com", shortLabel: "devswha/ovis@9f86d08",
    });
    expect(classifyExternalLink("https://github.com/example/payments")).toEqual({
      kind: "github", host: "github.com", shortLabel: null,
    });
  });

  it("recognizes GitLab merge requests, issues, and general web URLs", () => {
    expect(classifyExternalLink("https://gitlab.com/acme/api/-/merge_requests/19")).toEqual({
      kind: "gitlab-mr", host: "gitlab.com", shortLabel: "acme/api!19",
    });
    expect(classifyExternalLink("https://gitlab.com/acme/api/-/issues/7")).toEqual({
      kind: "gitlab-issue", host: "gitlab.com", shortLabel: "acme/api#7",
    });
    expect(classifyExternalLink("https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/")).toEqual({
      kind: "web", host: "datatracker.ietf.org", shortLabel: null,
    });
  });

  it("returns null for non-http or malformed URLs", () => {
    expect(classifyExternalLink("mailto:a@b.com")).toBeNull();
    expect(classifyExternalLink("not a url")).toBeNull();
  });
});

describe("isBareUrlLink & linkHasVisibleText", () => {
  it("distinguishes bare URLs from custom link labels and image-only badges", () => {
    expect(isBareUrlLink([{ type: "text", value: "https://github.com/a/b/pull/1" }], "https://github.com/a/b/pull/1")).toBe(true);
    expect(isBareUrlLink([{ type: "text", value: "PR #1" }], "https://github.com/a/b/pull/1")).toBe(false);
    expect(linkHasVisibleText([{ type: "image", src: "badge.svg", alt: "CI", fallback: [{ type: "text", value: "CI" }] }])).toBe(false);
    expect(linkHasVisibleText([{ type: "text", value: "Docs" }])).toBe(true);
  });
});
