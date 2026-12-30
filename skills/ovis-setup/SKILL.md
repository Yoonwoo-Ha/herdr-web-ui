---
name: ovis-setup
description: Install Ovis on this PC, add it to the person's account and verify `ovis status --json`.
---

# ovis-setup

See the [installer options](../../INSTALL.md) and [account setup](../../docs/agent-setup.md).

Run as the person who uses the PC, never as root or with `sudo`. You need the
person's Ovis account ID from **Settings → PCs & devices → Manage account → Account
ID**, or from `ovis status --json` on a PC already in that account. Accept the full ID or its first 12 characters. Ask for it before installing
if the person wants to join an account. Never guess it.

## Safety

- Never run `ovis logout` or any other account-removal action for another account.
  If `account` differs, report its first 12 characters and ask the person what to do.
- Never pass `--takeover`, stop herdr, stop the person's terminals, answer a sign-in,
  code, **Add** press or administrator command, or pipe input to Ovis.
- Do not use `sudo`. If the installer suggests `sudo loginctl enable-linger`, report
  it for an administrator instead of running it.
- On Windows, ask before `-Headless` because desktop programs in its terminals need
  an interactive session.

## Procedure

1. Select Linux/macOS shell commands with `uname -s`. Select PowerShell when
   `$env:OS` is `Windows_NT` or `uname -s` starts with `MINGW`, `MSYS` or `CYGWIN`.
   Stop and report for another system.
2. Check the existing installation.

   ```sh
   ~/.local/bin/ovis status --json
   ```

   ```powershell
   & "$env:LOCALAPPDATA\ovis\cmd\ovis.cmd" status --json
   ```

   Stop on a different account, even if the service is down. If the service is
   running and the account matches, skip to verification. Otherwise continue.
3. Start the installer in the background with the supplied account ID.

   ```sh
   nohup sh -c 'curl -fsSL https://ovis.sh/install.sh | sh -s -- --add --account <id>; echo "install-exit=$?"' >"$HOME/ovis-install.log" 2>&1 </dev/null &
   ```

   ```powershell
   Start-Process powershell -WindowStyle Hidden -RedirectStandardOutput "$HOME\ovis-install.log" -RedirectStandardError "$HOME\ovis-install.err" -ArgumentList '-NoProfile -Command try { & ([scriptblock]::Create((irm https://ovis.sh/install.ps1))) -Add -Account <id>; Write-Output install-exit=0 } catch { Write-Output $_; Write-Output install-exit=1 }'
   ```

   Read the log with `tail -n 30 ~/ovis-install.log` or
   `Get-Content $HOME\ovis-install.log -Tail 30` until `install-exit=<n>` appears.
   When it prints an address and code, send both to the person and wait for their
   sign-in and **Add** press. Do not type either one yourself.
4. Re-run the status command. Success requires `running: true`, `account_known: true`,
   the supplied account prefix, `waiting_for_add: false` and
   `relay.connected: true` (`relay.phase: "online"`). Relay connection may take one
   minute. If the account matches while relay is still false, report that state.

When an installed PC needs adding after the status check, use `ovis add --account <id>`
only after confirming that it is not in another account.

To install without adding an account, omit `--add --account <id>` and tell the person
that account setup remains.

## Failure handling

Report the relevant error without quoting unrelated log lines. Retry only
when it says the account service did not answer, asks this PC to wait, or the person
never completed sign-in or **Add**. For an account-limit message, tell the person to
wait or remove a PC. For an older release that cannot check the account, ask them to
update Ovis. For `… needs a terminal`, tell the person to run that step at the PC.
For another account, stop until the person explicitly decides.

## Report

Give the system, the installer's `Ovis runs now at …` line and restart hint, the first
12 account characters, relay state, and any Add or administrator action left to the
person. Quote the failure line when present. Never include tokens or unrelated log
lines.
