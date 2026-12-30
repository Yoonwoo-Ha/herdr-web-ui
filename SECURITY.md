# Security

Ovis gives a browser the terminals of the PC it runs on. Anyone who gets past its access
check can type into them, so a flaw in who gets in is as serious as it gets here.

## Reporting a vulnerability

Report it privately through
[GitHub's private vulnerability reporting](https://github.com/ovis-sh/ovis/security/advisories/new).
Do not open a public issue, pull request or discussion about it.

Include what you can of:

- the version (**Settings → About** shows it as `Running vX.Y.Z (commit)`) and, for a remote PC, its OS;
- how the server was reached (localhost, SSH tunnel, `tailscale serve`, LAN, reverse proxy, the Ovis
  relay) and how the client signed in (this PC, Tailscale login, paired device, a device key through
  the relay, token);
- the steps to reproduce, and what an attacker needs beforehand;
- the impact, with evidence from your own setup. Leave out real tokens, pairing codes and cookies.

This is a project with one maintainer, so there is no guaranteed response time. Fixes ship as a new
patch release with a GitHub security advisory, crediting you unless you prefer otherwise. Please keep
the details private until that release is out.

## Supported versions

Only the latest `vX.Y.Z` release gets fixes. Installs update to it from **Settings → About** (or
by themselves with `OVIS_AUTO_UPDATE=1`). A fix in the relay service reaches
`relay.ovis.sh` with its next deploy from CI, and one in the hosted app reaches `app.ovis.sh` with
the next release.

## Scope

In scope, for example:

- getting in without a matching token, a paired device, the PC's own Tailscale login or a local
  connection (`apps/host/services/access/access.ts`, `apps/host/services/access/auth.ts`), including through a
  proxy or forged headers;
- pairing codes, device cookies and revocation (`apps/host/services/access/devices.ts`); a revoked or observe-only
  device that can still type, send keys or resize;
- reading files, transcripts or screens outside what the app shows a signed-in client;
- script injection in the web client (chat Markdown, file viewer, prompt cards, push payloads);
- the remote-PC path: a PC added by its address or over SSH, its saved token, its SSH connection and its terminals
  (`apps/host/services/machines/address-pc.ts`, `apps/host/services/machines/ssh-link.ts`, `apps/host/services/machines/ssh-pc.ts`, `apps/host/routes/machine-api.ts`, `apps/host/services/machines/machine-relay.ts`);
- updates installing anything other than a published release (`apps/host/services/updates/updater.ts`,
  `apps/host/supervisor.ts`, `install.sh`);
- sign-ins the subscription usage strip reads (`apps/host/services/usage/usage*.ts`) leaving the server's PC other than
  to their own provider;
- push keys and subscriptions (`apps/host/services/notify/push.ts`);
- the Ovis relay path: anything that lets the relay, whoever runs it or anyone else read, change,
  replay or inject traffic between a phone and the PC, or get in through the relay without a paired
  device's key, anyone taking a PC's place on the relay without that PC's secret key, and a revoke or relay identity reset that leaves a phone connected. That covers
  `packages/crypto/relay-server-proof.ts`, `packages/mux/relay-e2ee.ts` and the paseo code it wraps (`packages/crypto/vendor/paseo-e2ee/`),
  `packages/mux/relay-mux.ts`, `packages/mux/relay-mux-engine.ts`, `apps/host/relay/`, the relay parts of
  `apps/host/services/access/devices.ts` and `apps/host/services/access/access.ts`, and the relay service itself (`apps/relay/`,
  `relay.ovis.sh`);
- the hosted app at `app.ovis.sh` (`apps/web/bridge/`, `scripts/shell-build.ts`): script injection,
  anything that lets a file shown from one PC reach a device key or another PC's connection, and
  `app.ovis.sh` serving anything other than the app built from a release tag.

Out of scope, as documented in [Access and safety](docs/guide.md#access-and-safety):

- getting into a server that is still ungated by design: bound off loopback or behind a proxy, with
  no token set and no device ever paired, and not behind a proxy on a PC whose Tailscale login is
  known. It is open to anyone who reaches it, and the server warns about it on startup. Getting past
  the gate once a token is set or a device is paired is in scope;
- anything reached through `tailscale funnel`, which is unsupported;
- what the Ovis relay sees by design: which PC (`server_id`) a phone connects to, the PC's public
  key and admission challenge and answer, when, from which address, and the timing and size of
  every encrypted message, keystroke timing included
  ([the relay's trust model](docs/relay.md#trust-model)), and the relay or its host dropping,
  delaying or refusing connections;
- what a device had kept to show while its PC is off (the list, and the chats that were open on it): a
  device that is revoked while its browser is closed shows that until it hears the refusal, and hides
  it in every tab from then on until it is let in anew. It gets nothing new meanwhile. This is more than
  v0.5.19 showed, which drew only its start screen until the PC had answered. Seeing it after
  the refusal, or anything the PC sent after the revocation, is in scope;
- people you gave drive access to (a driving paired device, the token or your tailnet login) using it,
  including through a terminal: reading the server's environment or state files, or keeping a way in
  after their access ends;
- vulnerabilities in herdr, the agents, Tailscale or the browser themselves: report those upstream.

Test only on PCs and accounts you own.

## The Ovis relay

How a PC and a phone connect through the relay is in
[docs/relay.md](docs/relay.md#how-a-connection-is-made).

To report abuse that goes through `relay.ovis.sh`, such as traffic that isn't Ovis's or a flood of
connections for one PC, write to devswha@gmail.com with the `server_id` involved and when it
happened. The `server_id` is the 32 hex characters after `/s/` in an `app.ovis.sh` link, or after
`server_id=` in the relay's address. The relay keeps no logs, only per-PC usage counters (bytes, time
connected, sessions), and can't read the traffic, so that is all there is to go on. A flaw in the relay itself is a vulnerability: report it privately as above.
