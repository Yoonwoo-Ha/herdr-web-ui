# Using the Ovis SDK

Use the installed CLI. Discover the installed surface and schemas before a call.

```sh
ovis sdk list
ovis sdk describe jobs.start
```

Inside an Ovis checkout, the TypeScript client uses the environment's address and
credentials. Never print a token.

```ts
import { createOvisClient } from "@ovis/sdk";

await using client = createOvisClient({
  url: process.env.OVIS_URL!,
  ...(process.env.OVIS_TOKEN ? { token: process.env.OVIS_TOKEN } : { deviceToken: process.env.OVIS_DEVICE_TOKEN }),
});
const me = await client.sessions.self({
  terminalId: process.env.HC_TERMINAL_ID || undefined,
  paneId: process.env.HERDR_PANE_ID || undefined,
  cwd: process.cwd(),
});
console.log(me.paneId, me.workspaceId);
```

Use `tasks.start({ from, agent, key, prompt })` for a visible worker and save the key
before submitting. Use `tasks.assign` only with the selected `to` and `target`. Follow
all task IDs with `ovis sdk follow`. A wait can return a prompt or report immediately,
so handle that state before waiting again.

For a long command on a named PC, use `machines.get(id).spawn({ key, cwd, argv })` or
the CLI's `jobs.start`. Keep the job ID with the machine ID and recover it with
`jobs.read` after a reconnect. Use `jobs.wait` for bounded polling and report the exit
code and truncated output.
