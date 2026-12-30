import ignore, { type Ignore } from "ignore";

/** A nested ignore file describes paths relative to its own directory. A basename can match at any depth below it. */
function scoped(content: string, prefix: string): string[] {
  const root = "/" + prefix.replace(/[\\*?[\]]/g, "\\$&");
  const rules: string[] = [];
  for (const line of content.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (line.startsWith("#")) continue;
    const negated = line.startsWith("!");
    const pattern = negated ? line.slice(1) : line;
    if (!pattern.trim() || pattern === "/") continue;
    const anywhere = !pattern.replace(/\/$/, "").includes("/");
    rules.push((negated ? "!" : "") + root + (anywhere ? "**/" : "") + pattern.replace(/^\//, ""));
  }
  return rules;
}

/** Read parents before children. A single rule list per scope lets negations reopen a directory and its children. */
export class SkillIgnore {
  private readonly scopes = new Map<string, Ignore>();

  private parent(path: string): Ignore | undefined {
    for (let end = path.lastIndexOf("/", path.length - 2); end > 0; end = path.lastIndexOf("/", end - 1)) {
      const rules = this.scopes.get(path.slice(0, end + 1));
      if (rules) return rules;
    }
    return this.scopes.get("");
  }

  add(content: string, prefix = ""): void {
    let rules = this.scopes.get(prefix);
    if (!rules) {
      rules = ignore({ ignorecase: true });
      const parent = this.parent(prefix);
      if (parent) rules.add(parent);
      this.scopes.set(prefix, rules);
    }
    rules.add(prefix ? scoped(content, prefix) : content);
  }

  ignores(path: string): boolean {
    return this.parent(path)?.ignores(path) ?? false;
  }
}
