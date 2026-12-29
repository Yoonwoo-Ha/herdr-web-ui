/** The sites whose signs the app has (sites.ts), and where they are. Only here, so that a link knows at once whether one comes. */
const HOSTS = {
  github: "github.com", youtube: "youtube.com youtu.be", wikipedia: "wikipedia.org", figma: "figma.com", medium: "medium.com", huggingface: "huggingface.co hf.co", react: "react.dev reactjs.org", typescript: "typescriptlang.org", tailwindcss: "tailwindcss.com",
  svelte: "svelte.dev", angular: "angular.dev angular.io", deno: "deno.com deno.land", storybook: "storybook.js.org", prettier: "prettier.io", fastapi: "fastapi.tiangolo.com", kubernetes: "kubernetes.io k8s.io", android: "android.com",
  kotlin: "kotlinlang.org", jetbrains: "jetbrains.com", sqlite: "sqlite.org", qiita: "qiita.com", zenn: "zenn.dev",
};
export type Site = keyof typeof HOSTS;
const BY_HOST = new Map(Object.entries(HOSTS).flatMap(([site, hosts]) => hosts.split(" ").map((host) => [host, site as Site] as const)));

/** The site an address is on, also where a part of it has a name of its own, as `ko.wikipedia.org`; null for one without a sign here. */
export function siteOf(address: string): Site | null {
  if (!URL.canParse(address)) return null;
  for (let host = new URL(address).hostname; host.includes("."); host = host.slice(host.indexOf(".") + 1)) { const site = BY_HOST.get(host); if (site) return site; }
  return null;
}
