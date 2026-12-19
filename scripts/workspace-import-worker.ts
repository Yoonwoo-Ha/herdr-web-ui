import { closeTsApi } from "./ts-api.ts";
import { scanWorkspaceBatch } from "./workspace-imports.ts";

self.addEventListener("message", (event: MessageEvent<{ readonly files: readonly string[]; readonly dirOf: ReadonlyMap<string, string> }>) => {
  const { files, dirOf } = event.data;
  let result: ReturnType<typeof scanWorkspaceBatch>;
  try {
    result = scanWorkspaceBatch(files, dirOf);
  } finally {
    closeTsApi();
  }
  self.postMessage(result);
}, { once: true });
