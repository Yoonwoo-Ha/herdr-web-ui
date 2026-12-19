# Live worker views · local experiment

Enable **Live views** in **Background threads** with the private socket described below. Open one or more local
threads, then select **Live views**. The current thread and up to three other open
threads appear together. Select a title to resume reading a thread. The Terminal
button checks the terminal again before switching. Closing the monitor leaves its
workers running and stops any display you were sharing.

## Try the isolated demo

Use a disposable Linux or macOS test machine with Bun 1.5, herdr-core 0.1.23, Chrome
or Chromium and the [public driver](fap-drivers.md#install-a-verified-copy) installed by Ovis.
The demo creates two stand-in harnesses. They run in real HC terminals and use
two fresh browser profiles. Neither
uses your sign-ins or spends model credits. The demo listens only on loopback. As with
any local Ovis server, use a trusted test PC where other local processes may access it.

```sh
bun install --frozen-lockfile
bun run build
export OVIS_HC_BIN="$(command -v herdr-core)"
export OVIS_CHROME_PATH="/absolute/path/to/Chrome"
bun scripts/fap-views-lab.ts "$HOME/.agents/skills/fap-drivers" --check
bun scripts/fap-views-lab.ts "$HOME/.agents/skills/fap-drivers"
```

The check uses two Chromium contexts and a synthetic display stream. The interactive
demo prints a URL. Open it, choose **Threads**, select **claude-demo**, then select
**Live views**. Both pages advance through their checklists. Click either page to
take it over. Use **Let the agent continue** to hand it back, or leave the page idle
for ten seconds. Stop the demo with Ctrl+C. Set `OVIS_LAB_PORT` before launch to
choose a free loopback port. Each launch uses new thread IDs.

## Real workers

Use a separate Ovis instance, HC session and driver state. The user running Ovis must
own an empty private directory (mode 0700) for the socket. Use an absolute physical
path with a short name. The test launcher sets this up automatically. For a manually
configured instance, set the following in its environment before it starts.

```sh
export OVIS_FAP_VIEW_SOCKET="$(cd "$(mktemp -d /tmp/ov-live-XXXXXXXX)" && pwd -P)/views.sock"
```

Ovis resolves browser and report references locally with the pinned public driver.
If using a custom `OVIS_FAP_LINK_COMMAND`, point its `HC_SOCKET` at the same
isolated core as Ovis. To disable the experiment, remove the view socket setting
and restart the isolated instance. The ordinary driver installer remains pinned
to its previously verified revision.

- **Browser.** Use an interactive worker with a verified `terminal_ref`. Have that
  agent follow `ovis sdk guide browser`, call `browser.open` and `browser.control`
  from its own pane and keep the control while it works. Playwright may connect to
  that control's restricted CDP endpoint. An independently launched browser, an
  unverified terminal or several active pages in the same terminal give no automatic
  match. A headless thread without a terminal cannot claim a browser by name.
- **Desktop.** On the source PC open Ovis on loopback, select the thread and click
  **Share a window or screen**. Select a window in the browser's picker. In a second
  direct owner session on the same host and thread, click **Watch shared screen**.
  Share only content intended for those viewers. The source is chosen by a person.
  No app is discovered or captured automatically. This is a video-only monitor with
  no OS input or arbitrary CUA pause capability. To stop capture use **Stop sharing**
  or the browser's sharing indicator. The system may require screen recording consent.
- **Transport.** Direct video uses WebRTC without an external STUN or TURN service.
  If the peers cannot connect, stop sharing and explicitly select the host preview
  checkbox before sharing again. That sends a reduced JPEG preview to the authenticated
  Ovis host. It keeps one frame per share in memory. Grants expire after 15 seconds
  without renewal. Each host accepts up to four shares and four direct peers per
  share. The mobile layout works as a viewer. A secure context is needed to share.
- **Report.** When one tracked FAP task on this host matches the thread, the card
  can show its report and any declared artifact paths. It does not open files. A
  thread launched directly through Threads may have no tracked task.

## Boundaries

The extension adds no FAP operations. Fresh local thread reads can include optional
`browser_ref`, `desktop_ref` and `artifact_ref` identifiers. They are hints without
control keys or media. The local driver reads the current identifiers from a private
Unix socket. Ovis checks the authenticated owner's host, boot and whole thread ID.
Browser reads and actions also check the live HC address, instance labels, roster,
control generation and page. Conflicting references fail closed. An older driver
can still supply its existing verified terminal and Ovis can resolve the view locally.
No watcher, relay or machine bridge can request these views.
