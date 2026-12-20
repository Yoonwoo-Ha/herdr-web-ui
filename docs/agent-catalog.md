# Agent install catalog

[`packages/protocol/agent-catalog.ts`](../packages/protocol/agent-catalog.ts) lists every agent Ovis can install, with the
vendor's own install command per platform; its header and types say what each entry holds.
`GET /api/agent-catalog` answers it for the PC that is asked, with what is installed there.
`providers=<comma-separated usage provider IDs>` on that route and on the usage routes names the
providers the client knows (`packages/protocol/usage.ts`). The usage routes leave the others out; the catalog
still lists every agent and sets `sign_in.provider` to `null` on one whose provider is not named.

A version is read only from what the version flag prints on stdout when it succeeds. A flag that
fails, does not start or hangs (`version_error`) marks an agent that is there but does not run
(`agentRuns()`), and no screen offers it as ready. Its error text is never read for a version.

## What may go in

- **Only the vendor's own command**, copied from the vendor's current docs, with each page it was
  read from in `sources`. A command from a blog, a gist or a mirror never goes in, even when it
  works: no check can tell it apart.
- **Only the vendor's own addresses and packages**, and every command byte for byte in
  `APPROVED_COMMANDS`. `commandProblems()` checks this, and `packages/protocol/agent-catalog.test.ts` holds
  every entry to it. A changed or new command is changed in that list too, after reading the
  vendor's page.
- **What goes wrong, in plain words.** A failure on a clean PC goes in that command's
  `known_issues` with what to do instead, and what to do after installing goes in `after_install`.

## Keeping it current

Vendors change their install commands. When one changes, or every few releases:

1. Open each `sources` page and compare its command with the catalog's, word for word. Update the
   command, `url_prefixes` or `packages`, and the `checked` date of the page you read.
2. Run the command on a clean PC of each platform it is listed for, and record the run in its
   `tested` list. A run is `ok` only when the agent then answers its version flag.
   - Linux: a fresh container per command (`ubuntu:24.04` with only curl, git, tar and unzip; a
     `node:24-bookworm-slim` one, without build tools, for npm commands), run as a normal user.
   - macOS: a clean macOS machine or CI runner, with a throwaway `HOME` under `/tmp` per command, deleted
     afterwards.
   - Windows: the Windows VM (`ssh winvm`), lease it, run in its desktop session, then
     `winvm reset`.
3. `bun test packages/protocol/agent-catalog.test.ts apps/host/panes/agent-catalog-detect.test.ts apps/host/routes/agent-catalog-routes.test.ts`.

## Detection

The server looks for an agent's binary on its own `PATH`, then on the `PATH` its user's login shell
sets ([`apps/host/panes/agent-catalog-detect.ts`](../apps/host/panes/agent-catalog-detect.ts)), so an agent an
installer put in `~/.local/bin` reads as installed on a server run as a service. A version is kept
until the executable file changes. On Windows, Command Code's `cmd` is the name of Windows' own
command prompt, so Ovis does not say whether it is installed there. After editing a shell profile
the server does not track (an existing fish `conf.d` script in place, a file a profile sources, or
a system file such as one in `/etc/paths.d`), use **Check again**.
