# The Ovis relay

[← User guide](guide.md#through-the-ovis-relay) · [Trust model](#trust-model) · [Connecting](#how-a-connection-is-made) · [Ovis Mux v1](#ovis-mux-v1) · [Errors](#errors-and-close-codes) · [Versions](#versions) · [Operations](#operations) · [Code](#code)

The Ovis relay lets a phone use Ovis on a PC from anywhere, with no Tailscale, port forwarding or
account. It's off until it's turned on in **Settings → PCs & devices** on the PC. Then the PC and
the phone each open a connection out to the relay, which joins the two. Everything they say to each
other is end-to-end encrypted: the relay passes it on, but it can't read it, change it or add to it.
The phone runs the same Ovis app a browser on the PC does, loaded from `app.ovis.sh` instead of from
the PC.

This page is the detail behind [Through the Ovis relay](guide.md#through-the-ovis-relay) in the
guide: what the relay and `app.ovis.sh` can see, who gets in, and the protocol the phone and the PC
speak. There are three parts:

- **The relay service**, [`apps/relay/`](../apps/relay/README.md), pairs a PC's WebSockets with a phone's and
  passes frames on as they came. Both the Cloudflare Worker (`relay.ovis.sh`) and the Bun server
  (`relay-ap.ovis.sh`, or anyone running their own) run the same routing core (`apps/relay/core.ts`)
  and unified admission policy (`RELAY_PASS` only).
- **The PC's side**, [`apps/host/relay/`](../apps/host/relay), keeps a connection to the relay while the
  relay is on, admits paired phones and runs their requests through the same code as a direct
  connection's.
- **The hosted app**, the client built with `bun run build:shell` and served at `app.ovis.sh`, holds
  the phone's key and reaches the PC through the relay.

## Trust model

### What the relay sees

For every connection, the relay sees the PC's relay ID (`server_id`: 32 hex characters worked out from
the PC's public key, made the first time the relay is turned on), that public key, whether the PC or a phone is connecting, the connecting
address, and when each frame passes and how big it is. From that it can tell which PC a phone uses,
when and for how long, and how much goes each way. The rhythm of the traffic shows too: a key typed
in a terminal goes out at once as a small frame, so the timing of keystrokes is visible, and so is
the size of what the PC sends back. Nothing is padded, and no cover traffic hides any of this.
Terminal output of 256 bytes or more is zstd-compressed before it is encrypted, so its size is the
compressed size. Each viewer's stream of each pane is compressed on its own, and what you type never is.
What remains is a secret printed into a pane: someone who can make that pane print chosen guesses soon after,
and who sees that viewer's frame sizes, could learn from which guesses compress better. SSH's compression
has the same exposure.

`relay.ovis.sh` writes no logs and uses the address only to rate-limit connections. It keeps only
usage counters for capacity planning: per PC (under a hash of its relay ID), bytes each way, time
connected and sessions, kept three months; no content, address or device identity
([what it keeps](../apps/relay/README.md#what-it-sees-and-keeps)). That is how
it's run, not something you can check from outside, so assume that whoever runs a relay, and the
network in front of it (Cloudflare, for `relay.ovis.sh`), can record everything above.

A PC keeps a count of its own, on the PC: what it sent and received through the relay on each of its
last seven days, in `relay/usage.json` of its state folder. Settings → PCs & devices → More settings →
**Relay data** shows it for each PC in the list: since Ovis started there, today, and over the last seven
days. It counts the frames the relay passes on, as the relay does, so what a phone sends the PC directly
(the same Wi-Fi, Tailscale) adds nothing, and a PC that passed nothing through the relay is not listed.
The sums stay on the PC: whoever is signed in to it reads them there (`GET /api/relay/usage`), and they are
sent nowhere else.

### What the relay can't do

- **Read the traffic.** The phone and the PC encrypt everything with a Noise handshake in Ovis's
  fork of paseo's implementation
  ([`packages/crypto/vendor/paseo-e2ee/`](../packages/crypto/vendor/paseo-e2ee/README.md)), and both
  ends accept only its protected mode. Two suites exist ([Suites](#suites)): suite 1 is
  `Noise_NK_25519_ChaChaPoly_SHA256`, and suite 2 adds ML-KEM-768 to it
  (`Noise_NKhfs_25519+MLKEM768_ChaChaPoly_SHA256`). The phone has the PC's public key from the QR
  code before it connects, so only the PC can complete the handshake, whichever suite runs.
- **Take the stronger suite away unnoticed.** The phone's hello travels before any key exists, so a
  relay could remove the suite 2 offer from it and both ends would still finish a valid suite 1
  handshake. The PC therefore says, inside the encrypted channel, which hello it answered
  (`hello_sha256`), and the phone refuses the connection when that isn't the hello it sent
  ([The strip check](#the-strip-check)).
- **Change, replay or slip in a message.** Every record is authenticated. A record the relay
  replays, reorders, truncates, duplicates or makes up closes the connection, and none of it reaches
  the app on either end ([`packages/mux/relay-e2ee.spike.test.ts`](../packages/mux/relay-e2ee.spike.test.ts)
  checks each case in both directions).
- **Pose as the PC.** A phone keeps the PC's public key from when it paired and refuses a PC that
  answers with another one.
- **Get in as a phone.** The PC admits a phone only with a pairing code, which travels inside the
  encrypted connection, or a signature made with that phone's own key ([Who gets in](#who-gets-in)).

What the relay can do is hold the traffic up: refuse connections, cut them or delay frames. The app
then reconnects by itself or says the relay can't be reached, and nothing you typed is sent again on
its own.

Nobody else can take the PC's place on the relay. Knowing a PC's `server_id` isn't enough: on every
socket it opens, the PC has to prove to the relay that it holds the secret key behind that ID
([step 1](#how-a-connection-is-made)), so a stranger can't push the PC off or catch its phones.

### Suites

| Suite | Noise name | What it adds |
| --- | --- | --- |
| 1 | `Noise_NK_25519_ChaChaPoly_SHA256` | the classical handshake every Ovis peer speaks |
| 2 | `Noise_NKhfs_25519+MLKEM768_ChaChaPoly_SHA256` | a hybrid: X25519 and ML-KEM-768 together |

The phone's hello carries both offers: the classical one every PC reads, and an `ovis` field with
`suites: [2, 1]` and the suite 2 message. A PC that supports suite 2 answers it; any other PC
ignores the field and answers the classical offer as it always did. Nothing forces suite 2 on an
old peer: an old app never offers it, and an old PC never sees anything it doesn't read.

What suite 2 protects: traffic someone records now against a later break of X25519, since the
session's keys then also depend on the ML-KEM secret. What it doesn't: the PC is still
authenticated by its X25519 static key, so someone who can break X25519 while the session runs can
pose as the PC. That needs a post-quantum static key or signature, which is a later suite.

Neither end falls back on its own. A phone whose suite 2 handshake fails closes with `4002` and
doesn't retry with the classical offer alone; a PC that fails to handle a well-formed suite 2 offer
closes the carrier and never answers classically in its place.

**Turning suite 2 off on a PC.** Set `OVIS_RELAY_SUITE2=0` in the environment of the PC's Ovis
server. The PC reads the running server's environment once per connection, when the hello arrives.
A service file or a shell's environment isn't the running server's, so a change there takes effect
once the server restarts with it. With it, the PC answers every phone on suite 1. There's no setting
for it in the app. Unset, the PC accepts suites 2 and 1.

### The strip check

The phone offers `e2ee-suite-1` in `HELLO`. A PC that knows it always selects it and puts
`hello_sha256` in `WELCOME`: the base64url SHA-256 of the exact hello text it answered,
43 characters with no padding. Both ends hash the message as it came, before parsing, with nothing
normalised. `WELCOME` travels inside the encrypted channel, so the relay can't read, change or add
it.

The phone compares it before it does anything else with that `WELCOME`:

1. **The digest differs.** The hello was changed on the way. The phone closes the carrier with
   `4012` and fails the open with `SecurityOfferChangedError`. It sends nothing more on that carrier
   and opens no stream.
2. **The digest matches.** The PC answered the hello the phone sent, so whatever suite it chose was
   its own choice. The phone connects.
3. **No `WELCOME` carried the field, and `AUTH_OK` arrives.** The PC is older than this feature. The
   phone connects.
4. **The feature is selected but the field is missing or malformed.** That's a broken PC, not a
   strip: a protocol error, with no `4012` and no notice.

The check covers the whole hello text, works on first contact and needs nothing stored. What it
doesn't cover: a PC that honestly chose a weaker suite (that connects), and what the phone sent
before the check could run (on suite 1, `HELLO`).

### What you see when security changes

**The blocked screen.** A `4012` never turns into a retry loop:

1. A `4012` on a relay lane ends that lane only. A direct lane still under way goes on.
2. If no direct lane is under way, the app tries the PC's direct carriers once, alone.
3. If that connects, the session runs on the direct path.
4. If it doesn't, the app stops on **Connection blocked**: the relay changed the security offer,
   with the PC's name, **Try again** and **Back**. No timer tries again.
5. A `4012` on a direct lane with no relay behind it is final at once, and the screen says "the
   network" where it said "the relay".

The refusal is kept per PC and per route, so the sidebar and every other part of the app open
nothing for that PC (rows show "connection blocked" with **Check again**) until someone presses
**Try again** or **Check again**.

### Rekey and resume: what they protect

**Rekey.** A phone that offers `e2ee-rekey-1` and a PC that selects it switch each direction's key
every `T` records: at each multiple of `T`, both ends replace the key with Noise's `REKEY` of it and
zero the old one. `T` is in `WELCOME` as `rekey_every`; the default is 65,536 records per
direction, and a PC may use any value from 64 to 2^32. The switch point comes from the record count
itself, so there is nothing for a relay to drop. A session that sends little keeps one key for as
long as it lives, since only records count.

**Resume.** A session can survive the loss of its carrier ([Resuming a session](#resuming-a-session)).
Each accepted resume starts new traffic keys from a resume secret, and replaces that secret with a
new one (the ratchet).

What they give is about erasure, and it starts when the erasing is done, not when a rekey or a
resume is accepted. Take a generation whose resume was confirmed. Once the secret it started from,
its own traffic keys and every copy that could give them again are erased on a device, a later copy
of that device's memory doesn't open that generation's records. The same holds for the first
carrier, whose keys came from the handshake. An earlier epoch of a direction is protected under the
same condition: rekey replacing its key isn't enough on its own. Every copy that could give that key
again has to be erased too, the resume secret its carrier started from included. The PC can keep
that secret as the base after it retires a carrier that was accepted and never confirmed, and while
it does, the base gives that carrier's keys and every later epoch again.

What they don't cover:

1. **The current epoch.** A copy of the traffic keys in use opens the records of the epoch each
   direction is in, and every later epoch of that carrier.
2. **A resume that was accepted and not confirmed**, for as long as the secret it started from is
   kept. The PC keeps that secret until the resume is settled, so for one resume window at most
   (300 s by default, never more than 600 s). Neither end sends an application frame on such a
   carrier: the PC sends nothing before it's confirmed, and the phone sends only a frame count
   before the PC's proof. That count is the one thing such a copy could open.
3. **Recovery after a compromise.** Whoever holds the current secret can follow later resumes, since
   the nonces travel in the clear. A ratchet step isn't a new key agreement; only a full handshake
   brings new key material.

Erasure is best effort. Both ends run JavaScript, where zeroing means filling the byte arrays this
code owns. The runtime may have copied a buffer and a library may keep state of its own, and
neither can be wiped from here. No secret goes into a string, a log line or an error, and every way
out of a state that held one zeroes it. A PC that is stopped, or whose event loop is held, keeps
those arrays until it runs again.

### The hosted app is a trust root

The encryption ends in the app on the phone, and that app comes from `app.ovis.sh`. It holds the
phone's key for each PC and shows everything the PC sends, so whoever controls what `app.ovis.sh`
serves (the maintainer, and Cloudflare Pages, which hosts it) could serve a version that copies both
somewhere else. No protocol protects against the end it runs in.

What keeps that in check:

- Only the Release workflow deploys it, from a release tag, never from a branch or a laptop. Each
  GitHub release carries that build as `dist-shell.tar.gz` with its SHA-256, so anyone can compare
  what `app.ovis.sh` serves with what the tag builds ([Releasing](development.md#releasing)). Your
  browser doesn't make that comparison for you.
- The app's own pages run scripts from `app.ovis.sh` only. Their Content-Security-Policy is the one
  the PC's own server sends, with only the relay's `wss:` connections, the account service (`https://account.ovis.sh`) and
  `blob:` media and frames added (`shellContentSecurityPolicy()` in [`packages/protocol/web-policy.ts`](../packages/protocol/web-policy.ts)). A rendered
  HTML page from the PC runs apart from them, in a sandboxed render host with the PC's own policy
  for rendered pages ([Files](#files)).
- The host sees requests for static files: the phone's address, and the PC's relay ID in the path
  (`/s/<server_id>/`). It never gets the pairing link's `#offer=` part, which browsers don't send, or
  any of the traffic, which goes to the relay. What a page shows is in the fragment too: the file a
  tab of its own or a raw file opens, the workspace, pane and file the app's address names, the pane
  a tapped alert opens (`/s/<server_id>/#read=…`, `#ws=…&pane=…&file=…`; a PC's own server keeps
  them in the query, [`apps/web/src/lib/pageQuery.ts`](../apps/web/src/lib/pageQuery.ts)). An address from an older
  build with them in the query still reaches the host with that page's load (in its request, and as
  the referrer of the files the page loads before the app starts); the app then moves them into
  the fragment, for that entry and any older one Back lands on. A PC's file the app shows is
  answered inside the phone by the app's service worker (`/s/<server_id>/~/api/…`), so its path
  never leaves the phone either, unless such a file address is copied out and opened in a browser
  without the app.

Once a phone has opened a PC, the app's service worker starts that PC's page from the copy of the
app it kept and fetches `app.ovis.sh`'s in the background for the next open
([`apps/web/public/sw.js`](../apps/web/public/sw.js)), so a reopen doesn't wait on the host. A new release, a fix
included, therefore reaches a phone on the open after the one that fetched it. A copy kept more
than a day ago is not opened first: the host is asked, the copy is used only when it doesn't
answer. A PC newer than the app reloads the page once onto the host's copy at once (`reloadPage` in
[`apps/web/src/lib/relay/updateFlow.ts`](../apps/web/src/lib/relay/updateFlow.ts)).

To take `app.ovis.sh` out of the picture, [host the app yourself](guide.md#running-your-own-relay).

### Who gets in

A device reaches a PC through the relay in one of **two admission modes**:

1. **Account login.** Sign in on the PC (`ovis login` or **Settings → PCs & devices → Add a connection → Ovis relay**) and on your devices; the PC reads its account's snapshot from `account.ovis.sh` and admits every eligible device key directly ([Linking devices with an account](account.md)).
2. **QR code / pairing link.** Scan or paste a `#offer=` link carrying a six-digit one-time pairing code (shown in Settings or printed by `ovis pair --relay`).

**Pairing.** While the relay is online (or while a direct carrier is listening on the LAN/Tailscale),
**Settings → PCs & devices** on the PC shows a QR code
holding a link of the form `https://app.ovis.sh/s/<server_id>/#offer=<data>`. The data names the PC
(`server_id`), its public key, the relay's address, a pairing code, the PC's host name (at most 64
characters), which the phone lists the PC under, and optionally ranked `direct` carrier hints
(Tailscale first, then private RFC 1918 LAN addresses; never `169.254.*` link-local addresses)
([`packages/mux/relay-offer.ts`](../packages/mux/relay-offer.ts)). It sits in the link's fragment, which
browsers never send to a server, and the app takes it off the address bar before anything else runs
([`apps/web/src/lib/relay/boot.ts`](../apps/web/src/lib/relay/boot.ts)). Since a PC's `server_id` is worked out from
its public key, a link whose key doesn't give its `server_id` can't be that PC's: the app refuses it
every time it's opened or pasted, before any connection, and saves or removes no key
(`forgedOffer` in [`next/bridge/lib/relay/shellState.ts`](../next/bridge/lib/relay/shellState.ts)). The code is the same kind the Devices group
shows: six digits, good for ten minutes, spent after five wrong tries. The PC makes at most 10
pairing codes in 10 minutes, and after 20 failed relay pairings in 10 minutes it takes none for the
next 10: a pairing tried then ends with `auth_failed`, and the phone shows **That pairing code no
longer works**.

**Device keys.** Pairing makes a key pair on the phone for that one PC: ECDSA P-256, made by
WebCrypto as non-extractable, so no script, the app's own included, can read the private half out.
The phone keeps it in IndexedDB (`ovis-relay`), never in `localStorage`. The PC keeps only the public
half, as `relay_public_key` in its device list (`devices.json`). On every later connection the PC
sends 32 fresh random bytes, and the phone signs `ovis-relay-auth/1`, those bytes and the PC's
`server_id` with its key (`matchRelay` in [`apps/host/services/access/devices.ts`](../apps/host/services/access/devices.ts)). A signature
the relay saw is therefore no use later, or with another PC.

**What doesn't count through the relay.** The token, device cookies, a Tailscale login and being
"this computer": only the phone's key does. A request through the relay keeps only a short list of
headers ([below](#requests-through-the-mux)), never `Cookie`, `Authorization`, `Host`, `Origin` or
forwarding headers, and signing in with the token answers 403 `device_key_required`. A phone on the
relay can't start or stop the relay, show its QR code or reset its identity (403 `local_required`). A pairing
code admits whoever holds it. On a PC linked to an account, only a paired phone that is linked to that
account, with drive access, may start one through the relay; any other, a phone that came in by its
account sign-in alone included, gets 403 `account_required` (`read_only` for a watch device), and its
page offers no code. On a PC in no account, any paired relay device that can type
may still start one under Devices, as before.

**Who controls the relay.** Start, stop, pairing offers and identity reset require drive access
and a direct connection to the PC. A watching device may read the state but cannot change it:
it gets 403 `read_only`.
Settings shows a disabled switch, an explanation of the direct-owner requirement, no offer and
no reset. Open Ovis on the PC or at its direct address, using the owner's access token or a
paired device with drive access instead.
The hosted shell hides the group because mutations
over the relay answer 403 `local_required`. While the relay is off an offer answers 409
`relay_off`; while it is in error and no direct carrier is listening it answers 409 `relay_offline`
(with a direct carrier bound, the offer still mints with `direct` hints so pairing works on the local
network or Tailscale even when the relay is unreachable).
An offer asked for with the header `x-ovis-no-account-only: 1` (the QR code of the Ovis relay tab
of Add a connection, which puts the PC in the account named for it) is made only while the PC is in no
account and an account is named for it: a PC in an account answers 409 `in_account`, one that no
account was named for 409 `no_account_named`, and the code of such an offer ends when the PC joins
an account ([account.md](account.md#how-it-works)). That code pairs through the relay
only: `POST /api/devices/pair` at the PC's own address answers it 401 `invalid_code`. A device that
pairs with that code through the relay is no device of the PC until it has linked itself into an
account: until then it reads its own account status and sends its link, and nothing else (403
`link_required`), and one that has not linked after 30 seconds is gone. An offer asked for without
the header never carries that code: with it pending, the offer starts a code of its own, which
replaces it.
An offer asked for with the header
`x-ovis-expect-account: <account id>` is such a code made for that one account: a device that
pairs with it is taken into that account alone, the answer repeats the account and names the
code, and `POST /api/relay/offer/keep` reads by that name whether the code is still pending and how
it ended ([account.md](account.md#adding-a-pc)).

**A start that fails.** If a start fails before the PC's relay link exists, the switch stays
off and the panel shows **The relay did not start: …** with the reason and **Try again**. Nothing
retries that failed start automatically. A link that already exists stays on while retrying a
connection error.

**What it may do.** A phone paired through the relay gets the same access as a device paired with a
code: it can type into terminals and change settings. Every pairing, through the relay or not,
makes such a device, and the app has no way to make a paired device watch-only.

**The device gate.** Turning the relay on in an install with no token and no paired device closes
the device gate first, so from then on a new browser on the LAN or behind a proxy needs a pairing
code as well ([Access and safety](guide.md#access-and-safety)).

### A PC with no screen

A PC you reach only over SSH (a home server, a desktop in another room) links itself from its own
terminal, with the same rules as its Settings page. The installer's `ovis` command runs them
([In a terminal](guide.md#in-a-terminal)); from a checkout, or on Windows, `bun apps/cli/plugin.ts`
takes its place:

```bash
ovis login                # sign in to your account, type yes at its name, then press Add for this PC on a device of it
ovis login --account <id> # the same, checking the account against the id instead of asking (a script, an agent)
ovis login --google       # sign in at Google's own device page (--github: GitHub's)
ovis login --no-browser   # show the address and code only (the default over SSH or without a desktop)
ovis pair --relay         # the relay QR code and pairing link, renewed until Ctrl+C
```

The installer runs `ovis add` as its last step when it is given `--add`
(`curl -fsSL https://ovis.sh/install.sh | sh -s -- --add`), at a terminal you can answer at and
while the app runs. What was typed in that terminal while the installer worked is discarded before
the step starts, so it answers nothing the step asks; where the installer cannot discard it, it
prints the command instead. On a PC where herdr was not running (installed just now, or stopped),
the installer first starts it, so the app is up for the add, and on a server sets up what starts it
again at boot ([Quick start](guide.md#quick-start)). With the account named, nothing is asked, so one
line adds a new server from a script or a coding agent, with no terminal
([INSTALL.md](../INSTALL.md) says how an agent runs it and relays the sign-in code):

```bash
curl -fsSL https://ovis.sh/install.sh | sh -s -- --add --account <id>
```

It runs `ovis add --account <id>` and exits non-zero when the PC was not added. A release whose add
does not take `--account` (before 0.5.10) is not started that way, since it would not check the
account; the installer says to update first. Afterwards `ovis status --json` on the PC names the
account it is in.

`login`, `add` and `link` are one command under three names. On a desktop, `login` opens the sign-in
page in the browser itself, as `codex login` does; the address and code stay on screen for another
device. Both `login` and `pair --relay` turn the relay on first when it is off.

- **`login` (also `add`)** signs in the way a PC's own page does: it prints the Ovis sign-in page
  (`https://account.ovis.sh/link`), a code and a QR code of the page with the code filled in. On any
  device, open it, check the code, choose **Continue with GitHub** or **Continue with Google**, sign
  in, and confirm. An account service without that page, or `--github` / `--google`, uses the
  provider's own device page and its code instead. Signing in adds nothing by itself, but whoever
  signs in with that code (or its QR code) names the account this PC may join, and a code can leak:
  a scrollback, a shared screen or tmux, a recording, an agent's transcript. So before anything is
  listed the command names the account that signed in by the start of its id, with the provider (the
  service gives it no e-mail), and says where to compare that id; then what the account lists; then
  the question:

  ```
  Ovis account acct_1a2b3c4d (signed in with GitHub).
  Compare this ID with Settings → Manage account → Account ID in your
  Ovis app, or with ovis status on a PC you already use.
  That account lists:
    - Desk (added 2026-10-02)
    - Laptop (added 2026-11-20)
  Is this your account? Type yes to add this PC to it:
  ```

  The id is what to compare. The names are the account's own word: someone who got the code first
  can sign in with an account of their own whose PCs carry your PCs' names. Anything but yes (in any
  case, full-width too) ends the run with nothing listed.
  With `--account <id>` it checks the account against that id instead of asking, and ends with
  nothing listed when it is another account. The id is all of the account's id or its start as `ovis
  status` shows it on a PC already in the account (12 characters); **Manage account** in Settings
  shows the same. Where the command is not run in a terminal (its input or its output is not one: a
  pipe, a script, CI, a coding agent's shell), nobody can type yes, so it runs only with
  `--account` and otherwise refuses before the sign-in, in one line that says to pass it or run in a
  terminal. That is the way to script it: `ovis add --account <id>` prints plain lines with no cursor
  control, the sign-in address and code first (and the QR code of the page), then **Added. Open (this
  PC) from My PCs.** and exit code 0, or a line saying why not and a non-zero exit. Under the fleet
  preview it asks at a terminal only, `--account` or not.

  Then it reads this PC's relay identity (`server_id`, `public_key`, `relay`, `name`) from `GET /api/relay`,
  lists this PC in the account with its own key proof ([Adding a PC](account.md#adding-a-pc))
  and waits: **Open Ovis on your phone or another PC and press Add for (this PC)**. Every device signed in
  to that account with a sign-in of its own shows this PC's card, **Add this PC to your account?**,
  with the name the PC gave itself, the system it runs (the command sends this PC's platform) and
  roughly where it asked from, when it was listed and the minutes left. **Add** there is the
  account's one-press admission of this PC (`POST /v1/pcs/{server_id}/admit`, [Adding a
  PC](account.md#adding-a-pc)): the account service takes it from a sign-in made in that app
  within the last 10 minutes, or an older one that the phone app or app.ovis.sh proves by itself with
  the key that sign-in registered (any other sign-in older than that gets **Sign in again**, and the
  add goes on after it), within the account's daily cap of such adds, and tells the account's other
  devices. The command asks this PC every 6 seconds (every 15
  after the account service did not answer it) to take that admission (`POST /api/account/one-press`
  with the account that signed in): the PC asks the account service itself, with its relay key's
  proof, so only an admission by that account, made for this PC's listing, binds it. Then the PC
  names that account for its relay pass again, which asks for the pass the account now gives it,
  and the command says **Added.** once the relay is online (when it is not within 30 seconds, it
  says so: the PC is in the account all the same). The sign-in ends with the command; nothing of it
  is kept on this PC.

  The wait lasts as long as the card offers **Add**: 10 minutes from when this PC was listed, so less
  for a listing an earlier run left, and none for one listed more than 10 minutes ago, for which the
  card offers **No** or **Remove from my account** only (the command says so). The account service
  counts its own 10 minutes from the sign-in that listed the PC, a little before the listing, so an
  **Add** in the wait's last seconds may be refused (`listing_expired`). A PC the account lists as
  its own already (an **Add** pressed for an earlier run) shows no card: the command takes that
  admission while it lasts, and after its 10 minutes says to remove the PC from the account on
  another device and run `add` again. When the run ends without the add (the 10 minutes, Ctrl+C, a
  SIGTERM, the terminal closing, a refusal at the PC), it first reads which account this PC is in (it
  may have taken the admission as the run was stopped, or during the relay's wait): in the account
  that signed in, it says so, with **If that is not your account, run `ovis logout` now**; in
  another, it reports both and points to **Revoke all** in Settings → PCs & devices. In none, it
  tries to take this PC off the account's list, which its sign-in may do only for a listing it made
  and nobody admitted, so the listing can stay; it says where the PC is: off the list and in no
  account; no longer listed, since a device chose **No**; still listed, as a device pressed **Add**
  just then (run `add` again within the 10 minutes to finish) or an earlier run listed it; or not
  known. On a PC already in an account it says so, with the start of that account's id, and signs in
  to nothing (with `--account` naming another account it fails instead, and says to run `ovis logout`
  first: a script never reads another account as done). With `OVIS_ACCOUNT_SERVICE_URL=off` it points
  to `ovis pair --relay` instead.
- **`pair --relay`** prints this PC's relay pairing link (`POST /api/relay/offer` with
  `x-ovis-pairing: new`) and its QR code drawn in the terminal, and renews the offer as each ten-minute
  code runs out until Ctrl+C. Ctrl+C, SIGTERM, SIGHUP (the terminal closing), or any error, takes
  back the offer it made (`POST /api/devices/pair/cancel` with `{ "code", "id" }`, leaving any
  pairing started since, in Settings or on another device, intact). A PC that runs the machine
  profile makes no such code (409 `machine_profile`): it takes devices through its Ovis account, so
  `pair --relay` says so, points to `add`, and has nothing to take back.

`ovis status --json` prints where the PC stands, for an agent to read before or after:
`{ "version", "running", "server_id", "relay": { "on", "connected", "phase" } | null, "account",
"account_known", "waiting_for_add", "problem" }`. `account` is the id of the account the PC is in (null for
none), told only to the app's owner, as `ovis status` names it: `account_known` is false where the
command was not let in as the owner. `waiting_for_add` is true while a run of `add`
(or the PC's own window) asked for its admission in the last 30 seconds and found none yet (null
from an older Ovis). `problem` is null unless the PC answered that it cannot read
its own account state and lets only itself in: then it is what the PC could not read (a file, a
folder), and the other account fields are unknown. Where the command's shell may not open network connections (an agent's
sandbox), `running` is null, as it is not known, and `problem` says so. `server_id` comes from this PC's own window or CLI only (`GET /api/relay`
names `server_id`, `public_key`, `name`, and `relay_account` to no other caller). Nothing in it is a token, a key or an e-mail address.

**Which copy runs.** An in-app update (**Settings → About**) installs a new release beside the
plugin checkout and does not replace the checkout. `link` follows the release that runs, as
`phone-setup` does, from the first checkout that has it on. A checkout from before `link` prints
the usage line without it: reinstall the plugin (`herdr plugin install ovis-sh/ovis`), which
replaces the checkout, then run it again. A checkout from before `add` and `login` does the same
for those two names, and its `link` still works. A server too old for it (no account routes) is named as
such: `link` says to update it rather than failing on the first request.

**Who counts as this PC.** `link` talks only to an Ovis on a loopback address, with the token the
plugin reads (`OVIS_TOKEN`), and refuses a server named by any other address. It cannot tell
where a loopback port leads: an SSH port forward (`ssh -L`) to another PC's `127.0.0.1:7317` looks
the same, and links that PC. That is the server's own rule too: without `OVIS_TOKEN`, every
connection from loopback counts as the PC itself, which includes any other user account on the PC
and anyone who can forward a port to it. On a PC that others log in to, set `OVIS_TOKEN`
([Access and safety](guide.md#access-and-safety)); `link` then needs it too.

### Ending access

- **Revoke**, under **PCs & devices** on the PC, closes that phone's relay connections at once:
  its terminal sockets close with code 1008, its requests are cancelled and the session ends with
  `auth_revoked`. The phone deletes its key for that PC and says it was removed.
- Turning the relay off closes every relay connection (terminal sockets with code 1001) and the PC's
  link to the relay. While it's off, the PC makes no connection to the relay at all.
- **Reset relay identity**, below the switch, gives the PC a new `server_id` and key pair and
  removes every phone paired through the relay. Use it when a QR code or pairing link may have been
  seen by someone else: with the PC's public key from it, they could try pairing codes, though they'd
  still need a valid one.
- A relay identity file that can't be read is never replaced silently, since a new identity cuts
  off every paired phone: the relay stays off (`identity_unreadable`) until **Reset relay identity**
  makes a new one. A link that leads nowhere counts as such a file: bring its target back (mount the
  disk, say) and the phones stay paired. That includes an identity made by a prerelease build, from before the PC proved
  its key to the relay: reset it, then scan a new QR code on each phone. The identity lives in `relay/identity.json` under `OVIS_STATE_DIR`, readable by
  your user only.

**Serve-only installs.** `OVIS_TAILSCALE_SERVE_ONLY=1` says `tailscale serve` is the only way into
the PC. The relay would be another, so it can't be turned on there, no phone is admitted through
it, and the identity reset is refused.

## How a connection is made

1. **The PC connects.** With the relay on, the PC chooses its primary relay (a regional relay if faster,
   else `wss://relay.ovis.sh`; see [Regional relays](#regional-relays)) and opens a control WebSocket to
   `<relay>/v1/ws?server_id=<id>&role=server&v=1&proof=1&public_key=<64 lowercase hex>`.
   The `server_id` is the first 16 bytes of
   `SHA256(UTF8("ovis-relay-server-id-v1") || public_key)`, encoded as 32 lowercase hex digits. Before the
   relay lets that socket, or any data socket below, take the PC's place, it sends a fresh
   challenge, and the PC answers with a code only its secret key can make (X25519 and
   HMAC-SHA256, tied to the `server_id`, the socket's role and its connection ID). The relay closes
   the socket with `4401` when the PC didn't offer the proof at all, when its key doesn't match the
   `server_id`, or when the answer is wrong. A challenge left unanswered for 10 seconds, or answered
   after that, also closes it with `4401`. At most 16 proofs may be pending per PC; a new one
   displaces the oldest with `1013`. The PC closes the socket itself with `4000` when the challenge
   it got is invalid or out of order. It retries these transient refusals with its usual backoff,
   including `4401` with `server proof timed out` or `invalid or expired server proof`.
   Only a control-socket `4401` with `server key does not match server_id` or `invalid server key`
   stops the PC retrying, and its relay status shows that error. A refused data
   socket only ends that phone's connection: the status stays online and gives no reason (`packages/crypto/relay-server-proof.ts`,
   [the relay's side](../apps/relay/README.md#what-it-answers)). The PC allows 15 seconds for the control
   socket to open. It sends a keepalive every 10 seconds and counts the relay gone after 30 seconds
   without an answer. Either timeout starts the retry timer immediately, even if the old socket is
   still closing. The PC reconnects after 1 second, then 1 second longer per failed attempt
   up to 30 seconds, each wait varied by up to 20%. A successful `sync` resets that delay.

   If a second copy of the same PC keeps taking over, the relay closes the older control with
   `1008` and `replaced by a newer control socket`. Consecutive replacements within a minute
   of each sync use their own increasing delay on that relay. A network loss, a different
   close or a connection that lasted a minute clears the streak. From the second consecutive
   replacement, the PC waits for a pong before opening a warm socket, and until it dials again its relay status says that
   another Ovis uses this PC's relay identity. Clients arriving
   earlier get a data socket on demand. A wall-clock vs
   monotonic-clock wake detector ([`packages/mux/relay-wake.ts`](../packages/mux/relay-wake.ts)) watches for OS
   sleep/wake jumps. On wake the PC gives an open, proven control socket 3 seconds to answer a
   ping. A healthy connection stays open. Otherwise the PC redials without waiting for the
   30-second keepalive timeout or a pending backoff timer
   ([`apps/host/relay/link.ts`](../apps/host/relay/link.ts)). Control messages are limited to 4096
   characters before parsing, with no control-message rate limit: arrivals and departures drive them.
   The challenge is `{"type":"server_challenge","public_key":"<ephemeral X25519 hex>","nonce":"<32 random bytes hex>"}`;
   the answer is `{"type":"server_proof","answer":"<HMAC-SHA256 hex>"}`. The MAC key is the raw
   X25519 shared secret, and the message is
   `nonce || UTF8(server_id + NUL + role + NUL + connection_id + NUL + "ovis-relay-server-proof-v1")`,
   with role `control`, `data` or `warm` and an empty connection ID for `control` (the generation for `warm`). The relay rejects an all-zero
   shared secret and compares the MAC in constant time. This proves the PC's secret possession to
   the relay; it does not authenticate the relay to the PC or replace the phone's Noise handshake.
2. **The phone connects.** The app opens the same address with `role=client`. The relay gives the
   connection a random ID and tells the PC, which opens a data WebSocket for it, and from then on the
   relay passes frames between the two sockets byte for byte
   ([what it answers](../apps/relay/README.md#what-it-answers)). So that a phone does not wait for that
   socket to open and prove itself, a PC whose relay says it takes one (`"warm":"<generation>"` in
   `sync`, new for each control socket) keeps one data socket proven in advance
   (`role=server&warm=<generation>`), which goes with that control socket. The next phone takes it at once:
   the relay tells it `{"type":"bound","connection_id":"…"}` before the phone's first frame, tells
   the control socket nothing, and the PC opens the next one. A warm socket proves itself like any
   other and only carries what the phone and the PC encrypt end to end, so it changes nothing the
   relay can see or do.
   A phone takes one of eight answered-client slots only when the PC's data socket sends its first
   non-keepalive frame. Up to four unanswered phones may wait; a fifth displaces the oldest with
   `1013`. A waiting phone closes `1013` after 15 seconds in which the PC could answer, reset when
   its data socket attaches. While no PC is connected, it instead waits at most 30 seconds
   from its arrival or the PC leaving, keepalives or not, then closes `1013` with
   `the server is not connected`. That deadline survives a relay eviction. A PC returning in
   time gives it the full 15-second answer deadline again; answered clients have no such deadline.
   Lost buffered frames after a relay eviction close the phone `1012` when its data socket
   attaches or the phone sends again.
   When a connection that had been up for 10 seconds drops, the phone connects again at once, as a
   direct connection does; otherwise, and after an attempt that failed, after 0.25 seconds, then
   after a step twice as long after each failed attempt, up to 30 seconds; from the
   2-second step on, each wait is drawn between half and one and a half times the step (so at most
   45 seconds), so phones that one relay restart dropped do not come back in step. A retry armed
   while the page is hidden waits at least 1 second, and showing the page connects at once. A
   sleep/wake clock-jump detector ([`packages/mux/relay-wake.ts`](../packages/mux/relay-wake.ts)) also closes
   half-open channels and cancels backoff on OS resume so reconnects start immediately without
   waiting for a keepalive timeout.

   While the new screens are visible, the page checks for unacknowledged frames every 1.5 seconds.
   If any are outstanding, or the connection has been quiet for twelve seconds, it asks the PC for a
   PONG. This automatic check allows three seconds for a reply, even on a connection that answered
   quickly while idle. Each sign of progress gives the PC more time. A recently opened connection
   that goes silent gets the usual short pause before another try. **Check again** probes a connection
   that still looks open first, and redials if it hears nothing within one to three seconds.

   After an attempt that waited its whole time at the relays for a PC that is away, a page on screen asks again
   after 1 second; a hidden one, and one a relay turned away because too many wait there, keep their
   growing wait. A resume waits by the same rule
   ([`next/bridge/lib/relay/transport.ts`](../next/bridge/lib/relay/transport.ts)).
3. **Handshake.** The phone and the PC run the Noise NK handshake over those sockets, with the PC's
   public key from the QR code.
4. **Admission.** Inside the encrypted channel they speak Ovis Mux v1. The phone sends `HELLO`
   (version 1 and the features it offers). The PC checks it (version 1 offered, no required feature
   it can't select) and answers with one authoritative `WELCOME` carrying version 1, its selected
   features (`hello_sha256`, `rekey_every`, `resume_window_ms` when selected), its limits, 32 fresh
   random bytes (`nonce`), `server_version`, `relay_protocol` and `min_supported_client`. The phone
   then sends `PAIR` (the first time, with the six-digit code) or `AUTH` (later, with its signature),
   and the PC answers `AUTH_OK`. Nothing else is accepted before that. The phone saves a new PC's key
   only on `AUTH_OK`, so a link whose PC never admits it takes no PC's place on the phone. The PC
   closes a connection that has not signed in or paired within 15 seconds of opening its data socket;
   completing the protected handshake alone does not cancel that deadline. Verification already in progress gets at most 5 more seconds
   to finish and send its acknowledgment. Only signed-in sessions count in Settings: at most eight
   on the PC, with at most four for one device key. A fifth session for that device closes one with
   `resource_exhausted`: first one the PC holds for a resume, then the oldest by sign-in order, not by the order their sockets opened.
   Every window of a browser is the same device, so a fifth window takes the place of another
   ([`next/bridge/lib/relay/pcPlace.ts`](../next/bridge/lib/relay/pcPlace.ts)). A window in the background
   that lost its place waits until it is shown. A window on screen comes back by itself after 1 to 3 seconds, at most
   once in two minutes: it takes the place of the next one, until that is a window in the background. Hidden before it is back,
   it waits as well.
   Pushed out again, it says that the PC is open in too many windows and waits for **Use this window**.
   One whose session the PC closed while it held it for a resume only hears `4011`, as after a restart of the PC, so it signs in
   again from the background too.
   So windows on screen never go on pushing each other out, however many there are. The four places are not more, since the relay
   lets in eight sessions for a PC in all: a browser with more of them would shut out the person's phone.
5. **Requests.** Every request, event stream and WebSocket the app opens becomes a stream of the
   mux. The PC runs it through the same handler as a browser's request (`handleRequest` in
   [`apps/host/routes/dispatch.ts`](../apps/host/routes/dispatch.ts)), with the paired device as the one asking, so every
   permission check applies as before.

The phone gives up on a step after 10 seconds without an answer from the relay ("Could not reach this
machine", saying it could not reach the relay), 15 seconds without one from the PC ("Machine offline"; 25 seconds on
a reconnect, `RECONNECT_PC_ANSWER_MS`), or 10 seconds for the PC to finish admitting it ("Could not reach this
machine", saying the PC answered but did not finish connecting). A connection that drops later comes back by
itself — at once if it had been up for 10 seconds, otherwise after 0.25 seconds and then twice as long each
time up to 30 seconds (step 2 above) — and at once when the phone
is back online or the app back in front. Nothing is sent again: a request that was under way fails,
and text you typed waits as a draft, as after any disconnect.

## Resuming a session

Without resume, a lost carrier ends the session: every stream dies, the terminal reconnects and the
PC sends the whole screen again. With resume, the session waits for a new carrier for a while, and
nothing has to be repainted.

**Who gets it.** A phone offers `e2ee-resume-1`, and the PC selects it and names its window in
`WELCOME` (`resume_window_ms`, 1000 to 600000; 300 s by default). Only a session that signed in
with `AUTH` and has opened a stream can be resumed. A session that paired (with a code) can't; its
device signs in with `AUTH` from the next connection on. An
old app never offers resume and an old PC never selects it, and either way a lost connection means a
fresh sign-in, as before.

**What is kept.** On both ends the mux engine, its streams and, on the PC, the session's core client
stay parked for the window. Their timers stop while the carrier is gone. Each end keeps a copy of
every frame it sent that the other hasn't acknowledged yet; that buffer is exactly the frames in
flight, so it holds at most 424 KiB each way. Nothing is written to disk: restarting
the PC or reloading the page ends the session, and the next connection is a full handshake.

**How it goes.** The phone opens a new carrier and, in place of a Noise hello, sends
`e2ee_resume`: the session's public id, a generation number, a fresh nonce, its two frame counts and
a MAC under a key from the current resume secret. The PC answers `e2ee_resumed` with its own nonce
and counts. Both ends derive new traffic keys from the secret and the two nonces, and each sends
again only the frames the other's authenticated count says it lacks. No stream closed, so no
`attach` is sent and no screen is replayed.

The new carrier stays provisional until each end has seen a record from the other on it. The phone's
first record is a receipt with its frame count; the PC's first record, sent once it has settled the
resume, is its proof. Before that the PC sends nothing but its answer, and the phone nothing but its
receipt. Presence lists a device as connected only while its session has a confirmed carrier.

**Refusals.** The PC refuses with a message, then closes the carrier with the same number, because
the relay doesn't pass close codes from one side to the other:

| Code | Reason | When |
| --- | --- | --- |
| `4010` | `stale_generation` | the request is genuine but not newer than the last one the PC accepted: a replay, an older attempt, or another lane of the attempt it just accepted |
| `4011` | `unknown_session` | everything else: the session expired, was evicted or closed, the PC restarted, the device was revoked, the MAC verifies under no secret the PC still holds, or the message is malformed |

A refusal isn't authenticated, so it ends only the lane it arrived on. A valid request sent again on
a new carrier gets `4010` while the secret that authenticated it is still held and `4011` once it's
erased; a relay that carried a request can learn roughly when the resume was settled that way, and
nothing more. The same bytes again on the carrier that accepted them get the cached answer again,
while that carrier is still attached and unconfirmed and before both the session's deadline and the
carrier's cutoff. That never makes a second accept.

**Attempts and the wait.** One attempt has one deadline on the phone: 5 s for the answer and the
proof together, whichever carriers race. When the relays say the PC is away and the phone holds
nothing the PC hasn't confirmed, that deadline moves on 5 s at a time while no answer came, up to 25 s:
the request waits at the relays and goes through the moment the PC is there. Once an answer is taken
the deadline moves no more, so the proof is never due later than 5 s after it. Asking every few
seconds instead would open ten sockets a minute on each relay, whose limit is 30 a minute for one
address. An attempt misses when it reached the PC (the relay said
the PC is there, a direct socket opened, or an answer passed its checks) and didn't resume the
session. An attempt that never reached the PC isn't a miss. After two misses the phone does a full
handshake, with one exception that comes first: one recovery attempt per suspension, over the
direct carriers alone. It follows the first miss in which a direct socket opened, or a second miss
that cut a direct lane still opening, and it's the suspension's last attempt. A single `4011` ends
only its lane, and those that wait at a relay for a PC that is away, since the PC is there; the phone
goes to a full handshake at once when every lane of an attempt that reached
the PC got `4011`, and at least one did. A lane that never reached it, such as a direct socket that
failed, says nothing about the session. A lane that reached the PC is one with its answer, its
refusal or a direct carrier's `assigned`; a relay's word that the PC is there doesn't count for this.
An attempt that reached nothing waits the usual pause before the next one, even when a lane got a
refusal (a refusal carries no proof of who sent it); only the hello this rule gives comes at once.
The wait before the recovery attempt is up to 5 s per missed attempt, so up to 10 s of attempt
budgets when a direct socket first opens in the second miss, or when a direct open was cut twice.
That's a latency, not a bound on the
whole reconnect (pauses between attempts and the recovery attempt itself come on top), and not a
promise that the recovery attempt then resumes. While the phone waits, the PC's window can run out
(it's fixed, and can have less than 5 s left when the miss begins), the late-action margin below can
pass, or the direct path can go away. Then the outcome is today's: a full handshake and one repaint.
No secret is exposed in any of these cases.

A mux `GOAWAY` from the phone tells the PC not to hold the session: when the PC reads one, it drops
the session's resume state, and the session ends with its carrier instead of waiting for the window
(`apps/host/relay/session.ts`). The web app's own close, and a renew, send one when the carrier is
attached: the channel takes no new input or request from then on, and closes the socket once the
`GOAWAY` went out, or after 2 s if it never gets its turn (`CLOSE_DRAIN_MS` in
`packages/mux/relay-channel.ts`). A carrier that is already detached, or a `GOAWAY` that doesn't
arrive, leaves the PC holding the session until its deadline or one of the ends below. A closed tab, a killed app and a
reload send nothing either; the PC holds those sessions for the window too, and the limit of 4
sessions per device bounds how many. A suspended session keeps its place in the PC's session table and gives way before any live one is refused, and before any live one of its own device. Revoking the
device, a role change, a link to another key or stopping the relay ends a suspended session at once,
and a later resume gets `4011`. Turning direct connections off ends every session whose last confirmed carrier was a direct one, one a
resume moved there and one held since that carrier was lost included: the PC drops its resume state before
it closes anything, so a later resume over the relay gets `4011`. A session a resume had already moved to
the relay stays. A session a resume moved to another route counts there
and is shown on that route.

**A pane that kept printing.** While a device is away its terminal sockets are marked away, so it
never pauses a pane another viewer is watching. The pane arrives after the resume with no repaint
as long as the device's stream stays within the existing output limits
([`apps/host/terminal/output-window.ts`](../apps/host/terminal/output-window.ts)). They count what was already pending for that
viewer and how long it has stalled, not only what the pane printed during the gap, so a viewer
already near a limit can be stopped even when the pane prints little. One that passes the limits
repaints once, on the device that was away, and other viewers notice nothing.

**Actions that were on their way.** Nothing the user did may take effect later unannounced. Before
each attempt the app checks the gap since a carrier last delivered a record: when it's over 2 s and
the app holds something the PC hasn't confirmed (typed text, keys typed at a password prompt, a
composer send or action waiting for its answer, a request other than `GET` or `HEAD`), it doesn't
resume, and opens a fresh channel instead, where each of those fails or is offered for review as
before. Typing meets a resume in three ways:

| Typing | After the PC's proof, same session | After a miss, or when the session ends |
| --- | --- | --- |
| Sent before the carrier was lost and not confirmed | sent again once, in order; the PC's count says which frames it already has | kept for the next attempt of the same session. When the session ends it is never sent on the fresh channel: the pane holds the text for review, and says that a key sent as a password may not have arrived |
| Typed while the carrier is down and none is provisional | not sent by itself; it's in the held draft | the same |
| Typed while a carrier is provisional | offered to the pane once, when the proof arrives, if that's before the attempt's deadline: what the pane takes goes out once, in order, after the buffered frames and before anything typed later. What it refuses, and everything once the deadline is reached, goes the way of the next column | into the pane's held draft, in order, with the draft's own **Send** and **Discard**. Never sent by itself afterwards, and never dropped in silence |

A key typed at a password prompt never waits: the pane refuses it at once. An Enter is never held in
a draft, and the draft says a line break was left out. Nothing typed crosses a fresh handshake: a key
from the old session may already have run, or may have been a password for a prompt that's gone.

So an action on its way is released at most a few seconds late: the gap the check accepted, up to
2 s, and one attempt of up to 5 s. An attempt that waits longer for a PC that is away holds no such
action. These bound when the app releases it, not when the PC runs it.

## Ovis Mux v1

Ovis Mux v1 carries HTTP requests, event streams and WebSockets over the one encrypted channel:
[`packages/mux/relay-mux.ts`](../packages/mux/relay-mux.ts) has the frames,
[`packages/mux/relay-mux-engine.ts`](../packages/mux/relay-mux-engine.ts) the streams, flow control and
scheduling. Each mux frame is one encrypted message.

### Envelope

Every frame starts with 8 bytes, big-endian:

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 1 | version, always `1` (`RELAY_PROTOCOL`) |
| 1 | 1 | frame type |
| 2 | 2 | flags |
| 4 | 4 | stream ID: 0 for the session, odd numbers for the streams the phone opens |

A frame is at most 16,384 bytes, envelope included. Metadata is UTF-8 JSON with no duplicate keys;
bodies and WebSocket messages are raw bytes, never base64. An unknown type, an unknown flag or an
oversized frame ends the session before anything in it is parsed.

### Frames

For reviewers and other clients: `FrameType` and the payload types in
[`packages/mux/relay-mux.ts`](../packages/mux/relay-mux.ts) are the source, and this table changes with them.

| Type | Name | From | Carries |
| --- | --- | --- | --- |
| `0x01` | `HELLO` | phone | `protocol: "ovis-mux"`, the versions and the features it offers (the feature strings in `packages/mux/relay-mux.ts`; `direct-carrier` and `direct-tailnet`, for example, are answered in `AUTH_OK`) |
| `0x02` | `WELCOME` | PC | version 1, selected features, the limits, `nonce` (32 random bytes), `server_version`, `relay_protocol`, `min_supported_client`, and optionally `hello_sha256`, `rekey_every`, `resume_window_ms` |
| `0x03` | `AUTH` | phone | `scheme: "device-key"`, `device_id`, `signature` (64 bytes, P-256 `r` and `s`, base64url) |
| `0x0A` | `PAIR` | phone | the six-digit `code`, a `label` of up to 64 characters, `public_key` (P-256 SPKI, base64url), and optionally `kind` (`phone` or `computer`, shown only; an older PC ignores it and an unknown value is dropped) |
| `0x04` | `AUTH_OK` | PC | `session_id`, `device_id`, `role` (`drive` or `watch`), and with `direct-carrier` `direct`: up to four `ws://<private IPv4>:<port>`, and the PC's Tailscale address too for a phone that also offered `direct-tailnet` ([Direct on the same network](#direct-on-the-same-network)) |
| `0x05` | `SESSION_ERROR` | either | a `code` from [Errors](#errors-and-close-codes) and a short `message` |
| `0x06` | `GOAWAY` | either | `shutdown` or `id_exhausted`, the last stream ID taken, how long to drain (up to 5 seconds) |
| `0x07`, `0x08` | `PING`, `PONG` | either | a 64-bit number, echoed |
| `0x09` | `RECEIVED` | either | how many frames have arrived so far, `RECEIVED` itself not counted (the receipt budget) |
| `0x10` | `HTTP_OPEN` | phone | method, path and query, headers, whether a body follows |
| `0x11` | `HTTP_ACCEPT` | PC | nothing: the PC takes the request body |
| `0x12` | `HTTP_HEADERS` | PC | status and headers |
| `0x13` | `HTTP_DATA` | either | body bytes |
| `0x14` | `HTTP_END` | either | the end of a body, with trailers; flag `STOPPED` ends one cut short after `HTTP_STOP_REQUEST` |
| `0x15` | `HTTP_STOP_REQUEST` | PC | stop sending the request body |
| `0x20` | `WS_OPEN` | phone | path and query, headers, subprotocols |
| `0x21` | `WS_ACCEPT` | PC | the subprotocol and headers |
| `0x22` | `WS_DATA` | either | a message or a piece of one; flags `START`, `END`, `TEXT` |
| `0x23` | `WS_CLOSE` | either | close code, reason, and `abort` for a close that doesn't wait |
| `0x30` | `CREDIT` | either | how many bytes of a stream have been read, which opens its window again |
| `0x31` | `RESET` | either | ends one stream with a code from [Errors](#errors-and-close-codes) |

### Requests through the mux

- **Headers.** A request keeps only `content-type`, `accept`, `range`, `if-none-match`,
  `if-modified-since`, `content-length`, `x-request-id`, `x-herdr-machine`, `x-herdr-update`,
  `last-event-id`, `if-match` and `x-ovis-screen`; the PC drops any other. It gives every request the origin
  `https://relay.ovis.invalid`, marks it same-origin and asks for an unencoded body. A response keeps
  only `content-type`, `content-length`, `content-range`, `accept-ranges`, `etag`, `last-modified`,
  `cache-control`, `content-disposition`, `retry-after`, `x-request-id` and the security headers
  `content-security-policy`, `x-content-type-options`, `cross-origin-resource-policy` and
  `referrer-policy`, exactly as the handler set them, and `x-server-time` (the PC's clock as it
  answered a chat's read) to a phone that offered the `server-time-header` feature in HELLO: an
  older phone refuses a header it does not list. For the same reason `allow` goes only with an answer
  of the new API (`/v1/…`), which no older phone asks for. No cookie is ever set.
- **Bodies and event streams.** A request body may be up to 64 MiB. Responses stream as they're
  read, and an event stream such as the PC list's (`/api/machines/events`) is a response that stays
  open. A request gets the same time budget as on a direct connection: 60 seconds unless its route
  sets another, and none for the PC list's event stream.
- **WebSockets.** A message may be up to 1 MiB from the phone, and up to 3 MiB from the PC to a phone that offered
  `large-ws-messages` (`MAX_LARGE_WS_MESSAGE_BYTES`); a larger one closes the socket with 1009. Text
  has to be valid UTF-8 (or the socket closes with 1007). The terminal's own flow control works as
  on a direct connection: a terminal whose reader stops acknowledging output is closed with 4008, on
  its own socket only (on a device away for a resume, its stream is reset instead, which the device
  reads as a lost connection after the resume and attaches again from), except a herdr-core pane's only viewer, which is held for up to 60 seconds
  and gets the screen painted again when it reads on.
  A herdr-core terminal's output goes out in frames of up to 40 KiB gathered over 8 ms, not one frame
  per chunk hc sends, so a burst is a few hundred sealed records and mux frames rather than thousands.

### Files

The browser fetches a picture, PDF or video on the page by itself, so the app can't send that
request through the relay as it does its own. Instead, each one gets an address inside the PC's own
scope, `/s/<server_id>/~/api/…`, which that PC's service worker answers
([`apps/web/public/sw.js`](../apps/web/public/sw.js); only the hosted app's build switches its relay part on):

- **With the service worker.** The worker hands the request, with its `Range` header, to a window
  of the same PC whose relay connection is open. That window fetches the file through the mux and
  streams the answer back with its status and the headers the mux keeps, security headers included,
  so a video can skip ahead. Nothing is cached. The worker adds a policy of its own to every file:
  it runs in a sandbox with no scripts, and a PDF, which the browser's viewer won't open in a
  sandbox, still gets the no-script policy. The app's address is shared by every PC it's paired
  with, so a file from one PC can't reach the others or the app's keys. The worker answers GET requests for a few read-only
  routes only, `fs/file`, `fs/favicon` and `pane/conversation/image`, on this PC or on a remote PC
  behind it (`/api/machines/<id>/…`), and the new API's `/v1/files` and pictures of a chat,
  `/v1/panes/<pane>/chat/<entry>/<n>` (`/pc/<id>/v1/…`), from one pattern (`RELAY_RESOURCE_TARGET`
  in [`packages/mux/relay-mux.ts`](../packages/mux/relay-mux.ts)). With no window of that PC connected, it answers
  503 ("Open this PC in Ovis to load its files."). It answers only this PC's own app window, as
  the PC's own server does through its `SameSite=Strict` cookie: a navigation by its referrer, any
  other request by the window that made it. Another site's frame or link, a typed address, another
  PC's page and a rendered page get 403, and every file it serves carries `frame-ancestors 'self'`
  and `X-Frame-Options: SAMEORIGIN`.
- **Without it.** Where no service worker that speaks this protocol controls the page, the app
  fetches the whole file through the relay and shows a `blob:` copy of at most 64 MiB
  (`RELAY_BLOB_LIMIT` in `next/bridge/lib/relay/resources.ts`). Text, source and Markdown files don't take this
  path: the viewer reads them through the mux and shows them as usual. Of the rest, only pictures,
  videos, sounds and PDFs open in place this way. Any other raw file, SVG pictures included, comes down as a download, since a
  `blob:` copy would run with the app's own address. For a larger file the viewer says "Too large
  to open on the phone - download on the PC". A download is handed over as
  `application/octet-stream`, so a web view that opens it in place doesn't run it.
- **Rendered HTML pages.** The app fetches the rendered page through the relay, at most 64 MiB, and
  posts it to a render host at `/s/<server_id>/~render` (`render.html` from
  [`scripts/shell-build.ts`](../scripts/shell-build.ts)), in a frame sandboxed with `allow-scripts`
  alone. Until you press **Run scripts** above the page, the host draws it in a frame of its own
  that allows no script (`sandbox=""`), so nothing in the page runs; after the press it writes the
  page into its own document. A tab beside a pane remembers the press for that file in this browser
  until **Stop scripts** (`apps/web/src/lib/pageScripts.ts`). The host's Content-Security-Policy is the PC's policy for rendered
  pages (`pagePolicy(null)`), so the page's inline scripts run once you asked for them, while the
  sandbox's opaque origin keeps it away from the app, its device keys and the relay connection.
  The new screens have their pages drawn by a second script in that same document, always in a frame inside it and
  under a policy of their own ([`next/protocol/page.ts`](../next/protocol/page.ts)). That policy lets a page ask nobody
  for anything. In Safari a page whose scripts run can still send out what it and the files put into it contain, in the names
  of the servers it has the browser connect to. Only Chrome, from version 152 on, can be told to open no such connection, so
  everywhere else, and in a phone app that brings the client along, the line beside **Run scripts** says it.
  As on a direct connection, the PC puts the page's own pictures, scripts and media into it, up to
  8 MiB each and 32 MiB in all (for a page of up to 8 MiB); a larger video or sound gets no address
  through the relay (`EMBED_FILE_BYTES`, `EMBED_TOTAL_BYTES` and `EMBED_PAGE_BYTES` in [`apps/host/services/files/file-page.ts`](../apps/host/services/files/file-page.ts)), so it doesn't play.
- **Links.** In the hosted app, **Open in a new tab**, and **Copy link** in an installed app's
  window, give an address that opens the file in the app's reader for that PC
  (`/s/<server_id>/#read=…`, in the fragment, so the host never sees the file), which connects through the relay by itself. **Open raw file** opens
  that reader at the file's first line. The app never opens a `blob:` copy of a file as a page,
  which would run with the app's own origin.

### Flow control and scheduling

A phone has one connection to the PC, so the mux shares it out:

- **Credit per stream.** A side sends a stream's data only within its window: 320 KiB for an HTTP
  stream, 1 MiB for a WebSocket. The receiver opens the window again with `CREDIT` as the app reads,
  so a slow reader slows only its own stream.
- **Receipt budget.** A sender has at most 424 KiB of frames sent but not yet confirmed by
  `RECEIVED`: 408 KiB of ordinary traffic and 16 KiB of control frames. At most 384 KiB of the
  ordinary share is bulk, so 24 KiB always stays free for interactive frames. Bulk can still sit up
  to 384 KiB ahead of a terminal frame on the one ordered connection. That's about 31 ms at
  100 Mbit/s, and longer on a slow link, though the scheduler still puts interactive frames first.
- **Memory reserved.** Before it admits a stream, a session reserves that stream's receive window
  against one cap of 12 MiB for all its streams together, not 12 MiB per stream.
  These values are set in [`packages/mux/relay-mux.ts`](../packages/mux/relay-mux.ts) and
  [`packages/mux/relay-mux-engine.ts`](../packages/mux/relay-mux-engine.ts).
- **Scheduling.** Control frames go first, at most 8 in a row while data waits. Interactive streams
  (terminal sockets at `/ws` or `/v1/panes/<pane>/terminal`, and GET event streams at
  `/api/machines/events` or `/v1/events`, also over a socket for the latter, including the `/v1` paths behind `/pc/<id>`) and bulk streams
  (everything else) then take turns, round robin within each class. After four times the wire size
  of a bulk frame in interactive traffic, one ready bulk frame gets a turn. Receipts make
  room for that frame before smaller interactive frames spend the shared flight budget. A full
  bulk budget, a stream waiting for credit or a file that has nothing ready never holds up a terminal.
- **Queues.** A sender queues at most 4 MiB, and at most 3 MiB of that for streams other than
  terminals, so terminal output always has room.
- **Waiting requests.** When every stream slot is taken, the app's HTTP requests wait their turn in
  order, at most 64 of them, each for up to 30 seconds. A request past either limit fails with an
  error rather than hanging, and so does one cancelled while it waits. When the connection drops,
  every waiting request fails; none is sent again over the next connection, so a `POST` never runs
  twice ([`next/bridge/lib/relay/transport.ts`](../next/bridge/lib/relay/transport.ts)).

One limit can't be designed away: all of a phone's streams share its one connection. When that
connection stalls (a slow mobile network, an app sent to the background), all of that phone's
streams wait together. Other phones and the PC itself don't.

### Limits

The values are `LIMITS_V1` and `MAX_LARGE_WS_MESSAGE_BYTES` in [`packages/mux/relay-mux.ts`](../packages/mux/relay-mux.ts) and
the engine's limits in [`packages/mux/relay-mux-engine.ts`](../packages/mux/relay-mux-engine.ts); this table changes with them.

| What | Limit | Past it |
| --- | --- | --- |
| Frame | 16,384 bytes | the session ends (`protocol_error`) |
| Streams open at once, per phone | 32, at most 8 of them WebSockets and 4 event streams | the new stream is refused (`refused`) |
| New streams | 32 a second, bursts of up to 64 | the session ends (`resource_exhausted`) |
| Frames | 4,096 a second, bursts of up to 8,192 | the session ends (`resource_exhausted`) |
| Sending past a stream's window | none allowed | the session ends (`flow_control_error`) |
| Request body | 64 MiB | `413` |
| WebSocket message | 1 MiB; 3 MiB from the PC to a phone that offered `large-ws-messages` | the socket closes with `1009` |
| Queued to send | 4 MiB, at most 3 MiB of it outside terminals | that stream is reset (`resource_exhausted`) |
| Admission | `AUTH_OK` within 10 seconds of the protected channel opening, and within 15 seconds of the PC opening its data socket ([how a connection is made](#how-a-connection-is-made) says what a verification under way gets) | the session ends (`timeout`), or the socket closes |
| Keepalive | the PC sends `PING` after 20 seconds without traffic and waits 60 seconds for `PONG` | the session ends (`timeout`) |
| Request time | 60 seconds unless the route sets another, none for the PC list's event stream | the stream is reset (`upstream_lost`) |
| A reader that takes nothing | 30 seconds | the stream is reset (`slow_consumer`) |
| Closing a WebSocket | 5 seconds to finish | the socket is torn down |

The relay service has limits of its own (frame size, phones per PC, connections per address):
[apps/relay/README.md](../apps/relay/README.md#limits-and-close-codes).

## Errors and close codes

`SESSION_ERROR` ends the whole session. The codes are `SESSION_ERRORS` and the `RESET` codes `STREAM_ERRORS` in
[`packages/mux/relay-mux.ts`](../packages/mux/relay-mux.ts); these lists change with them. The three Step 2 codes go only to an
app whose `HELLO` offered `account-opens-all-1`: an older one hears `auth_failed`, or `internal_error` while it waits.

| Code | When |
| --- | --- |
| `unsupported_version` | no mux version in common, or another envelope version |
| `unsupported_extension` | one side requires a feature the other lacks |
| `unsupported_transport` | the connection can't carry a full-size frame |
| `protocol_error` | a malformed frame, or one out of order, such as a request before `AUTH_OK` |
| `auth_failed` | a wrong, spent or expired pairing code, an unknown device or a bad signature, a pairing while the PC takes none after too many failures, every admission on a serve-only PC, and an app up to 0.5.17 that asks to pair without a code: it then asks for a new QR code or link |
| `auth_revoked` | the device was revoked |
| `auth_changed` | the device's role changed while it was connected; its terminal sockets close with 1008 and the app reconnects by itself with the new role. Also when a link moved the device's row to another key (every session of the old key but the linking one ends), and when a revoke left the row in place. Renaming a device ends no session |
| `flow_control_error` | data past a stream's window |
| `resource_exhausted` | too many new streams or frames a second, a queue over its limit, or no place among the PC's signed-in sessions (eight on the PC, four for one device key, whose oldest gives way) |
| `timeout` | admission or a keepalive took too long |
| `internal_error` | something failed on the other side. Also a device's sign-in or session while the PC cannot tell who its devices are: `devices.json` cannot be read or is gone from a PC that noted it kept one (`registry_written` in `account-pc.json`; without that note the PC reads as a new one), or a removal could not be written. The app keeps its key and tries again. While only `devices.json` cannot be read, a device the account lists still gets in, unless it was removed on this PC. While only the install's other state folder could not be merged, a sign-in with the account's key hears `auth_failed` as ever, so the app opens by the pairing it saved |
| `held` | the PC keeps this device waiting (older PCs); the app shows a neutral waiting line and retries |
| `not_listed` | this device is not on the account's list this PC read (removed, or signed out) |
| `admission` | this PC no longer admits this device |
| `account_unreachable` | the PC could not ask the account service whether its account still lists it, so it lets no device of the account in; only to a client that offered `account-listing-errors-1` |
| `account_readd_required` | the PC left its account (the account stopped listing it, or its binding named no listing) and waits to be added again at the PC; only to a client that offered `account-listing-errors-1`, after it proved a key the PC knew for that account. The client keeps its key |

`RESET` ends one stream and leaves the others: `cancelled`, `refused` (over a stream limit, or the
session is closing), `bad_request`, `body_too_large`, `message_too_large`, `stream_protocol_error`,
`upstream_lost` (its time ran out or the PC's side went away), `slow_consumer`, `resource_exhausted`
and `internal_error`. `GOAWAY` takes no new streams: `shutdown` when the relay is turned off on the
PC, `id_exhausted` when a connection has used up its stream IDs.

WebSocket close codes the app can see through the relay:

| Code | Meaning |
| --- | --- |
| `1001` | the relay was turned off on the PC ("Relay stopped") |
| `1006` | the connection to the PC was lost; the app makes this code itself, as a browser does |
| `1007` | a text message that isn't valid UTF-8 |
| `1008` | the device was revoked ("Device access revoked") |
| `1009` | a message over its limit (1 MiB, or 3 MiB from the PC with `large-ws-messages`) |
| `4008` | a terminal's reader fell too far behind |

Close codes of the encrypted channel and of resume. The relay doesn't carry a close code from one
side to the other, so a refusal the other end has to read also travels as a message:

| Code | Sent by | Meaning |
| --- | --- | --- |
| `4002` | the phone or the PC | the protected handshake failed. The phone sends it on either suite, also for a ready that carries both answers or a suite the phone didn't offer. The PC's handshake guard sends it for a hello whose bytes it can't keep as they came, a handshake message over its size, or handshake traffic over its budget. A handshake the PC's Noise code refuses is a different path, which the phone sees as a failed open |
| `4003` | the phone | a record failed its check |
| `4010` | the PC, after `e2ee_resume_refused` | `stale_generation`: a genuine resume request that isn't newer than the last accepted one ([Resuming a session](#resuming-a-session)) |
| `4011` | the PC, after `e2ee_resume_refused` | `unknown_session`: any other refused resume. It ends its lane; the phone does a full handshake when every lane of an attempt that reached the PC got it ([Resuming a session](#resuming-a-session)) |
| `4012` | the phone | `offer_changed`: the PC's `hello_sha256` isn't the hello this phone sent ([The strip check](#the-strip-check)) |

The relay closes the PC's own sockets with `4401` when its proof is missing, its key doesn't match
the `server_id`, its answer is wrong or late, or its challenge goes unanswered for 10 seconds.
With 16 proofs already pending, the oldest closes `1013` to admit the newcomer. The PC closes a
socket itself with `4000` when the challenge is invalid or out of order. It retries after `1013`,
`4000` and transient or ambiguous `4401` refusals. Only control-socket `4401` reasons
`server key does not match server_id` and `invalid server key` stop retries
([step 1](#how-a-connection-is-made)). A phone does not receive the PC's proof close directly:
it can instead find the PC offline or lose its carrier with `1012`. Phones can also receive the
relay's own `1013` capacity or answer-deadline close.

The encryption closes its connection with `1008` when the other end won't use protected mode. On
the PC's side a record that fails closes the connection with `1011` (in
[`packages/crypto/vendor/paseo-e2ee/secure-channel.ts`](../packages/crypto/vendor/paseo-e2ee/secure-channel.ts));
the phone's own codes are in the table above. The relay service's own close codes are in
[apps/relay/README.md](../apps/relay/README.md#limits-and-close-codes).

What the app on the phone shows when a connection doesn't come up, for the commonest cases
([`next/bridge/lib/relay/shellState.ts`](../next/bridge/lib/relay/shellState.ts); every screen's title and words are in
`apps/web/src/components/relayFailureText.ts` and `apps/web/src/components/RelayShellScreens.tsx`):

| Screen | When |
| --- | --- |
| Could not reach this machine | no answer from the relay within 10 seconds, or the connection to it failed (the words say the relay); or the PC answered but admission didn't finish within 10 seconds (the words say so). A page that could not reach the relay tries again once by itself when the network comes back |
| Machine offline | the relay answered, but the PC didn't within 15 seconds (25 on a reconnect): its Ovis is stopped or not connected to the relay |
| That pairing code no longer works | the code was wrong, spent or expired |
| This device was removed from … | the device was revoked; the phone has deleted its key |
| … has a new identity | the PC's key isn't the one the phone paired with, or the saved key isn't the one the PC's `server_id` is worked out from |
| This link is not …'s | the link's key isn't the one its `server_id` is worked out from: refused before any connection every time it's opened, Forget or not, with only **Back**; nothing is saved or removed |
| This phone forgot … | **Forget this PC** on the new-identity screen removed the saved key; it pairs with nothing, so pairing again needs a new QR code from the PC itself. Forget never makes a forged link pairable: opened again, it is refused again |
| … is not ready to connect | the words say which: the PC's account service did not answer it (`account_unreachable`); the PC has to be added to the account again (`account_readd_required`); or every connection the PC takes at once is open, 8 at the relay (`1013`, `too many clients for this server`) or 8 signed-in sessions on the PC (`resource_exhausted`), and one has to close (when an Ovis relay is the full one, the page asks the other Ovis relay too, and says that the PC is off if it is not there). For the first two a PC's own page does not end here: it keeps waiting and trying, with the reason under **Waiting for …** |
| Your Ovis account did not answer | this device asked the account service itself and got no answer within 8 seconds |
| … is not in your account yet | the PC refused the account's sign-in, and its version (0.5.9 or later) takes one: so it is in no account. The phone app offers its scanner |
| … did not accept your account | the PC refused the account's sign-in and told no version, so whether it is too old or in no account isn't known; the words say so |
| Update needed | the PC speaks another relay protocol or mux version, or is too old for the account's sign-in. The words name the PC when it runs the older Ovis, and neither side when the versions don't tell |
| This page is out of date | the browser page and the PC don't fit together and the PC runs the newer Ovis; the page offers a reload |
| Connection blocked | the relay (or, on a direct path, the network) changed the security offer (`4012`), and the one direct try didn't connect. **Try again** and **Back**; nothing retries by itself ([What you see](#what-you-see-when-security-changes)) |
| Update Ovis on … | the PC is older than the app supports ([Versions](#versions)) |
| Update the app | the phone app's own copy of the client is older than the PC supports, or the two don't fit together and the PC runs the newer Ovis ([Versions](#versions)) |
| This pairing link is damaged | the link's offer doesn't parse or names another PC than its path |

## Versions

The hosted app updates with every release, while each PC updates on its own schedule, so the two
can be apart.

- **Relay protocol.** `RELAY_PROTOCOL` in [`packages/mux/relay-mux.ts`](../packages/mux/relay-mux.ts), now 1, is
  the envelope's first byte and `WELCOME`'s `relay_protocol`. An app and a PC on different ones can't
  talk, and the app stops at the screen that names the older side, or at **Update needed** when it can't tell. The relay service has a wire version of its own in
  its address (`v=1`) and closes a socket that asks for another with 1008.
- **Oldest PC.** The app connects to any PC from `MIN_SERVER_VERSION` in `packages/mux/relay-mux.ts` on:
  0.4.21, just below 0.4.22, the first release with the relay, so every PC that has the relay passes. A PC below
  the floor gets **Update Ovis on …**: with
  **Update now**, which asks the PC to install the latest release through the relay, when the PC's
  install updates itself, and with the installer and plugin steps otherwise. Raise it only in a PR
  that makes the app need a newer PC, with a changelog line, and mark code kept for older PCs
  `// COMPAT(relay): added in <v>, remove after <v+2>`. No CI job runs the app against the release tagged
  `MIN_SERVER_VERSION`; `bun scripts/relay-e2e-regression.ts --skew <tag>` runs that check by hand.
- **Newer PC.** A PC newer than the app means the app's cached copy is out of date: the app checks
  for a newer version of itself and reloads, once. The phone app's own copy of the client
  ([The phone app's client](development.md#the-phone-apps-client)) never reloads: it opens the PC as it is.
- **Oldest client.** `WELCOME`'s `min_supported_client` is the oldest client the PC supports,
  `MIN_SUPPORTED_CLIENT_VERSION` in [`apps/host/relay/client-floor.ts`](../apps/host/relay/client-floor.ts),
  now 0.4.20, on the relay and the direct carrier alike. The phone app's own copy below it stops at
  **Update the app**, with its store's page; a hosted page reloads as for a newer PC. What it may be
  raised to: [The phone app's client](development.md#the-phone-apps-client).
  `bun scripts/relay-client-skew-regression.ts [<tag>]` runs an older client against this server (the browser lane
  runs it too).
- **Encryption features.** Suite 2 (X25519 + ML-KEM-768), rekey, session resume and the strip
  check are each offered by the app and selected by the PC (`ovis` in the hello; `e2ee-rekey-1`,
  `e2ee-resume-1` and `e2ee-suite-1` in `HELLO` and `WELCOME`). A side that doesn't know one ignores
  it, and `OVIS_RELAY_SUITE2=0` restricts a PC to suite 1. The relay needs no change: it passes the
  messages on without reading them, and each is far under its 64 KiB cap.

## Relay pass

Ovis's own relays (`relay.ovis.sh` and the regional ones) share one unified admission policy: they
may let in only PCs whose owner has an Ovis account, by checking a **relay pass**, a short-lived
token the account service signs for the PC ([apps/relay/README.md](../apps/relay/README.md#relay-pass)
has the format and the relay's side). Only the PC needs one: phones and browsers never sign in for
the relay, pairing works as before, and the frames stay end-to-end encrypted. Direct connections on
the same network or Tailscale, SSH, and a relay you run yourself need no account and no pass.

- **Getting one** (`apps/host/relay/pass.ts`). While its relay is one of Ovis's, the PC proves its relay
  key to the account service (the `account` server proof, as for its mailbox) and asks
  `POST /v1/pc/relay-pass` for a pass under an account: the account of its members
  ([Linking devices with an account](account.md)), else the one its signed-in owner named with
  `POST /api/account/relay-account` after adding the PC to that account. That account is also the
  one the PC's first member comes from ([account.md](account.md#pc-api)). A pass the relay refuses
  (`4402`, or `invalid`/`expired` in `sync`) is dropped and a new one asked for at once, at most once
  a minute. The service gives one only
  when that account lists the PC, so another account listing it neither charges nor blocks it.
  The request names the pass forms the PC reads (`pass_versions: [1, 2]`): the service signs a v2
  pass (one that can say new client sessions to the PC are not allowed) only for a PC that names
  it, and only once every relay runs a version that reads it. An older PC names none and gets v1.
  While passes are enforced and the PC's pass says `new` 0, a relay closes a client the PC has
  identified as a device new to it (named on its control socket with `new_session`) with `4403`
  (`no new sessions for this server`); its own devices and the clients already connected stay.
  The PC names a client only once a pairing on its session would make a device new to it
  (`apps/host/relay/link.ts` `refuseNewDevice`): a pairing code that holds, with a key none of its
  devices holds. It then makes no device, spends no
  code and counts no failed pairing, and closes the client's socket itself after 2 s should the relay
  not (a relay that does not hold the PC's latest pass yet, or a control socket that is reconnecting).
  A device it knows signs in as ever, on a new socket too, and a client that has not got that far (a
  wrong code) hears nothing of the pass. A device it knows that pairs
  again with the key it saved (it opens the pairing QR once more, or forgot this PC and pairs again
  with its account's key) is not new and is never refused. Pairing does not prove that key, so
  whoever holds a pairing that would succeed and names a paired device's public key gets that
  pairing's session past the limit. It cannot sign in with the key afterwards, so each further
  session takes another pairing that succeeds (on a PC in no account, a code that session started
  itself). The PC refuses only while the relay
  enforces passes, which `sync` says in `relay_pass.mode` (`enforce`, or `grace` past `enforce_at`;
  a relay that names no mode counts as enforcing only past its `enforce_at`), and the pass the
  relay holds it to is a v2 pass with `new` 0. That pass is the PC's latest: the relay refuses only
  whom the PC names, so the PC's pass decides. The PC stops sending a pass 5 minutes before it runs
  out and the relay honors it until 5 minutes after: when no renewal came, the PC keeps to what
  that pass said of new sessions for those last minutes too (timed from when it got the pass, not
  from its own clock). The refused phone or browser can tell why from the relay's `4403` close; one
  the PC had to close by itself hears `1012` (`server gone`), a lost connection.
- **Keeping it.** The pass lasts 48 hours. The PC keeps it in `relay/pass.json` (readable by your user
  only), so a restart or an account service outage costs nothing while it holds, and asks for the
  next one after 12 hours, backing off (and honoring `Retry-After`) when the service does not answer.
  A new pass goes to the relay on the open control socket; nothing reconnects. The relay takes one
  renewal a minute on a socket and drops any sooner unanswered, so a pass that follows another
  within that minute goes out once it has passed (65 s after the one before), and one that came
  while a control socket was still being let in goes out as soon as that socket is. The file names the
  account service the pass came from, and a pass from another one (a staging one) is never sent. It
  names the account the pass was asked for under too: a PC that starts in another one (it moved and
  stopped before the new pass came) asks for a new pass at once, not after the 12 hours.
  While `OVIS_ACCOUNT_SERVICE_URL` cannot be used, the saved pass still holds until it runs out.
- **Sending it.** In the `x-ovis-relay-pass` header of every socket the PC opens to Ovis's relays,
  never in the address, and never to any other relay (`OVIS_RELAY_URL` naming your own). A pass only
  goes to the relays of the service that signed it. For testing only, `OVIS_RELAY_STAGING=1` with
  `OVIS_ACCOUNT_SERVICE_URL` naming Ovis's staging account service makes the relay `OVIS_RELAY_URL`
  names the only one the PC uses and sends the staging service's pass to
  ([apps/relay/README.md](../apps/relay/README.md#staging)); with any other service it does nothing.
- **When it is refused.** A relay that asks for a pass closes a PC socket without one `4402`. The PC
  then stops reconnecting until it gets a pass, and reconnects as soon as it does. `GET /api/relay`
  says where it stands in `pass`: `state` (`ok`, `no_account`, `not_listed`, `limit` or
  `unavailable`), what the relay last said of it (`relay`), and from when the relay will need it
  (`enforce_at`). `enforced` says whether the relay enforces passes now, as the PC knows it: its
  last `sync` said `enforce`, or an `enforce_at` that has passed by the PC's clock, or it refused the
  PC for its pass. `new_sessions: false` there means the pass the relay holds this PC to says new
  client sessions to it are not allowed for the pass's lifetime, shown only while the relay says
  passes are on and this one holds (`relay` `ok`); it is absent otherwise. While both hold on a PC
  the relay lets in (`enforced` true, `new_sessions` false), the PC refuses every device new to it,
  and the app says so on the PC ("This account has reached its relay data limit for new
  connections"), whatever `enforce_at` says: a relay in `enforce` names no date, or one far ahead.
  `pass` is absent on a relay that is not Ovis's, and with
  `OVIS_ACCOUNT_SERVICE_URL=off`. `error_code` says which of the reasons below it is.

## Why it is not online

Whenever `GET /api/relay` has an `error`, it also has an `error_code`, one of a fixed set, so an app
can put the reason in its own words (`error` stays English for logs) and know whether to wait or
ask the user to act. The codes, each with what happened and whether the PC tries again by itself, are
`RelayErrorCode` in [`packages/protocol/protocol.ts`](../packages/protocol/protocol.ts). It is null while nothing is wrong, and absent from a server older than this field.

## Operations

The maintainer runs `relay.ovis.sh` and `app.ovis.sh` as a best effort, with no promise that either
is always up.

- **`relay.ovis.sh`** is a Cloudflare Worker with one Durable Object per PC. Only the Relay deploy
  workflow (`.github/workflows/relay-deploy.yml`), on GitHub-hosted runners, deploys it after a change
  to `apps/relay/`, `packages/crypto/relay-server-proof.ts` or `packages/protocol/relay-pass.ts` reaches main
  and passes CI or when run by hand from main, and always with the maintainer's approval. A deploy
  drops every connection; PCs and phones reconnect by themselves, and nothing is sent again. Workers
  Logs are off and the relay stores only its usage counters
  ([apps/relay/README.md](../apps/relay/README.md#usage-counters)).
- **`app.ovis.sh`** is a Cloudflare Pages project and the single hosted app origin. The Release
  workflow deploys it from each release tag, and [Releasing](development.md#releasing) has its
  one-time setup. A build of main can be deployed by hand to `preview.ovis-app.pages.dev` to try
  before a release; it never changes `app.ovis.sh`.
- To report abuse that goes through `relay.ovis.sh`, see [SECURITY.md](../SECURITY.md#the-ovis-relay).

Both the Cloudflare Worker (`relay.ovis.sh`) and the Bun server (`relay-ap.ovis.sh` and self-hosted
relays) run the same routing core (`apps/relay/core.ts`) with unified policy (`RELAY_PASS` only).
A relay you run with Bun limits connections and outbound queues by default: 120 a minute from one
address, 600 a minute in all, 1024 sockets, 256 PCs, 4096 addresses tracked at once, 64 open sockets
per address (waiting, connected or still upgrading), 256 KiB per-socket outbound backpressure, 64 MiB
total queued outbound bytes and 8 MiB queued outbound bytes per address. A new socket past the
per-address cap gets `429` with `Retry-After: 60`; sockets already open keep their place, while a
stalled peer past its outbound queue budget closes with `1013`. Tune the limits with
`--per-address-per-minute`, `--global-per-minute`, `--max-sockets`, `--max-rooms`,
`--max-addresses`, `--max-sockets-per-address`, `--max-backpressure-bytes`, `--max-queued-bytes` and
`--max-queued-per-address-bytes` (or their `RELAY_*` environment variables;
[apps/relay/README.md](../apps/relay/README.md#running-your-own)). Behind a TLS proxy on the same machine every
connection comes from the proxy's address, so size the per-address limit for the whole deployment
and limit addresses at the proxy instead, or name the proxy with `--trusted-proxy` so that the relay
counts the addresses it forwards.

To run your own relay, or your own copy of the app, see
[Running your own relay](guide.md#running-your-own-relay) and
[apps/relay/README.md](../apps/relay/README.md#running-your-own).

## Regional relays

`relay.ovis.sh` runs on Cloudflare, which serves some networks from far away (from Korea, from Los
Angeles). Regional relay endpoints run the same relay (`apps/relay/bun.ts` behind a TLS proxy, with
the same unified `RELAY_PASS` policy) closer to them; the list is `REGIONAL_RELAYS` in
[`packages/protocol/relay-regions.ts`](../packages/protocol/relay-regions.ts), now `relay-ap.ovis.sh` in Seoul.

- **The PC chooses a primary relay and keeps global reachability during rollout.** A PC with no
  `OVIS_RELAY_URL` connects to `relay.ovis.sh` immediately on start (so pairing offers and existing
  clients work during measurement) and measures each relay's `/health` (the best of two round trips
  after a warm-up). A regional relay that answers in at most half the global relay's time, with both
  answering, is cached in `relay/region.json` under `OVIS_STATE_DIR` for 24 hours and becomes the
  PC's primary active relay advertised in pairing offers and its account directory listing; otherwise
  it stays on `relay.ovis.sh`. While the primary relay is regional, the PC keeps a transitional
  global `relay.ovis.sh` link open and returns `[activeRelay, globalRelay]` in `AUTH_OK`
  when a client offers `relay-hints`, so released `v0.5.17` mobile builds with global-only saved
  pairings remain reachable and learn the regional relay. Setting `OVIS_RELAY_URL` pins the PC to that
  relay alone (no measuring, no second link, and no failover).
- **Both links stay open, and only their roles change**
  ([`apps/host/relay/primary-relay.ts`](../apps/host/relay/primary-relay.ts), checked by
  `formal/relay-primary.tla.ts`). After three `relay_unreachable` failures of the regional relay in a
  row, the global one is the primary one. A failure counts only while the global link is online: with
  both down, nothing tells a broken regional relay from a PC without a network, and there is no
  better relay to change to. The link to the regional relay goes on trying as every control link does:
  1 second longer per failed attempt up to 30 seconds, each wait varied by up to 20%. After a refusal
  for the pass it waits for a new pass, or for 30 minutes, and after a permanent refusal of the PC's
  key it stops. Once it was online for a minute without a break, or
  at once when the global relay is away, the regional relay is the primary one again. No link is
  closed for a change, so a session goes on over the relay it is on, and one that waits to be resumed
  can be resumed over either.
- **The client discovers Ovis relays in both directions.** A client (phone app or
  browser) tries Direct first when supported, then opens the PC's advertised relay (`offer.relay`).
  If that relay says the PC is not there, can't be reached, or brings nothing from the PC within 2
  seconds, the client asks the remaining Ovis-owned relays from `relayFallbacks(offer.relay)`
  (global <-> regional) beside it (`searchRelays` in
  [`packages/mux/relay-search.ts`](../packages/mux/relay-search.ts)). A relay says once whether it has
  the PC and nothing when the PC comes later, so the client keeps waiting on every relay that has
  nobody for it: the PC may come back on any of them. A relay that can't be reached is asked again
  after about 1, 4 and then every 16 seconds while another one waits; one that turned the client away
  because too many wait there is asked again only by the next try. The first relay the PC is heard
  on goes on and the others are closed, before anything that counts is sent, so a pairing code is
  used once. A resume asks the relays in the same way, within one attempt, and so does a reconnect;
  each begins with the relay that worked last. After `AUTH_OK` the working Ovis relay is saved with
  the pairing. The PC is called offline only when every relay was asked and none has it. A client
  never falls back from a self-hosted relay, so a self-hosted one is never traded for Ovis's.
- **Single app origin.** Every hosted-app link uses `https://app.ovis.sh` regardless of which relay
  carries the session.

Which relay carries a connection changes nothing about its protection: the phone and the PC
encrypt end to end whichever relay passes the frames on, and each relay sees what
[What the relay sees](#what-the-relay-sees) says.

## Direct on the same network

On unless the PC's owner turns off **Direct connection** (below): while it is off a connection through
the relay stays on the relay, and the PC listens on none of the addresses here. While the relay and the
switch are both on, the PC also listens on its private IPv4 addresses (RFC 1918 and link-local,
port 7319, or another one when that is taken): the one its default route leaves from first, then the
others, leaving out container, VM and VPN adapters, at most four for the same channel without the relay
([`apps/host/relay/direct.ts`](../apps/host/relay/direct.ts)). It also listens on the PC's Tailscale IPv4
address (100.64.0.0/10) on the same port, when one is up: a Tailscale-range address on Tailscale's
own adapter (`tailscale0`, Windows' `Tailscale`), or on a macOS `utun` only when it is the address
`tailscale status` names (with one named, only that one); never one on a real adapter (an ISP's
shared address space) or another VPN's tunnel. It keeps one of the four
places. A phone that can reach one of them opens
it there instead of through `relay.ovis.sh`. A phone's app tries its direct carriers at once and opens
the relay beside them when none is up within 100 ms.
While listening on private LAN interfaces, the PC also advertises `_ovis._tcp.local.` over LAN mDNS
([`apps/host/relay/mdns.ts`](../apps/host/relay/mdns.ts)). The iOS and Android apps open it through their OvisDirect
plugin; a browser stays on the relay.

- **Same channel, same trust.** The listener speaks to a phone what the relay does (`/v1/ws`, an
  `assigned` frame, then the phone's Noise records) and hands the socket to the same session a
  relay data socket gets. The phone runs Noise against the PC key it pinned at pairing and signs in
  with its device key, as over the relay; a host at that address that is not the PC cannot finish
  the handshake, so an address is only a hint where to try. There is no TLS: Noise already proves
  the PC and protects the records. Someone on the network sees the records' sizes and timing.
- **Direct code pairing.** A direct carrier accepts both device-key sign-in (`AUTH`) and
  six-digit code pairing (`PAIR`) using the `direct` hints carried in the QR
  offer, so pairing on the same Wi-Fi or Tailscale works even if the relay is unreachable.
- **Told inside the channel.** A phone that offers `direct-carrier` in `HELLO` is told in
  `AUTH_OK` `direct`: up to four `ws://<private IPv4>:<port>` addresses, checked on both ends. It
  comes from the PC the phone authenticated, so the relay cannot add an address. An older phone or
  PC offers or answers nothing, and nothing changes for it. The Tailscale address is named only to
  a phone that also offers `direct-tailnet` (an app whose plugin answers `features` with
  `tailnet: true`): an older phone would refuse the whole `AUTH_OK` over an address it does not take.
- **Bounded, and never locked out.** A socket that names an `Origin` (any browser page, on the network
  or not) is refused: the apps' sockets name none. A gate in front ([`direct-gate.ts`](../apps/host/relay/direct-gate.ts))
  counts connections before reading a byte (8 per address, 128 in all) and gives a request head 5 s
  and 8 KiB; only a WebSocket upgrade of `/v1/ws` gets past it, to the carrier's own server on
  loopback. At most two clients that have not signed in per address, whose places only that
  address's clients take, and 64 in all. A client keeps its place for 1 s; after that a newer one
  from the same address may take it, and only once its upgrade has happened. A phone at an address of
  its own gets in unless dozens of hosts flood together; then it stays on the relay, where it falls
  back by itself; 5 s to finish the handshake and
  15 s to sign in, and no message larger than one protected mux frame. Signed-in sessions count
  against one set of limits whichever way they came (relay link and direct carriers together):
  eight at once and four per device key, of which one held for a resume, else the oldest, gives way once the new one is used (its first stream): until
  then it may be one of the app's racing carriers, which makes nothing give way, and past three of those for one
  device key the oldest of them does. With every place taken, a device already at its share still gets its racing
  carriers in (used, one replaces its own oldest), three past every place for each such device at most, so another
  device's unused carriers never keep it from replacing its own sessions. Peers outside private IPv4 are refused before upgrade, and on the Tailscale address
  every peer outside Tailscale's range (each listener takes only its own network's peers). Removing a device, stopping
  the relay, resetting its identity or turning direct connections off ends them, and none is kept for a resume
  ([Resuming a session](#resuming-a-session)); this covers a session a resume moved onto a direct carrier, and one held since its direct carrier was lost, too.
- **The app moves on its own.** An app with a socket for it (`RelayTransport` `directSocket`)
  tries the PC's direct carriers first, two at a time (the plugins open no more), its first LAN and its
  Tailscale one first, all within 1.5 s, whenever it connects or
  reconnects (including during initial code pairing when the QR offer carries `direct` hints). When
  none is up within 100 ms it opens the relay too and keeps whichever channel is
  admitted first; the other attempt is ended, and a channel it still admits is closed without
  being reported as a lost carrier. The reconnect of a planned switch (below) does not open the
  relay early: the carrier the probe just proved gets its whole 1.5 s first. While the relay carries it, it probes them (a socket, `assigned` and
  the Noise handshake to the pinned key, closed before `HELLO`, so the PC holds no session) after
  each admission (at most every 5 minutes, the next one due even across a reconnect), on `online`,
  when the network's type changes (`navigator.connection`, such as a phone that joins a Wi-Fi: at once,
  then at most every 10 s) and when the page comes back to the foreground; once one proves to be the PC, no request is under
  way (uploads still being read included) and no WebSocket sent anything for 3 s, it closes the
  relay channel and the reconnect lands on that carrier, which nobody is told of as a lost carrier. A
  stream is never moved: the switch is a reconnect like any other. A failure before the PC answers
  falls back to the relay silently; a refusal by the PC (a removed device) is final as over the
  relay. The carriers are saved with the pairing for the next start. A browser has no such socket
  and always uses the relay.
- **Said where it is.** While the relay is on, Settings → PCs & devices → More settings → Devices and
  access shows **Direct connection** with its one switch, which governs the home network and the Tailscale
  listener together, and one line: off, "Relay connections stay on the relay."; on, that the Ovis
  app on a phone that reaches this PC on the same Wi-Fi or over Tailscale moves to a direct
  connection, faster, and that this PC listens for it on those addresses. Each device paired with a relay key says there how it
  reaches the PC right now (**Same Wi-Fi, direct**, **Tailscale, direct**, the relay it uses, or
  **Offline** with when it was last seen and why), with the round trip of its session's keepalive:
  `GET /api/devices` adds `connection` to a device with a session up, and `?check=1` (**Check now**)
  measures every session first, for at most 3 s. The phone's **Your PCs** list probes each saved PC
  the way the app would connect (no session is opened) and shows the same line. `/api/health` names the
  listener to a client that got in (`direct_exposure`, a field of its own: a 0.4.x app takes any
  `lan_exposure` for an open server), and the app's banner says it in paired-only words. The open-server warning (`lanExposed`) is about the main listener
  only; starting the relay closes the pairing gate, so it never applies while this listener runs.
- **On unless turned off.** `POST /api/relay/direct` with `{ "on": true }` turns it on and
  `{ "on": false }` off, kept in `relay/direct.json`, which only that switch writes: no file is no
  choice and counts as on (a phone that reaches the PC on its Wi-Fi or over Tailscale needs no relay);
  a file that cannot be read counts as off. So a PC whose owner never touched the switch listens, and
  one whose owner turned it off stays off. `GET /api/relay` says whether it is on and where it listens. Addresses are
  read again every 30 s, and the listener follows them on the same port. On Windows the first
  bind of a network address shows Windows' own firewall prompt; declining it leaves the relay as
  the only way in.
- **The firewall in the way.** While it listens, the PC reads its own firewall as a user who is not an
  administrator may (`apps/host/relay/firewall.ts`): firewalld's answer for the port in the zone of the home
  network's adapter, ufw's switch and default policy (its rules are root's to read), macOS's application
  firewall for the server's program, and on Windows the rules for the port and the program on the networks
  the PC is on now (a block rule for the program wins over any allow, so the command removes it too). It
  reads again for a new port and at most every two minutes. `GET /api/relay` then names it in `direct.firewall`: `state` `blocked` or `maybe`, the `port`,
  and the one `command` that opens it, which the person runs on the PC (nothing here changes the
  firewall). It is left out once a device on the home network has signed in directly on that port.

## Code

| Path | What it does |
| --- | --- |
| [`apps/relay/`](../apps/relay/README.md) | the relay service: routing core, Cloudflare Worker, Bun server |
| [`apps/host/relay/`](../apps/host/relay) | the PC's side: identity, link to the relay, direct carrier and LAN mDNS (`mdns.ts`), sessions, WebSockets over the mux, the switch and its routes |
| [`packages/mux/relay-wake.ts`](../packages/mux/relay-wake.ts) | OS sleep/wake clock-jump detection for immediate PC and client redial |
| [`packages/mux/relay-e2ee.ts`](../packages/mux/relay-e2ee.ts) | the encryption, from Ovis's fork of paseo's code in `packages/crypto/vendor/paseo-e2ee/` (its README lists every file and whether it still matches upstream) |
| [`packages/mux/relay-mux.ts`](../packages/mux/relay-mux.ts), [`packages/mux/relay-mux-engine.ts`](../packages/mux/relay-mux-engine.ts) | Ovis Mux v1 |
| [`packages/mux/relay-offer.ts`](../packages/mux/relay-offer.ts) | the pairing link |
| [`apps/host/relay/suites.ts`](../apps/host/relay/suites.ts) | the suites the PC accepts, and `OVIS_RELAY_SUITE2` |
| [`packages/crypto/resume-keys.ts`](../packages/crypto/resume-keys.ts) | resume secrets, keys and the ratchet |
| [`packages/mux/relay-resume.ts`](../packages/mux/relay-resume.ts) | resume on both ends: the frame buffer, the counts, the parked engine and the phone's attempts |
| [`apps/host/relay/resume-table.ts`](../apps/host/relay/resume-table.ts) | the PC's resume table: candidates, the window's deadline and the gate; [`resume.ts`](../apps/host/relay/resume.ts) gives it the real cryptography |
| [`next/bridge/lib/relay/`](../next/bridge/lib/relay) | the browser's end: channel, device key, transport and file loading, for today's screens and the new ones |
| [`apps/web/src/lib/relay/`](../apps/web/src/lib/relay) | the hosted app: its start, its account and its screens |
| [`apps/web/public/sw.js`](../apps/web/public/sw.js) | the service worker; in the hosted app it also answers file addresses through the relay |
| [`scripts/shell-build.ts`](../scripts/shell-build.ts) | the hosted app's build (`bun run build:shell`, into `dist-shell/`) |
