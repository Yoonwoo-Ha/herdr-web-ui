import type { InlineNode } from "../../shared/markdown.ts";

export type ExternalLinkKind =
  | "github-pr"
  | "github-issue"
  | "github-commit"
  | "github"
  | "gitlab-mr"
  | "gitlab-issue"
  | "gitlab"
  | "git"
  | "web";

export interface ExternalLinkMeta {
  readonly kind: ExternalLinkKind;
  readonly host: string;
  /** Compact chip label used only when the link text is the raw URL itself. */
  readonly shortLabel: string | null;
}

const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);
const GITLAB_HOSTS = new Set(["gitlab.com", "www.gitlab.com"]);
const BITBUCKET_HOSTS = new Set(["bitbucket.org", "www.bitbucket.org"]);

export function classifyExternalLink(href: string): ExternalLinkMeta | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);

  if (GITHUB_HOSTS.has(host)) {
    if (segments.length >= 4) {
      const [owner, repo, section, target] = segments;
      if (owner && repo && target) {
        if (section === "pull" && /^\d+$/.test(target)) {
          return { kind: "github-pr", host: "github.com", shortLabel: `${owner}/${repo}#${target}` };
        }
        if ((section === "issues" || section === "discussions") && /^\d+$/.test(target)) {
          return { kind: "github-issue", host: "github.com", shortLabel: `${owner}/${repo}#${target}` };
        }
        if (section === "commit" && /^[0-9a-f]{7,40}$/i.test(target)) {
          return { kind: "github-commit", host: "github.com", shortLabel: `${owner}/${repo}@${target.slice(0, 7)}` };
        }
      }
    }
    return { kind: "github", host: "github.com", shortLabel: null };
  }

  if (GITLAB_HOSTS.has(host)) {
    const dash = segments.indexOf("-");
    if (dash >= 2 && segments.length >= dash + 3) {
      const project = segments.slice(0, dash).join("/");
      const section = segments[dash + 1];
      const target = segments[dash + 2];
      if (section === "merge_requests" && target && /^\d+$/.test(target)) {
        return { kind: "gitlab-mr", host: "gitlab.com", shortLabel: `${project}!${target}` };
      }
      if (section === "issues" && target && /^\d+$/.test(target)) {
        return { kind: "gitlab-issue", host: "gitlab.com", shortLabel: `${project}#${target}` };
      }
    }
    return { kind: "gitlab", host: "gitlab.com", shortLabel: null };
  }

  if (BITBUCKET_HOSTS.has(host)) {
    return { kind: "git", host: "bitbucket.org", shortLabel: null };
  }

  return { kind: "web", host, shortLabel: null };
}

/** True when a link's rendered label is just the raw URL itself (autolink or `[url](url)`). */
export function isBareUrlLink(nodes: readonly InlineNode[], href: string): boolean {
  if (nodes.length !== 1) return false;
  const only = nodes[0]!;
  if (only.type !== "text") return false;
  const label = only.value.trim();
  if (label === href) return true;
  return label.replace(/\/+$/, "") === href.replace(/\/+$/, "");
}

/** True when a link contains visible text (skips image-only badge links like `[![]()]()`). */
export function linkHasVisibleText(nodes: readonly InlineNode[]): boolean {
  for (const node of nodes) {
    if (node.type === "text" && node.value.trim().length > 0) return true;
    if (node.type === "code" && node.value.trim().length > 0) return true;
    if (node.type === "strong" || node.type === "em" || node.type === "del" || node.type === "link" || node.type === "file") {
      if (linkHasVisibleText(node.children)) return true;
    }
  }
  return false;
}
