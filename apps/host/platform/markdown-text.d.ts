// a Markdown file imported `with { type: "text" }` is its text, embedded in every build (apps/host/services/agent-skills.ts)
declare module "*.md" {
  const text: string;
  export default text;
}
