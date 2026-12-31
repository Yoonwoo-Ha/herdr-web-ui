# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by
[SignPath Foundation](https://signpath.org).

**Not in effect yet:** Ovis is applying for it. As long as this line stands here, the Windows
programs of a release carry no such signature, and Windows may warn before it runs one.

## What is signed

The Windows programs that a release builds from this repository: `ovis-server-windows-x64.exe`,
`ovis-launcher-windows-x64.exe`, and the desktop app with its installer, `Ovis-win-x64.exe`. GitHub
Actions builds them from the commit of the release, on GitHub's own runners
([release.yml](../.github/workflows/release.yml)). A program of another project that comes along,
such as herdr-core, is not signed as one of Ovis.

## Who does what

- Committers and reviewers: [devswha](https://github.com/devswha). A change by anybody else is
  reviewed before it is merged.
- Approvers: [devswha](https://github.com/devswha), who approves the signature of each release by
  hand.

## Privacy

The [privacy policy](https://ovis.sh/privacy/) says what Ovis keeps and what it sends.
[Anonymous usage counts](guide.md#anonymous-usage-counts) are on by default. None are sent before
Ovis has shown a line about them on its first page, with a button that turns them off, and ten more
minutes have passed. `OVIS_TELEMETRY=0` or `DO_NOT_TRACK=1` on the computer keeps them off from the
start.

## Removing Ovis

[Uninstall](../INSTALL.md#uninstall) takes Ovis off a Linux, macOS or Windows computer, whichever way it
was installed.

## Reporting a problem

Report a signed file that is not what this page says as [SECURITY.md](../SECURITY.md) describes, or
to SignPath at support@signpath.io.
