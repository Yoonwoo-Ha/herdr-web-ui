import { defineConfig, mergeConfig } from "vite";
import client from "../client/vite.config.ts";
import { siteRoot } from "../../../scripts/site-root.ts";
import { NEXT_CHUNKS } from "./chunks.ts";

/** The new client as a PC serves it at /next: beside what it is by itself, it reaches the PCs of the browser it is opened in (served.ts). */
export default mergeConfig(client, defineConfig({
  build: { rolldownOptions: { output: { codeSplitting: NEXT_CHUNKS } } },
  // before all else of the client, which reads its way as it loads
  plugins: [siteRoot(), { name: "next-served", enforce: "pre", transform: { filter: { id: /\/apps\/web\/client\/main\.tsx$/ }, handler: (code) => `import "../bridge/served.ts";${code}` } }],
}));
