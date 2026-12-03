import { withTempDir } from "../shared/fs-test-helpers.ts";
import { createServer } from "./index.ts";

type TestServer = ReturnType<typeof createServer>;
type TestServerOptions = Omit<NonNullable<Parameters<typeof createServer>[0]>, "port" | "hostname" | "stateDir">;

export function withTestServer<T>(
  options: TestServerOptions & { prefix?: string },
  run: (server: TestServer) => T | Promise<T>,
): Promise<T> {
  const { prefix = "ovis-server-test-", ...serverOptions } = options;
  return withTempDir(prefix, async (stateDir) => {
    const server = createServer({ token: "", ...serverOptions, hostname: "127.0.0.1", port: 0, stateDir });
    try {
      return await run(server);
    } finally {
      await server.stop();
    }
  });
}
