# Ovis for Windows

The one-click setup app for a Windows PC, served at `https://ovis.sh/Ovis.exe` (the newest release's
`Ovis.exe`). It installs and starts the Ovis server through the same install.ps1 and herdr plugin
actions a terminal user runs, and shows the QR code the phone app scans. It is the Windows twin of
[Ovis for Mac](../mac/README.md). The desktop app's installer (`app/electron`) replaces it.

What it never does:
- It never stops herdr: Remove leaves it running, and Restart restarts only the Ovis server. That herdr
  may hold the user's agents, and stopping it would end them.
- It installs nothing system-wide and asks for no administrator password; install.ps1 installs for the
  user only. Only **Install Git** goes through winget, which asks.

## Build

On Windows with the .NET SDK and the Windows SDK (a GitHub `windows-latest` runner has both):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File app/windows/build.ps1 -Version 0.4.14
```

The output is `app/windows/build/Ovis.exe` and `app/windows/build/Ovis.msix`. `dotnet build
app/windows/Ovis.csproj` alone compiles it on any OS, for a compile check.

To try `Ovis.msix` on a PC, sign it with a certificate whose subject is the manifest's publisher (the
build's local identity is `CN=Ovis Local`), trust that certificate in `TrustedPeople`, and install it
with `Add-AppxPackage`.

## Releases

After the Release workflow publishes `vX.Y.Z`, its `windows-app` job runs
[windows-app.yml](../../.github/workflows/windows-app.yml), which builds the tag and attaches `Ovis.exe`
(and `Ovis.msix`, below) to the release through [release-attach.sh](release-attach.sh). If a run dies
mid-swap, the release can be left without `Ovis.exe` until the next run, which repairs it first:
**run the Windows app workflow again for that tag.**

To give a release its files later, run **Actions → Windows app → Run workflow** on `main` with the tag,
or `gh workflow run windows-app.yml --ref main -f tag=vX.Y.Z`. A release ships what its tag holds. The
`app_ref` input names a full commit on main to build the app from instead, used only for a tag that
predates `app/windows/build.ps1`; it is an exception, and the files' label records it.

`Ovis.exe` is not signed, so the first time it is opened from a download Windows shows Microsoft
Defender SmartScreen's **Windows protected your PC**; **More info** shows *Publisher: Unknown publisher*
and a **Run anyway** button. The Store package has no such step: the Store signs it.

## Microsoft Store

The Store signs the package it distributes, so `Ovis.msix` is uploaded unsigned. Its identity has to
match the app reserved in Partner Center: in the app's **Product management → Product identity**, copy

| Partner Center | Repository variable (Settings → Secrets and variables → Actions → Variables) | Manifest |
| --- | --- | --- |
| Package/Identity/Name | `OVIS_MSIX_NAME` | `Identity Name` |
| Package/Identity/Publisher (`CN=…`) | `OVIS_MSIX_PUBLISHER` | `Identity Publisher` |
| Package/Properties/PublisherDisplayName | `OVIS_MSIX_PUBLISHER_DISPLAY_NAME` | `PublisherDisplayName` |

With all three set, each release gets an `Ovis.msix` to upload in a Partner Center submission; without
them the job notes it and attaches `Ovis.exe` alone.

The listing must say what the app installs, at the start of its description (Store Policies 10.2.4):
herdr, Bun and the Ovis server from https://ovis.sh/install.ps1, and Git for Windows from winget when it
is missing. The Store Policies forbid downloading and running a remote script "in a manner that is not
consistent with the described functionality" (10.2.2) and offering "secondary software that ... does
not enhance the functionality of your product" (10.2.3); this app's whole described function is that
install, which is what keeps it inside both rules, but certification decides. `runFullTrust` is a
restricted capability: the submission's notes should say it runs the user's own installer and herdr.
