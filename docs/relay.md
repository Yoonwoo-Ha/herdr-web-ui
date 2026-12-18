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
  passes frames on as they came. `relay.ovis.sh` runs it on Cloudflare; anyone can run it with Bun.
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
compressed size; what that can and cannot reveal is in
[Terminal output control](terminal-flow-control.md#compression).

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
once the server restarts with it. With it, the PC answers every phone on suite 1 and, when it can
issue one, signs a suite record that lists only suite 1. There's no setting for it in the app.
Phones that had suite 2 with that PC show the notice until someone presses OK on it
([What you see](#what-you-see-when-security-changes)). Unset, the PC accepts suites 2 and 1.

### The strip check

The phone offers `e2ee-suite-1` in `HELLO`. A PC that knows it always selects it and puts
`hello_sha256` in the final `WELCOME`: the base64url SHA-256 of the exact hello text it answered,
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
doesn't cover: a PC that honestly chose a weaker suite (that connects, with a notice), and what the
phone sent before the check could run. On suite 1 that's `HELLO`, and for a phone that signs in or
pairs on the provisional `WELCOME`, its `AUTH` or `PAIR` too.

### The signed suite record

With the digest, the PC's final `WELCOME` normally carries `suite_record`: the suites this PC
accepts, strongest first, with a sequence number, signed with an Ed25519 key the PC derives from its
relay key (`packages/crypto/suite-record.ts`). The PC keeps its side in `relay/suites.json` in its
state folder; resetting the relay identity deletes it. If the PC can't issue a valid sequence number,
it sends the digest without a record.

The sequence normally doesn't go down: a running PC never signs one below the highest it signed
since it started. After a restart it can go lower: an older copy of the file put back while the PC
was off, a write that was lost, or a file that couldn't be read (the number then starts again from
the clock). The PC logs the last two.

The phone checks the record (well formed, names this `server_id`, a strict signature by its own key)
and stores it with the pairing. A valid record with a lower sequence is logged and stored too. A
record that fails the check is logged and ignored. A missing record or a lower sequence doesn't
touch the strip check, which rests on the digest alone.

Nothing decides on the record today, and it never refuses a connection. Inside the channel the
channel already proves the PC, so the signature adds no protection against a relay. It exists so a
record can later travel where no channel exists without a redesign.

### What you see when security changes

The app keeps, per PC, the strongest suite it has had with that PC's key (its *best*). After each
connection:

| Case | What the app shows | Best suite afterwards |
| --- | --- | --- |
| The relay stripped the offer (`4012`) | the blocked screen, below | unchanged |
| An older PC (no digest) on a weaker suite than before | one line: "Security downgraded. Update Ovis on {name}." On every connection until the PC is updated | unchanged, so updating the PC brings suite 2 back with no new pairing |
| The digest matched, on a weaker suite than before | one line: "{name} turned off stronger encryption." Until someone presses OK | lowered to the new suite |
| The phone left suite 2 out by its own choice | nothing | unchanged |
| Anything else | nothing | the stronger of the two |

The app keeps this history in best-effort order. When a write of it fails, two tabs save the same
PC, or the app restarts before it retries, a later connection's record or notice can be lost, or an
earlier one kept (issue #6502). It never refuses or downgrades a connection.

**The notice** is one line in the page under the header, with an **OK** button. It doesn't cover
the terminal or the composer, and it takes no focus. Only **OK** uses a notice up. The full sentence
is in its alert and tooltip. For an older PC, OK hides the line for that connection only and saves
nothing, so it comes back on the next one.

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
**Try again** or **Check again**. A PC that adds another PC through the relay keeps refused routes
the same way and doesn't dial a refused address again.

**An older PC versus a stripped offer.** An older PC sends no digest, and it connects on suite 1
with the "Update Ovis" line. A relay that strips the offer from a current PC can't hide the digest,
so that ends in the blocked screen instead. An older PC that was never on suite 2 with this phone
shows nothing at all.

### Rekey and resume: what they protect

**Rekey.** A phone that offers `e2ee-rekey-1` and a PC that selects it switch each direction's key
every `T` records: at each multiple of `T`, both ends replace the key with Noise's `REKEY` of it and
zero the old one. `T` is in the final `WELCOME` as `rekey_every`; the default is 65,536 records per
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
   (60 s by default, never more than 600 s). Neither end sends an application frame on such a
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
(`forgedOffer` in [`apps/web/src/lib/relay/shellState.ts`](../apps/web/src/lib/relay/shellState.ts)). The code is the same kind the Devices group
shows: six digits, good for ten minutes, spent after five wrong tries. The PC makes at most 10
pairing codes in 10 minutes, and after 20 failed relay pairings in 10 minutes it takes none for the
next 10: a pairing tried then ends with `auth_failed`, and the phone shows **That pairing code no
longer works**.

**Pairing by comparing digits.** A phone can also pair without a code, from a link that holds the
PC's `server_id`, public key, relay and host name only (**Copy a link without a code** under the setup
guide's QR code; it holds nothing secret, though whoever carries the link can read the host name). Copying it opens a 10-minute window, as a Bluetooth device's pairing mode
does: outside it the PC refuses a comparison with `auth_failed` before any prompt, and does not count
it as a failed pairing, so nobody the owner did not invite can raise a prompt. The window is kept across a restart of the PC's server for the rest of its ten minutes (a saved deadline further ahead than that reads as closed), and `POST /api/relay/link/close`, from this PC only, ends it and declines the comparisons it was showing. Such a link may have come through a channel nobody vouches
for, so its key is not trusted on its own: a relay, or whoever handed the link over, could have put
its own key there and sit between the phone and the PC. Trust comes from two people looking at
two screens instead, as in Bluetooth's numeric comparison:

1. The phone offers the feature `pair-sas` in `HELLO`; a PC that supports it selects it in
   `WELCOME`. An older PC selects nothing, and the phone says to update Ovis on the PC. An older
   phone never offers it, and pairs with a code as before.
2. Both ends work out a **channel binding**: SHA-256 over `ovis-relay-channel-binding/1`, the PC's
   static key and the two Noise handshake messages, each length-prefixed
   (`channelBinding` in [`packages/mux/relay-e2ee.ts`](../packages/mux/relay-e2ee.ts)). The two ends of one
   handshake hold the same binding. A relay in the middle runs one handshake with the phone (with
   its own key) and another with the PC, so the two ends hold different ones: it cannot make the
   PC's handshake message, whose DH needs the PC's secret key, appear on the phone's side.
3. **Commit.** The phone picks 32 random bytes `Np` and sends `PAIR_REQUEST` with its label, its new
   device key and `commitment = SHA-256("ovis-relay-pair-commit/1" || binding || device key || Np)`.
4. **Challenge.** The PC answers `PAIR_CHALLENGE` with 32 random bytes `Nc` of its own.
5. **Reveal.** The phone sends `PAIR_REVEAL` with `Np`. The PC checks it against the commitment
   (in constant time) and ends the session with `auth_failed` if it does not hold.
6. **Compare.** Both show `SHA-256("ovis-relay-pair-digits/1" || binding || device key || Np || Nc)`,
   its first 8 bytes as a number modulo 10^6, as six digits. The PC shows them in every one of
   its own windows that may approve a phone (driving, direct, not a Portal visitor, not an open LAN
   window, which also gets 403 `owner_only` for the codeless link and the approval): **{name} wants to
   pair through the relay. Approve it only if its screen shows 123 456**, with Approve and Decline.
7. **Confirm and approve.** The phone sends `PAIR_CONFIRM` once its person taps **The numbers
   match**, and the PC's owner approves (`POST /api/relay/pairing`). Only both together make the
   device, the same record and key a pairing with a code makes, and `AUTH_OK` follows as usual.
   A join that a PC's own page offers (a signed-in device the PC still has to approve) sends
   `PAIR_CONFIRM` as soon as the digits show, with no tap: its person asked to join from
   that page, the key is the one the page's id derives from, and the PC's approval of the same
   digits stays the gate.
   On a PC without a screen, `bun apps/cli/plugin.ts pair --approve` in its terminal shows each
   waiting phone with its digits and asks for them: typing the six digits, or their last three,
   approves, Enter by itself declines, and anything else answers nothing and is asked again. It
   asks as `add` does, by the same rules for which line answers which request
   ([A PC with no screen](#a-pc-with-no-screen)), and reads the waiting requests once more before
   it sends an approval typed as three digits. Input that is not a terminal (a pipe, `ssh` without
   `-t`) answers nothing: the command says so and fails, and no request is declined, so each keeps
   waiting for a run at a terminal. The PC's terminal is the PC itself, so it also asks about each
   account join a member could approve, and each first join, which only the PC may let in
   ([How it works](account.md#how-it-works)): no digits are shown for either, all
   six the new device shows are typed, and one wrong entry ends it.
   On a machine several people log in to, set an access token: without one, any local OS account
   counts as this PC's own window and could approve a join (it would still need the six digits the
   asking device shows).

   Neither the phone nor the PC can finish alone.

Why it holds: the phone is bound to `Np` before it sees `Nc`, and the PC chooses `Nc` before it sees
`Np`, so neither end, nor a relay that is both ends at once, can steer the digits. A relay that
passes the comparison on unchanged is refused at step 5, since the commitment is bound to the
phone's channel. A relay that runs a comparison of its own with each end gets the same six digits
on both screens once in a million tries. Not every try shows: the PC's digits are known to the
other end once `PAIR_CHALLENGE` arrives, so a peer may abandon a comparison before its reveal, and
then no prompt appears. Each abandoned comparison still counts as a failed relay pairing, so within
the 20 failures allowed in 10 minutes a relay gets about 20 tries, one in fifty thousand, before
relay pairing pauses. Without step 3, a relay could try handshakes until the digits matched; the
commitment is what stops that.

Limits: a comparison starts only inside the window opened by copying the link; both people have 90 seconds from `PAIR_REQUEST` (under the relay's 120-second idle close),
after which the session ends with `timeout` and the prompt goes. At most three phones wait for
approval at once; a fourth gets `auth_failed`. Every comparison that ends without a device
(declined, abandoned, timed out, a broken commitment, a wrong pick) counts as a failed relay
pairing. A comparison that pairs this PC only counts toward the same 20 failures in 10 minutes as
a wrong code, after which the PC takes no such pairing for 10 minutes. One that asks to join the
account (`pair-intent-account`) counts toward 20 of its own, so a flood of those cannot pause
pairing with a QR code or a code. A relay in the middle can spend both, so it gets about 40 tries
in 10 minutes, one in twenty-five thousand, before both pause. A comparison from another PC of the
account (`pair-intent-pc-vouched`, [Adding a PC of your account](account.md#adding-a-pc-of-your-account))
asks nobody and shows no digits, so it gives a relay no tries: the PC takes one only for a key that a
device signed in to the account named in a fresh admission, from a peer that proves its own server
key on this channel, at most one at a time, and lets it in only once the account still lists this PC.
Once its proof holds it spends one of the five account joins a minute and takes one of the three places
waiting approvals take, shown to nobody. If either limit is full, the PC returns `resource_exhausted`
so the caller can retry after a pause. If eligibility changes during confirmation, the PC sends
`auth_failed` with the detail `pc_join_ineligible`. The requesting PC can retry on the same listing
when eligibility returns. A request abandoned while it holds that place counts toward 20
failures of its own, while a refused request before its proof, or one whose listing the account
refuses or cannot answer, gives the place back and counts nothing. The PC asking holds the
other's key from the account's directory, checked against its id, so a relay cannot stand in for
either end.
**Revoke all** ends every comparison under way, an approved one included, and withdraws its prompt. The prompt lives in memory only. The relay learns nothing new: the comparison travels inside the
encrypted channel, so it sees only a few more frames and their sizes and timing.

The phone's screen asks **Does {name} show this number?** with **The numbers match** and **Cancel**,
then waits for the approval, and says it can come from the PC or from a device already in use there. On a PC's own
page, the join shows the digits under **Approve it on {name}**, with **Cancel** alone, and waits for the approval. A
request that is declined (on the PC, or by a wrong number picked on the device that approves), or that is not approved
in time, leaves the phone at **{name} did not approve this device**, with no key saved. The device that picked the
wrong number closes its card and keeps one line saying the new device was turned away.

**Pairing with a typed code.** For a device with no camera pointed at the PC, **Show a code to
type** under the QR code shows ten characters, `XXXXX-XXXXX` (Crockford base32: no I, L, O or U;
O, I and L typed are read as 0, 1 and 1), and **Pair with a code** on app.ovis.sh (or the PC's own
app, below) takes them (in a browser, in the **Ovis relay** tab of the signed-out front page, **Connect a PC**, or under
**Add a PC → Scan a QR code**, the front page itself when no account service runs). The code finds the PC and hands the device the same offer the QR code carries, then the
device pairs with the six-digit code in it as a scanned QR code does: nothing else admits it
([`packages/crypto/relay-pair-code.ts`](../packages/crypto/relay-pair-code.ts),
[`apps/host/relay/pair-code.ts`](../apps/host/relay/pair-code.ts),
[`apps/web/src/lib/relay/pairCode.ts`](../apps/web/src/lib/relay/pairCode.ts)).

1. Its first three characters are a public **nameplate**: the PC holds a rendezvous for it on
   `relay.ovis.sh` (`/v1/pair`, [apps/relay/README.md](../apps/relay/README.md#what-it-answers)), and the
   device joins it. The PC proves its relay key for that nameplate before the relay lets it hold
   one, and sends its [relay pass](#relay-pass) there as on its other sockets. The other seven (35 bits) are the **password**, which never leaves either end.
2. The two run CPace ([draft-irtf-cfrg-cpace-21](https://datatracker.ietf.org/doc/draft-irtf-cfrg-cpace/),
   `CPACE-RISTR255-SHA512`, the PC as initiator) with the password, `CI = lv_cat("ovis-pair-code/1",
   nameplate)`, a fresh 16-byte `sid` per try and role labels as associated data. The device answers
   with its share and a confirmation (HKDF of the session key). The PC checks it in constant time and
   only then sends the offer, sealed with ChaCha20-Poly1305 under another key from the session key.
3. The device checks the offer as it checks a scanned link (its key must give its `server_id`, and
   it must carry a pairing code), then shows **Does {name}'s screen show this ID?** with the PC's full
   ID in eight groups of four. The PC shows its ID under the code. Only **It matches** goes on to
   pairing, through the PC's own page as a QR code does.

Why it holds: someone reading the frames, the relay included, cannot test guesses offline; each
guess takes a live exchange. The PC counts the tries itself: one is taken before its first message,
three end the code, and a correct one spends it (single use). With 35 bits and three tries a code,
an attacker who tried every one of ten million codes would get one in about a thousand. A relay
that plays the PC can test one guess against a device's confirmation without the PC counting it,
so the device runs exactly one exchange per tap and never retries with the code; even a right
guess gives it only an offer whose ID the person must match against the PC's screen.

Limits: minting a code starts a fresh six-digit code (under its 10 codes in 10 minutes) and lives as
long as it; the PC checks that code is still the pending one before it sends the offer, and tells a
device that knew the code it ran out otherwise. Wrong typed codes do not count toward the 20 failed
relay pairings that pause QR pairing. A code is a relay control like the QR code: made on the PC or
a direct connection, never through the relay (`local_required`) or by a Portal visitor. The PC
offers codes on `relay.ovis.sh`, where app.ovis.sh looks for them, and on a relay of its own only when
`OVIS_RELAY_APP_URL` names an app of its own too, built with the same `OVIS_RELAY_URL` so it looks
there (`<meta name="ovis-relay">`); a relay of its own with app.ovis.sh or its regional copy answers
409 `code_unavailable`, and a build that names one of Ovis's relays writes no meta. The relay sees
the nameplate, when the two meet and how big the frames are.
CPace asks for the password's mapping to run in constant time; this one is JavaScript (noble), which
promises no such thing. The PC works out its first message before a device arrives and every try
hashes a fresh `sid`, so the relay cannot time it against an arrival or measure one input twice.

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
code admits whoever holds it. On a PC linked to an account, only a phone linked to that account
with drive access may start one through the relay; any other gets 403 `account_required`
(`read_only` for a watch device). On a PC in no account, any paired relay device that can type
may still start one under Devices, as before.

**Who controls the relay.** Start, stop, pairing offers and identity reset require drive access
and a direct connection to the PC. A Portal visitor may read the state but cannot change it:
the default watch visitor gets 403 `read_only`; even a visitor with a saved drive role gets
403 `owner_only`. The watch guard runs before the Portal owner guard
(`handleRequest` in [`apps/host/routes/dispatch.ts`](../apps/host/routes/dispatch.ts), its `watch-refusal` before its `owner-refusal`).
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
An offer or a typed code (`POST /api/relay/code`) asked for with the header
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
terminal, with the same two ways its Settings page offers and the same rules. The installer's
`ovis` command runs them ([In a terminal](guide.md#in-a-terminal)); from a checkout, or on Windows,
`bun apps/cli/plugin.ts` takes its place:

```bash
ovis login              # sign in to your account, type yes at its name, then press Add for this PC on a device of it
ovis login --account <id> # the same, checking the account against the id instead of asking (a script, an agent)
ovis login --qr         # the same sign-in, then scan this PC's QR code with a device of the account
ovis login --approve    # the same sign-in, then approve here the device that adds this PC
ovis login --google     # either, at Google's own device page (--github: GitHub's)
ovis login --no-browser # show the address and code only (the default over SSH or without a desktop)
ovis pair --relay       # a code to type and the relay QR code, renewed until Ctrl+C (was: ovis link --code)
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
page in the browser itself, as `codex login` does; the address and code stay on screen for another device. Every way turns the relay on first when
it is off. `add` waits for it to come online once this PC is in the account; `--qr` and `--approve` wait
for it before they show or ask anything.

- **`add`** signs in the way a PC's own page does: it prints the Ovis sign-in page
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
  control, the sign-in address and code first (and the QR code of the page), then **Added. Open (this PC) from My PCs.**, the
  line that says where to type a phone's six digits (below) and exit code 0, or a line saying why not and a non-zero exit. Under the fleet preview it asks at a terminal
  only, `--account` or not. Then it lists this PC in the account ([Adding a PC](account.md#adding-a-pc))
  and waits: **Open Ovis on your phone or another PC and press Add for (this PC)**. Every device signed in
  to that account with a sign-in of its own shows this PC's card, **Add this PC to your account?**,
  with the name the PC gave itself, the system it runs (the command sends this PC's platform) and
  roughly where it asked from, when it was listed and the minutes left. **Add** there is the
  account's one-press admission of this PC (`POST /v1/pcs/{server_id}/admit`, [In one
  press](account.md#adding-a-pc)): the account service takes it from a sign-in made in that app
  within the last 10 minutes, or an older one that the phone app or app.ovis.sh proves by itself with
  the key that sign-in registered (any other sign-in older than that gets **Sign in again**, and the
  add goes on after it), within the account's daily cap of such adds, and tells the account's other
  devices. The command asks this PC every 6 seconds (every 15
  after the account service did not answer it) to take that admission (`POST /api/account/one-press`
  with the account that signed in): the PC asks the account service itself, with its relay key's
  proof, so only an admission by that account, made for this PC's listing, binds it. Then the PC
  names that account for its relay pass again, which asks for the pass the account now gives it,
  and the command says **Added.** once the relay is online (when it is not within 30 seconds, it
  says so: the PC is in the account all the same). Past the sign-in, nothing it shows lets anyone
  in, and the approve-here window that listing the PC opens is closed at once (`POST
  /api/relay/link/close`): no digits come through it. The wait lasts as long as the card offers
  **Add**: 10 minutes from when this PC was listed, so less for a listing an earlier run left, and
  none for one listed more than 10 minutes ago, for which the card offers **No** or **Remove from my
  account** only (the command says so). The account service counts its own 10 minutes from the
  sign-in that listed the PC, a little before the listing, so an **Add** in the wait's last seconds may
  be refused (`listing_expired`). A PC the account lists as its own already (an **Add** pressed for an earlier run) shows
  no card: the command takes that admission while it lasts, and after its 10 minutes says to run
  `add --approve` instead. When the run ends without the add (the 10 minutes, Ctrl+C, a SIGTERM, the terminal
  closing, a refusal at the PC), it first reads which account this PC is in (it may have taken the
  admission as the run was stopped, or during the relay's wait): in the account that signed in, it
  says so, with **If that is not your account, run `ovis logout` now**; in another, it reports both.
  In none, it tries to take this PC off the account's list, which its sign-in may do
  only for a listing it made and nobody admitted, so the listing can stay; it says where the PC is: off the list and in no account; no
  longer listed, since a device chose **No**; still listed, as a device pressed **Add** just then
  (run `add` again within the 10 minutes to finish) or an earlier run listed it; or not known. As the
  10 minutes end and the listing is still there, it asks this PC once more first. A PC that joined
  another account meanwhile is reported with both ids and **Revoke all**, as below. An Ovis that
  takes no one-press add from this terminal (its Step 2 is off, or it is older, or it does not count
  this terminal as the PC itself: `403 owner_only`, as for a forwarded port) answers the command's
  first ask, made with no account, otherwise than `400 invalid_account`: `add` then says which and
  goes the `--qr` way.

  **Then the phone opens the PC.** The sign-in ends as the PC is added; what follows reads this PC
  only. Adding the PC read the account's list of devices, so the phone that pressed **Add** usually
  opens it at once with the account's key, with nothing to type. If the phone shows six digits instead,
  only this PC may let it in: it does when this PC does not list that phone from the account yet, and a PC added
  this way has no other device of the account to approve it, so its request is a first join
  ([How it works](account.md#how-it-works)). At a terminal the command goes on
  after **Added.** for that case:

  ```
  Added. Open Desk from My PCs on your phone. If the phone shows six digits, type them here (Enter to finish without):
  Pixel asks to open this PC (from Ovis account acct_1a2b3c4, asked at 10:02). Type the six digits Pixel shows (one wrong entry ends this request), or press Enter to finish without: 482913
  Pixel is let in; it opens this PC in a moment.
  ```

  1. Open the PC from **My PCs** on the phone. If it shows six digits, go on here.
  2. The terminal names the request it reads from this PC (`GET /api/relay/joins`, as `ovis approve`
     does): the phone's name, the account its admission came from and when it asked. It never shows
     the digits.
  3. Type the six digits the phone shows. They go to this PC (`POST /api/relay/join`), which compares
     them: right, the phone is let in; wrong, that request ends and the command says so (**That is not
     the number Pixel shows, so it was not let in**). The phone may ask again, and its new request
     shows in the terminal the same way.

  A line answers only the request it was typed under, once that was on the screen a second and a half;
  what was typed before a question showed is discarded as it shows, as for `--approve` below, and
  anything but six digits or Enter answers nothing and is asked again. The command waits up to 10
  minutes; Enter by itself, Ctrl+C or the input ending (Ctrl+D) end it sooner, as does a device of the
  account that got in another way meanwhile (**Pixel can open this PC now: it got in through your
  account**): a row of `GET /api/devices` that was not there as the wait began, or a row of the
  account's list that signs in during it (its `last_seen_at`, the day it last signed in, or its live
  `connection` changes). That row may be another device than the phone in hand, so each end says how
  to let a device in later: **If your phone asks for six digits when you open (this PC), run `ovis
  approve` on this PC and type them.** Where nobody can type (no terminal, with `--account`), or the
  relay did not come online in time, the command prints that line right after **Added.** and ends. The
  PC stays added however this part ends, and the exit code is 0.
- **`add --qr`** (also `--print`) signs in and lists this PC the same way and, once the relay is
  online, shows **one QR code** with a code to type and this PC's ID. Ovis's own account service gives a
  PC listed by such a sign-in no relay pass until a device of the account pressed **Add** for it, so
  there the relay does not come online and `--qr` stops after its 30 seconds unless that was done; plain
  `add` is the way there. A device signed in to the same
  account that scans it (or types the code at app.ovis.sh, **Pair with a code**) is paired, puts
  this PC in the account and brings in the account's other devices: there is no **Add** to press,
  no digits to compare and nothing to answer in the terminal. The code is made for that account
  (`x-ovis-expect-account` on both calls, [Adding a PC](account.md#adding-a-pc)):
  a device signed in to another account, or to none, pairs with it but gets nothing of this PC.
  Its link into another account is refused and it goes at once, one that does not link goes after
  30 seconds, and the code stays usable for your own device while it has time and pairings left. The command takes the code only when this
  PC's answer repeats the account that signed in; an answer that names another account makes it
  fail, after it asked this PC to take the code back and said what came of that (see below). Whoever holds the code can still pair with this PC
  ([How it works](account.md#how-it-works)), so the command guards it:
  - It is made only by running the command, after the sign-in, and drawn only on a terminal.
    Where the output is not one (a pipe, a file, a CI log) the command stops before the sign-in
    with **The QR code is a key to this PC**; `--print` writes it anyway, as plain lines that stay.
  - On a terminal it is drawn on the terminal's other screen, which the command leaves as soon as
    a device paired, when the run stops, on Ctrl+C and on any error. A terminal that has such a
    screen (most do) then shows the code no more, in its window or its scrollback. Where there is
    none, or the output is kept elsewhere, the drawing stays: GNU screen without `altscreen on`,
    the Linux console, a session recorded by `script` or asciinema, tmux `pipe-pane`, a
    terminal's own log. Treat the code that stays there as live until the command confirms it was
    taken back, or until it runs out. That screen keeps nothing that scrolled off it: in a window too small for the QR
    code the command says so and shows the code to type, and draws the QR code when the window
    grew.
  - When the run ends, the command asks this PC to take back the code it made (`POST
    /api/devices/pair/cancel` with the code's id and the six digits its QR code carried, as `link
    --code` does; a code to type whose QR code never came, by its id alone), and says what came of
    it: taken back; already ended (`cancelled: false`: another code replaced it, say); or not
    confirmed (this PC did not answer). Treat the code as live until the command says it was taken
    back, or until it runs out. It asks before anything is written to a terminal
    that may be gone: on success, on Ctrl+C, a SIGTERM, the terminal closing (SIGHUP), an output
    that takes no more writes, an error and the 30 minutes. Only a process that is killed
    outright (SIGKILL, a crash, the PC losing power) leaves its code to run out by itself, within
    its ten minutes. A new code comes as one runs out, three codes at most, about 30 minutes;
    then the command stops. While this PC still reads the code as live past its ten minutes, a
    device that paired with it in time may still be linking: no new code comes and the run does
    not stop until it has linked or its time is over. A code is made only after a look at this PC's account and devices
    that was answered and found this PC in no account. A device that pairs with a code made for
    the account is in no list until it linked itself into that account, and this PC then ends
    the code itself: a device that shows in the list did not come by it, ends nothing, and is
    asked about as below. At each look the command reads its code by its id
    (`POST /api/relay/offer/keep`). A code that ended before it ran out (another code was made on
    this PC, it was taken back there, a device that held it was revoked, five devices paired with
    it and none joined the account, or a wrong code was typed for it five times) ends the run
    with **The code no longer works:** and why; one this PC no longer knows (it restarted) is said
    to be dead, and the next comes when it would have run out. When this PC runs an older Ovis, the
    command says so on the screen of each QR code it draws (once, before its first code, with
    `--print`), and once a device paired, through the relay or with the six digits at this PC's
    own address, no code is shown again. Update Ovis on that PC in Settings → About before you
    pair. The command
    asks for its QR code with `x-ovis-pairing`: the code to type it just made, else a fresh one.
    It shows only a QR code that this PC's answer names as that code; when another code was made
    since (in Settings, by `pair`, or by another run), it shows none, leaves that code as it is
    and says to run it again.
  - It says what the code let in. It ends well only once this PC is in the account that signed in
    and that account's other devices are in: **This PC is in your account (the start of its id),
    added by (the device)**. The device named is the member of that account that linked itself
    (a row of `GET /api/devices` with `account` and no `added_by`): the one that came since the
    command started, else the one paired before (it linked itself meanwhile). A device that only
    took the code is never named as the one that added the PC, nor is a device of the account
    that the adding device then brought in. Where that leaves no single device, none is named.
  - A PC that ended in **another account** than the one that signed in was put there by a device
    the code let in: anyone who holds the code and is signed in to an account of their own can do
    that. The command asks nothing then. It removes every device that came since the first code,
    that account's members among them, looking again until none is left (a member brings the
    account's other devices in meanwhile), and says which went, with both account ids and the
    device that added the PC. With those gone this PC is in no account again: it stays listed in
    the account that signed in, its relay pass is asked under that account
    (`POST /api/account/relay-account`), and the command fails with **Run ovis add again**. When
    a device paired before this run holds this PC in that account, or a device could not be
    removed, the command says so, takes this PC off the list of the account that signed in and
    names **Revoke all** in Settings → PCs & devices. When this PC's devices or its account
    cannot be read after the removal, or more devices keep pairing than the command looks again
    for (four times), it says that one **may still be paired** and where to revoke it, also when
    this PC is out of that account again. It never names the other account for the relay pass.
  - A device whose row names the account that signed in is taken as that account's and is not
    asked about. That is the device's own word, not a proof: an account's first member on a PC
    links itself, and names its account in a record its own key signed
    ([What this does not protect against](account.md#what-this-does-not-protect-against)).
  - Every other device that came since the first code got in by the code alone: the command names
    it and asks
    **Keep that device? Type keep to keep it, or press Enter to remove it:**, whether this PC is
    in no account or joined the account by another device meanwhile. One paired through the relay
    gets 15 seconds first, in which a signed-in device links itself; one paired at this PC's own
    address is asked about at once. **Only the word keep keeps it.** Anything else (a y
    included), no answer in the time left, an input that is not a terminal, and a run that ends
    before an answer (Ctrl+C, a SIGTERM, the terminal closing, an error, the 30 minutes; also
    for a device still in its 15 seconds) remove it (`DELETE /api/devices/{id}`), and the command
    says which devices went. The removal carries `x-ovis-unless-account` with the account that
    signed in, so a device that linked itself in that very moment stays
    ([PC API](account.md#pc-api)). A pairing code the removed device started, or was handed, ends
    with it, so nobody pairs with that code afterwards. The command never ends on what it read
    before a removal: it looks at this PC's account and devices once more, so a device that paired
    or an account this PC joined while the removal was on its way is dealt with as above. With this
    PC still in no account it then fails with **Sign
    in on that device, then run ovis add again**; with this PC in the account it ends as above,
    and fails only when the device could not be removed. As a run ends, this PC's devices are read
    up to three times. When they cannot be read, or more keep pairing than the command looks again
    for, it removes the devices it knew of and says that one **may still be paired**, and where to
    revoke it (Settings → PCs & devices on this PC). Only a line typed at least a second and
    a half after the question showed answers it. And the first line that comes after a question
    left the screen unanswered (other devices to ask about, this PC joined an account meanwhile,
    or the device became a member) answers nothing, whenever it comes and whatever it says: what
    was typed at that question and not sent would otherwise arrive under the next one. Either is
    dropped with a line saying so, and the question is asked again. What was typed and not sent
    before the question showed is discarded as it first shows, where the terminal's input can be
    emptied (`tcflush`), and the word typed full-width with an input method is the same word. When that device becomes a
    member after all while the question waits, the question is dropped and the command ends well.

  The approve-here window that listing the PC opens is closed at once
  (`POST /api/relay/link/close`): this way takes no approval. An Ovis server that stops answering
  for a moment is waited for, also when a code is due: none is made while a look goes unanswered,
  and one that was refused because the relay is off or not back online is asked for again, as one
  of the same three (**This PC's Ovis relay is off or not online just now**). A code refused
  because this PC is in an account by now is not asked for again, and one refused because this PC
  did not take the account's id ends the run; neither ends the code pending on this PC. A server that restarted lost the code, and the next comes when that one would have
  run out. However it ends, the sign-in ends with it: nothing of it is kept on
  the PC. On a PC already in an account it says so, with the start of that account's id, and
  signs in to nothing (with `--account` naming another account it fails instead, and says to run
  `ovis logout` first: a script never reads another account as done); when that account's other devices are still being brought in, it waits for
  them, up to 30 minutes, and fails if they are not in by then. With
  `OVIS_ACCOUNT_SERVICE_URL=off` it points to `--code` instead.
- **`add --approve`** signs in and lists the PC the same way, shows no code, and waits. Like `--qr`, it
  waits for the relay first, which Ovis's own account service lets come online for such a listing only
  once a device of the account pressed **Add** on its card. On a device
  already signed in to this account (the Ovis app or app.ovis.sh), choose **Add** on this PC; the
  terminal shows the request with its six digits, which that device asks you to type there
  (**… wants to add this PC to your account. Type 123 456 on that device, or check that it shows
  the same number, then type 456 here to approve, or press Enter to decline**). A request that
  did not come from that add screen is asked as before (**… wants to join your account. Approve
  it only if its screen shows 123 456. Type 456 to approve, or press Enter to decline**). Only
  the request's own digits approve it: all six, with
  or without the space, or the last three, so a line begun for another request, or typed ahead of
  any, cannot approve this one. Full-width digits, as an input method types them, are the same
  digits. When the last three are also those of another request (one asked about earlier in the
  run, or waiting now: once in a thousand pairs), they name neither: the question says so and
  asks for all six, and only all six approve. A request already asked about with its last three
  is asked about again with all six as soon as such a request waits beside it, and `add` reads the
  waiting requests once more before it sends an approval typed as three digits: three digits
  typed for the other request approve nothing then. Only Enter by itself declines. Any other line (a
  `y` out of habit, a mistyped digit) answers nothing: a decline ends the request for good, so
  it is not read into a line that was not one. One line says what approves and what declines,
  and the question is asked again. Three or six digits that are not the request's are the sign
  that it may be another device's request, so that line says so in words (**444 are not this
  request's digits: … shows 111 222. If the device you are adding shows other digits than those,
  this request is not that device's: press Enter by itself to decline it, and do not type the
  digits below**) before the question is shown again. That approval is this PC's own, as on its screen:
  the window it opens takes approvals from this PC only.
  The waiting goes on under that question: a request that stops waiting unanswered
  is dropped with a line saying so, and an answer the server did not take is asked for again
  rather than sent a second time. Only a line typed after a request's question showed, with its
  digits, answers it: the terminal is read from the moment the PC is listed to the end of the
  wait, so a line typed ahead (during the sign-in, while nothing is asked, before the question is
  on the screen, or a second line at one question) is dropped with a line saying so and never
  kept for a later request. So is a line that comes within a second and a half of a question
  showing, too soon to have compared its digits (a key pressed twice); the question is then asked
  again. And so is the first line that comes after a request left the screen unanswered (it ran
  out, or was answered elsewhere), whenever it comes and whatever it says: a terminal hands a line
  over only when Enter is pressed, so what was typed at that request's question and not sent would
  otherwise arrive under the next one. The question shown then is asked again, and the line typed
  under that counts. The same holds for the first line after an answer that did not reach the
  PC's server: it may have been typed while that answer was on its way.
  For the same reason, what was typed and not sent before a question showed is discarded as the
  question first shows (the terminal's input is emptied, with `tcflush`), so it is no part of the
  line sent at it. Where the input cannot be emptied (Windows, or no C library found), the first
  line after each question answers nothing instead, and the question is asked again.
  That costs an answer typed too early: digits typed before the question showed stay on the
  screen in front of it, but they were discarded, so Enter pressed at the question is an empty
  line and declines the request, and the device has to ask again. Type the digits after the
  question shows.
  One limit remains, as the terminal is read a line at a time and shows only when Enter was
  pressed, not when a line was begun: keys pressed in the moment after a question showed, before
  it was read, are part of the line sent at it. Such a line approves only if it is that request's
  own digits, and declines only if it is empty.
  Input that is not a terminal
  (a pipe, a file, a closed stdin) answers nothing, whatever it carries and whenever: the command
  says so, names the way out (over ssh, `ssh -t`), and declines every request as it shows.
  So does a terminal whose input ended (Ctrl+D),
  from then on. It asks for that window again every 30 seconds, and with every
  look of the last half minute in which a window may still be opened, so the last one ends with
  the run however long a look takes (short of one look that alone takes over half a minute, after
  which the last window is the one before it). Every nine minutes, and once more in that last half minute,
  it lists the PC anew so the account's devices keep showing it as new until the run is all but
  over; a renewal the account service does not take is tried again until it is, also once the PC
  is in the account, so the PC never stays off the list. An Ovis server that stops
  answering meanwhile (a restart, an update) does not end the command: it waits, keeping the
  sign-in, and asks for the window again with the first call the server answers. It ends well only
  once the PC is in the account that signed in and the adding device has brought in the account's
  other devices (**Added. Bringing in your account's other devices…** while it does), and names
  the account by the start of its id. A PC that ended in another account is reported with both ids
  and what to do (**Revoke all** in Settings → PCs & devices), is taken off the list of the
  account that signed in, and the command fails. After 30 minutes of waiting it stops by itself;
  run it again to keep waiting. The server keeps a window ten minutes from when it was last asked
  for, so the command stops asking, and stops listing the PC anew, ten minutes before its end: a run
  that reaches the 30 minutes leaves no window behind and no card showing the PC as new, and a
  server that goes away in those last ten minutes ends it unless the PC is in the account by then. A run
  that ends sooner (the PC was added, Ctrl+C) leaves the window to run out by itself, within ten
  minutes.
- **`link --code`** prints what **Connect a device** shows: the code to type in the PC's app
  (app.ovis.sh unless `OVIS_RELAY_APP_URL` names another, **Pair with a code**), the relay pairing
  link as a QR code drawn in the terminal, and this PC's ID for the other device to compare. Both
  renew when they run out. When the relay mints no typed code (a relay of its own beside Ovis's app
  or its regional copy, or one that refuses it), it says why and shows a QR code of its own alone. Its QR code carries its own code to type, else a fresh code (`x-ovis-pairing`,
  [Adding a PC](account.md#adding-a-pc)). Ctrl+C, SIGTERM, SIGHUP
  (the terminal closing), or any error, takes back what it made (`POST /api/devices/pair/cancel`
  with `{ "code", "id" }`, the six-digit code it showed and its id, or the id of a code to type whose
  QR code never came, which ends that code and the typed code bound to it; a pairing started
  since, in Settings or on another device, stays). Redeeming them follows the usual admission rules. A PC that runs the
  machine profile makes no such code (409 `machine_profile`): it takes devices through its Ovis
  account, so `link --code` says so, points to `add`, and has nothing to take back.

`ovis status --json` prints where the PC stands, for an agent to read before or after:
`{ "version", "running", "server_id", "relay": { "on", "connected", "phase" } | null, "account",
"account_known", "waiting_for_add", "problem" }`. `account` is the id of the account the PC is in (null for
none), told only to the app's owner, as `ovis status` names it: `account_known` is false where the
command was not let in as the owner. `waiting_for_add` is true while a run of `add`
(or the PC's own window) asked for its admission in the last 30 seconds and found none yet (null
from an older Ovis). `problem` is null unless the PC answered that it cannot read
its own account state and lets only itself in: then it is what the PC could not read (a file, a
folder), and the other account fields are unknown. `server_id` comes from this PC's own window or CLI only (`GET /api/relay`
names it, and the account named for the relay pass, `relay_account`, to no other caller). Nothing in it is a token, a key or an e-mail address.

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
  makes a new one. That includes an identity made by a prerelease build, from before the PC proved
  its key to the relay: reset it, then scan a new QR code on each phone. The identity lives in `relay/identity.json` under `OVIS_STATE_DIR`, readable by
  your user only.

**Serve-only installs.** `OVIS_TAILSCALE_SERVE_ONLY=1` says `tailscale serve` is the only way into
the PC. The relay would be another, so it can't be turned on there, no phone is admitted through
it, and the identity reset is refused.

## How a connection is made

1. **The PC connects.** With the relay on, the PC opens a control WebSocket to
   `wss://relay.ovis.sh/v1/ws?server_id=<id>&role=server&v=1&proof=1&public_key=<64 lowercase hex>`.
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
   still closing. The PC reconnects after 1 second, then
   1 second longer each time up to 30 seconds, each wait varied by up to 20%. A wall-clock vs
   monotonic-clock wake detector ([`packages/mux/relay-wake.ts`](../packages/mux/relay-wake.ts)) watches for OS
   sleep/wake jumps and drops half-open control/warm sockets to redial immediately without waiting
   for the 30-second keepalive timeout or a pending backoff timer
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
   waiting for a keepalive timeout. After an
   attempt the relay held for a PC that is away, a page on screen asks again after 1 second; a hidden
   one keeps its growing wait ([`apps/web/src/lib/relay/transport.ts`](../apps/web/src/lib/relay/transport.ts)).
3. **Handshake.** The phone and the PC run the Noise NK handshake over those sockets, with the PC's
   public key from the QR code.
4. **Admission.** Inside the encrypted channel they speak Ovis Mux v1. The phone sends `HELLO`; the
   PC sends `WELCOME` with 32 fresh random bytes, its version and its limits as soon as its side of
   the handshake is done, without waiting for `HELLO`, so it reaches the phone one round trip
   sooner, unless a pairing window is open (then it answers `HELLO`, as older phones expect when they
   compare digits). That `WELCOME` is marked `provisional`: it offers version 1 with no features, it doesn't
   say the phone's `HELLO` was accepted, and the PC still checks that `HELLO` (version 1 offered, no
   required feature it can't select) and requires it before `PAIR` or `AUTH`. A `HELLO` that offers
   pairing by comparing digits gets a second, final `WELCOME` with what the PC selects, and a phone
   comparing digits waits for that one. The phone sends `PAIR`
   (the first time, with the code) or `AUTH` (later, with its signature), and the PC answers
   `AUTH_OK`. Nothing else is accepted before that. The phone saves a new PC's key only on
   `AUTH_OK`, so a link whose PC never admits it takes no PC's place on the phone. The PC closes a
   connection that has not signed in or paired within 15 seconds of opening its data socket;
   completing the protected handshake alone does not cancel that deadline. Verification already in progress gets at most 5 more seconds
   to finish and send its acknowledgment. Only signed-in sessions count in Settings: at most eight
   on the PC, with at most four for one device key. A fifth session for that device closes its oldest
   by sign-in order with `resource_exhausted`, not by the order their sockets opened.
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

**Who gets it.** A phone offers `e2ee-resume-1`, and the PC selects it and names its window in the
final `WELCOME` (`resume_window_ms`, 1000 to 600000; 60 s by default). Only a session that signed in
with `AUTH` and has opened a stream can be resumed. A session that paired (with a code, by comparing
digits or with a key proof) can't; its device signs in with `AUTH` from the next connection on. An
old app never offers resume and an old PC never selects it, and either way a lost connection means a
fresh sign-in, as before.

**What is kept.** On both ends the mux engine, its streams and, on the PC, the session's core client
stay parked for the window. Their timers stop while the carrier is gone. Each end keeps a copy of
every frame it sent that the other hasn't acknowledged yet; that buffer is exactly the frames in
flight, so it is bounded by the flight limit
([relay-mux-limits.md](relay-mux-limits.md#resume-buffer)). Nothing is written to disk: restarting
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
proof together, whichever carriers race. An attempt misses when it reached the PC (the relay said
the PC is there, a direct socket opened, or an answer passed its checks) and didn't resume the
session. An attempt that never reached the PC isn't a miss. After two misses the phone does a full
handshake, with one exception that comes first: one recovery attempt per suspension, over the
direct carriers alone. It follows the first miss in which a direct socket opened, or a second miss
that cut a direct lane still opening, and it's the suspension's last attempt. A single `4011` ends
only its lane; the phone goes to a full handshake at once when every lane of an attempt that reached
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
sessions per device bounds how many. A suspended session keeps its place in the PC's session table and gives way before any live one is refused. Revoking the
device, a role change, a link to another key or stopping the relay ends a suspended session at once,
and a later resume gets `4011`. Turning direct connections off ends every session whose last confirmed carrier was a direct one, one a
resume moved there and one held since that carrier was lost included: the PC drops its resume state before
it closes anything, so a later resume over the relay gets `4011`. A session a resume had already moved to
the relay stays. A session a resume moved to another route counts there
and is shown on that route.

**A pane that kept printing.** While a device is away its terminal sockets are marked away, so it
never pauses a pane another viewer is watching. The pane arrives after the resume with no repaint
as long as the device's stream stays within the existing output limits
([terminal flow control](terminal-flow-control.md)). They count what was already pending for that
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
2 s, and one attempt of up to 5 s. These bound when the app releases it, not when the PC runs it.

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
| `0x01` | `HELLO` | phone | `protocol: "ovis-mux"`, the versions and the features it offers (the feature strings in `packages/mux/relay-mux.ts`; `relay-hints` and `direct-carrier`, for one, are answered in `AUTH_OK`) |
| `0x02` | `WELCOME` | PC | version 1, the limits, `nonce` (32 random bytes), `server_version`, `relay_protocol`, `min_supported_client`; `provisional` on the one sent before `HELLO` |
| `0x03` | `AUTH` | phone | `scheme: "device-key"`, `device_id`, `signature` (64 bytes, P-256 `r` and `s`, base64url) |
| `0x0A` | `PAIR` | phone | the six-digit `code`, a `label` of up to 64 characters, `public_key` (P-256 SPKI, base64url), and optionally `kind` (`phone` or `computer`, shown only; an older PC ignores it and an unknown value is dropped) |
| `0x0B` | `PAIR_REQUEST` | phone | with `pair-sas`: `label`, `public_key` and `commitment` (32 bytes, base64url), and optionally `kind` as in `PAIR` ([comparing digits](#who-gets-in)) |
| `0x0C` | `PAIR_CHALLENGE` | PC | `nonce`: the PC's 32 random bytes |
| `0x0D` | `PAIR_REVEAL` | phone | `nonce`: the 32 bytes the commitment was made with |
| `0x0E` | `PAIR_CONFIRM` | phone | `confirmed: true`: the person said both screens show the same digits |
| `0x04` | `AUTH_OK` | PC | `session_id`, `device_id`, `role` (`drive` or `watch`), and with `relay-hints` `relays`: up to two `wss:` origins, the one new connections should use first; with `direct-carrier` `direct`: up to four `ws://<private IPv4>:<port>`, and the PC's Tailscale address too for a phone that also offered `direct-tailnet` ([Direct on the same network](#direct-on-the-same-network)) |
| `0x05` | `SESSION_ERROR` | either | a `code` from [Errors](#errors-and-close-codes) and a short `message` |
| `0x06` | `GOAWAY` | either | `shutdown` or `id_exhausted`, the last stream ID taken, how long to drain (up to 5 seconds) |
| `0x07`, `0x08` | `PING`, `PONG` | either | a 64-bit number, echoed |
| `0x09` | `RECEIVED` | either | how many bytes have arrived so far (the receipt budget) |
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
| `0x40` | `KEY_CHALLENGE` | PC | with `key-proof-1`, after a `PAIR` with a code: `challenge`, 32 random bytes |
| `0x41` | `KEY_PROVE` | phone | `signature` (64 bytes) over the challenge, by the key it pairs with |
| `0x42` | `KEY_PENDING` | PC | nothing: the proof held, and the PC asks for the key on its own screen |

### Requests through the mux

- **Headers.** A request keeps only `content-type`, `accept`, `range`, `if-none-match`,
  `if-modified-since`, `content-length`, `x-request-id`, `x-herdr-machine`, `x-herdr-update` and
  `last-event-id`; the PC drops any other. It gives every request the origin
  `https://relay.ovis.invalid`, marks it same-origin and asks for an unencoded body. A response keeps
  only `content-type`, `content-length`, `content-range`, `accept-ranges`, `etag`, `last-modified`,
  `cache-control`, `content-disposition`, `retry-after`, `x-request-id` and the security headers
  `content-security-policy`, `x-content-type-options`, `cross-origin-resource-policy` and
  `referrer-policy`, exactly as the handler set them, and `x-server-time` (the PC's clock as it
  answered a chat's read) to a phone that offered the `server-time-header` feature in HELLO: an
  older phone refuses a header it does not list. No cookie is ever set.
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
  and gets the screen painted again when it reads on ([terminal flow control](terminal-flow-control.md)).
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
  with, so a file from one PC can't reach the others or the app's keys. The worker answers GET requests for three read-only
  routes only, `fs/file`, `fs/favicon` and `pane/conversation/image`, on this PC or on a remote PC
  behind it (`/api/machines/<id>/…`), from one list (`RELAY_RESOURCE_ROUTES` in
  [`packages/mux/relay-mux.ts`](../packages/mux/relay-mux.ts)). With no window of that PC connected, it answers
  503 ("Open this PC in Ovis to load its files."). It answers only this PC's own app window, as
  the PC's own server does through its `SameSite=Strict` cookie: a navigation by its referrer, any
  other request by the window that made it. Another site's frame or link, a typed address, another
  PC's page and a rendered page get 403, and every file it serves carries `frame-ancestors 'self'`
  and `X-Frame-Options: SAMEORIGIN`.
- **Without it.** Where no service worker that speaks this protocol controls the page, the app
  fetches the whole file through the relay and shows a `blob:` copy of at most 64 MiB
  (`RELAY_BLOB_LIMIT` in `apps/web/src/lib/relay/resources.ts`). Text, source and Markdown files don't take this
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
  page into its own document. The host's Content-Security-Policy is the PC's policy for rendered
  pages (`pagePolicy(null)`), so the page's inline scripts run once you asked for them, while the
  sandbox's opaque origin keeps it away from the app, its device keys and the relay connection.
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
  The measurements behind these values are in `docs/relay-mux-limits.md`
  ([`packages/mux/relay-mux.ts`](../packages/mux/relay-mux.ts),
  [`packages/mux/relay-mux-engine.ts`](../packages/mux/relay-mux-engine.ts)).
- **Scheduling.** Control frames go first, at most 8 in a row while data waits. Interactive streams
  (WebSockets such as the terminal's `/ws`, and the PC list's event stream) and bulk streams
  (everything else) then take turns, four interactive frames to one bulk, round robin within each.
- **Queues.** A sender queues at most 4 MiB, and at most 3 MiB of that for streams other than
  terminals, so terminal output always has room.
- **Waiting requests.** When every stream slot is taken, the app's HTTP requests wait their turn in
  order, at most 64 of them, each for up to 30 seconds. A request past either limit fails with an
  error rather than hanging, and so does one cancelled while it waits. When the connection drops,
  every waiting request fails; none is sent again over the next connection, so a `POST` never runs
  twice ([`apps/web/src/lib/relay/transport.ts`](../apps/web/src/lib/relay/transport.ts)).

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
| Admission | `AUTH_OK` within 10 seconds | the session ends (`timeout`) |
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
| `auth_failed` | a wrong, spent or expired pairing code, an unknown device or a bad signature, a pairing while the PC takes none after too many failures, and every admission on a serve-only PC; for a comparison of digits, a commitment that does not hold, three phones already waiting, or the owner declining |
| `auth_revoked` | the device was revoked |
| `auth_changed` | the device's role changed while it was connected; its terminal sockets close with 1008 and the app reconnects by itself with the new role. Also when a link moved the device's row to another key (every session of the old key but the linking one ends), and when a revoke left the row in place. Renaming a device ends no session |
| `flow_control_error` | data past a stream's window |
| `resource_exhausted` | too many new streams or frames a second, a queue over its limit, or a verified peer PC reaching the account join or approval limit |
| `timeout` | admission or a keepalive took too long, or a comparison of digits was not finished in 90 seconds |
| `internal_error` | something failed on the other side |
| `held`, `catching_up` | the PC keeps this device waiting (older PCs); the app shows a neutral waiting line and retries |
| `not_listed` | this device is not on the account's list this PC read (removed, or signed out) |
| `admission` | this PC no longer admits this device |
| `account_unreachable` | the PC could not ask the account service whether its account still lists it, so it lets no device of the account in; or, at a join of the account (`pair-intent-account`) whose client offered `account-listing-errors-1`, it could not learn within 8 seconds whether the account asked for this device, so it refuses the join (a join that did not offer it waits as before and hears `auth_failed`); only to a client that offered `account-listing-errors-1`, which a join of the account now offers too ([account.md](account.md#adding-a-pc)) |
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
| `4008` | a terminal's reader fell too far behind ([terminal flow control](terminal-flow-control.md)) |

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
([`apps/web/src/lib/relay/shellState.ts`](../apps/web/src/lib/relay/shellState.ts); every screen's title and words are in
`apps/web/src/components/relayFailureText.ts` and `apps/web/src/components/RelayShellScreens.tsx`):

| Screen | When |
| --- | --- |
| Could not reach this machine | no answer from the relay within 10 seconds, or the connection to it failed (the words say the relay); or the PC answered but admission didn't finish within 10 seconds (the words say so) |
| Machine offline | the relay answered, but the PC didn't within 15 seconds (25 on a reconnect): its Ovis is stopped or not connected to the relay |
| That pairing code no longer works | the code was wrong, spent or expired |
| … did not approve this device | a pairing by comparing digits was declined (on the PC, or by a wrong number picked on another device), or not approved in time; no key is saved |
| This device was removed from … | the device was revoked; the phone has deleted its key |
| … has a new identity | the PC's key isn't the one the phone paired with, or the saved key isn't the one the PC's `server_id` is worked out from |
| This link is not …'s | the link's key isn't the one its `server_id` is worked out from: refused before any connection every time it's opened, Forget or not, with only **Back**; nothing is saved or removed |
| This phone forgot … | **Forget this PC** on the new-identity screen removed the saved key; it pairs with nothing, so pairing again needs a new QR code from the PC itself. Forget never makes a forged link pairable: opened again, it is refused again |
| Update needed | the PC speaks another relay protocol or mux version |
| Connection blocked | the relay (or, on a direct path, the network) changed the security offer (`4012`), and the one direct try didn't connect. **Try again** and **Back**; nothing retries by itself ([What you see](#what-you-see-when-security-changes)) |
| Update Ovis on … | the PC is older than the app supports ([Versions](#versions)) |
| Update the app | the phone app's own copy of the client is older than the PC supports ([Versions](#versions)) |
| This pairing link is damaged | the link's offer doesn't parse or names another PC than its path |

## Versions

The hosted app updates with every release, while each PC updates on its own schedule, so the two
can be apart.

- **Relay protocol.** `RELAY_PROTOCOL` in [`packages/mux/relay-mux.ts`](../packages/mux/relay-mux.ts), now 1, is
  the envelope's first byte and `WELCOME`'s `relay_protocol`. An app and a PC on different ones can't
  talk, and the app stops at **Update needed**. The relay service has a wire version of its own in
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
- **Encryption features.** Suite 2, rekey, resume and the strip check are each offered by the app
  and selected by the PC (`ovis` in the hello; `e2ee-rekey-1`, `e2ee-resume-1` and `e2ee-suite-1` in
  `HELLO` and `WELCOME`). A side that doesn't know one ignores it. The relay needs no change: it
  passes the new messages on without reading them, and each is far under its 64 KiB cap.

  | App | PC | Result |
  | --- | --- | --- |
  | 0.5.16 or 0.5.0 | this release | as before, byte for byte: suite 1, no rekey, no resume, no new `WELCOME` keys |
  | this release | 0.5.16 or 0.5.0 | suite 1; the PC ignores the `ovis` offer. "Security downgraded. Update Ovis on …" if this phone had suite 2 with that PC before |
  | this release | this release | suite 2, rekey, resume and the digest; the record too whenever the PC can issue one |
  | this release | this release, `OVIS_RELAY_SUITE2=0` | suite 1 with rekey and resume; "… turned off stronger encryption." until OK is pressed, if this phone had suite 2 before |
  | this release, holding a session | rolled back meanwhile | the resume gets no answer, and the usual attempt rule decides ([Resuming a session](#resuming-a-session)), recovery attempt over the direct carriers included. With relay lanes only, as tested, two quick missed attempts lead to a full handshake on suite 1 |

  The compatibility tests run the 0.5.16 and 0.5.0 builds' own client and host code against this
  release's, both ways (`apps/host/relay/compat-tags.contract.test.ts`,
  `packages/mux/relay-channel.compat-tags.test.ts`).

## Relay pass

Ovis's own relays (`relay.ovis.sh` and the regional ones) may let in only PCs whose owner has an
Ovis account. They check a **relay pass**, a short-lived token the account service signs for the PC
([apps/relay/README.md](../apps/relay/README.md#relay-pass) has the format and the relay's side). Only the PC
needs one: phones and browsers never sign in for the relay, pairing works as before, and the frames
stay end-to-end encrypted. Direct connections on the same network or Tailscale, SSH, and a relay you
run yourself need no account and no pass.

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
  (`apps/host/relay/link.ts` `refuseNewDevice`): a pairing code that holds, or a comparison of digits
  both people confirmed, with a key none of its devices holds. It then makes no device, spends no
  code and counts no failed pairing, and closes the client's socket itself after 2 s should the relay
  not (a relay that does not hold the PC's latest pass yet, or a control socket that is reconnecting).
  A device it knows signs in as ever, on a new socket too, and a client that has not got that far (a
  wrong code, a comparison nobody approved) hears nothing of the pass. A device it knows that pairs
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
  account service the pass came from, and a pass from another one (a staging one) is never sent.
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

When **Add to this PC** fails after the pairing stream opens, the HTTP request can still show
`200`. The last line of the stream carries the result. On failure, the PC serving the page logs
`relay.account_pc.failed` with the error code and the request ID from `http-requests.jsonl`.
The event omits the ticket, device names, keys and error text.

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
- **`app.ovis.sh`** is a Cloudflare Pages project. The Release workflow deploys it from each release
  tag, and [Releasing](development.md#releasing) has its one-time setup. A build of main can be
  deployed by hand to `preview.ovis-app.pages.dev` to try before a release; it never changes `app.ovis.sh`.
- To report abuse that goes through `relay.ovis.sh`, see [SECURITY.md](../SECURITY.md#the-ovis-relay).

A relay you run with Bun limits connections and outbound queues by default: 120 a minute from one
address, 600 a minute in all, 1024 sockets, 256 PCs, 256 typed-code pairing rooms (apart from the
PCs', since anyone may open one), 4096 addresses tracked at once, 64 open sockets per address
(waiting, connected or still upgrading), 256 KiB per-socket outbound backpressure, 64 MiB total
queued outbound bytes and 8 MiB queued outbound bytes per address. A new socket past the per-address
cap gets `429` with `Retry-After: 60`; sockets already open keep their place, while a stalled peer
past its outbound queue budget closes with `1013`. Tune the limits with
`--per-address-per-minute`, `--global-per-minute`, `--max-sockets`, `--max-rooms`, `--max-pair-rooms`,
`--max-addresses`, `--max-sockets-per-address`, `--max-backpressure-bytes`, `--max-queued-bytes` and
`--max-queued-per-address-bytes` (or their `RELAY_*` environment variables). Self-hosted Bun relays
also support optional per-PC monthly byte caps (`--max-bytes-per-pc`, `--meter-state`,
`--control-burst-bytes`, `--control-rate-bytes-per-sec`), closing metered clients with `4430` at the
cap while keeping PC control and `?channel=control` sockets alive within their free control bucket
([apps/relay/README.md](../apps/relay/README.md#running-your-own)). Behind a TLS proxy on the same machine every
connection comes from the proxy's address, so size the per-address limit for the whole deployment
and limit addresses at the proxy instead.

To run your own relay, or your own copy of the app, see
[Running your own relay](guide.md#running-your-own-relay) and
[apps/relay/README.md](../apps/relay/README.md#running-your-own).

## Regional relays

`relay.ovis.sh` runs on Cloudflare, which serves some networks from far away (from Korea, from Los
Angeles). Regional relay endpoints run the same relay (`apps/relay/bun.ts` behind a TLS proxy) closer to
them; the list is `REGIONAL_RELAYS` in [`packages/protocol/relay-regions.ts`](../packages/protocol/relay-regions.ts), now
`relay-ap.ovis.sh` in Seoul.

- **The PC chooses.** A PC with no `OVIS_RELAY_URL` measures each relay's `/health` when the relay
  is turned on (the best of two round trips after a first one that opens the connection). A regional
  relay that answers in at most half the global relay's time, with both answering, is saved in
  `relay/region.json` under `OVIS_STATE_DIR` and kept from then on; with none saved, the PC measures
  again at every start, and a measurement that finishes after the relay was turned off is dropped.
  A PC with `OVIS_RELAY_URL` set uses that relay alone, unless it names one of Ovis's regional
  relays: that one is used with no measuring, and beside `relay.ovis.sh`, as below.
- **It stays on both.** The PC keeps its link to `relay.ovis.sh` and opens a second one, with the
  same key and proof, to the regional relay. New pairing QR codes and pairing links without a code
  name the regional relay while its link is online (the global one otherwise), and the relay status
  is the global link's. Signed-in sessions share one limit across both links (and the
  [direct carriers](#direct-on-the-same-network)): eight at once and four per device key.
- **It tells phones paired before.** A phone that offers `relay-hints` is told in `AUTH_OK` the
  relay new offers name, then `relay.ovis.sh`, and saves that list for the PC (and, when it did not
  race, the first as the relay it opens first). This comes inside the encrypted channel from the PC the phone authenticated,
  so the relay cannot change it, and a phone only ever moves between Ovis's own relays: one saved
  with any other relay, and a named relay that is not Ovis's, are left as they are (`hintedRelay`
  and `hintedRelays` in [`packages/protocol/relay-regions.ts`](../packages/protocol/relay-regions.ts)). An older phone or PC offers or takes
  no hints, and nothing changes for it.
- **The client races.** A client (the app in a browser or in the desktop and phone apps, or a PC
  that added this PC through the relay) that knows more than one of Ovis's relays for a PC (the ones
  the PC named last, and only those once it named any; before that, a regional relay with
  `relay.ovis.sh` beside it) opens a socket to each at once,
  and sends each relay's own `{"type":"ping"}` as soon as that relay assigns its socket. It goes on
  through the first relay whose `{"type":"pong"}` comes back, on that same socket, and closes every
  other socket at once, before the Noise handshake begins: the PC is reached through one relay only,
  and a pairing code goes to one relay only. Each closed socket made the PC open a data socket to
  that relay (or take its warm one), which closes with it having carried nothing. The relay that won
  is saved for the PC and raced first next time, and every reconnect races again (`raceRelays` and
  `openRelayChannelWithFallback` in [`packages/mux/relay-channel.ts`](../packages/mux/relay-channel.ts)). So a
  phone in Korea opens a PC that has `relay-ap.ovis.sh` there, and one far from Seoul stays on
  `relay.ovis.sh`. A pairing races once it has the PC's offer; looking a typed code up still goes
  to `relay.ovis.sh`, which then names the relay the PC prefers. With one relay to go to (a PC on
  `relay.ovis.sh` alone, one that named no other, a self-hosted relay) nothing is raced and no ping
  is sent.
- **It races again while connected.** The app pings the PC's relays again when it is shown or the
  network comes back (at most once a minute), and at once when the PC names a relay its connection
  did not race (a PC saved before it named any). When another relay answers in at most half the
  time of the relay it is on (which must answer too) and at least 20 ms sooner, it closes the
  connection once no request is under way and nothing was typed for 3 s, and reconnects racing from
  that relay, which gets 300 ms before the others are opened. A measurement sends nothing to the PC.
- **The client falls back.** When the relay a client went through does not get through to the PC
  (the relay does not answer, or the PC does not answer there), it tries the next relay it raced at
  once (with none raced, `relay.ovis.sh` after a regional relay), and does not race back to the
  first while that connection lasts. A race in which no relay answered is not tried again elsewhere.
  A client never falls back from any other relay, so a self-hosted one is never traded for Ovis's.

- **The app comes from nearby too.** Beside each regional relay a copy of the hosted app is served
  (`app-ap.ovis.sh` beside `relay-ap.ovis.sh`, `REGIONAL_APPS` in the same file). A browser that
  opens a pairing link on `app.ovis.sh` for a regional relay moves to that copy before the app's
  bundle loads (`regionalAppUrl`, run by the page's first script), and pairs there. Only a link
  with a pairing code moves: a phone keeps a PC's key in the address it paired on, so a PC saved on
  `app.ovis.sh` stays there, and a browser's list of PCs is then split between the two addresses
  (each lists the PCs paired on it). The iOS and Android apps stay on `app.ovis.sh`. The page moves
  only once the copy answers with the build `app.ovis.sh` serves, so a copy that is down or a
  release behind is never moved to. Each file of the copy is checked byte for byte against
  `app.ovis.sh` before it is served ([apps/relay/README.md](../apps/relay/README.md#a-regional-copy-of-the-app)),
  but the box still delivers the code that holds the phone's keys: whoever controls it is a trust
  root, as Cloudflare Pages is for `app.ovis.sh`
  ([The hosted app is a trust root](#the-hosted-app-is-a-trust-root)).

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
the relay beside them when none is up within 100 ms (or immediately at 0 ms after the relay won the
previous open for that PC, resetting on direct win, direct probe success, `online` or OS wake); a PC
added through the relay tries the same network, then Tailscale, within 1.5 s, then the relay (below).
While listening on private LAN interfaces, the PC also advertises `_ovis._tcp.local.` over LAN mDNS
([`apps/host/relay/mdns.ts`](../apps/host/relay/mdns.ts)) so other Ovis PCs on the same network can
rediscover its current address when DHCP changes it. The iOS and Android apps open it through their OvisDirect
plugin; a browser stays on the relay.

- **Same channel, same trust.** The listener speaks to a phone what the relay does (`/v1/ws`, an
  `assigned` frame, then the phone's Noise records) and hands the socket to the same session a
  relay data socket gets. The phone runs Noise against the PC key it pinned at pairing and signs in
  with its device key, as over the relay; a host at that address that is not the PC cannot finish
  the handshake, so an address is only a hint where to try. There is no TLS: Noise already proves
  the PC and protects the records. Someone on the network sees the records' sizes and timing.
- **Direct code pairing, no codeless SAS.** A direct carrier accepts both device-key sign-in and
  six-digit code pairing (`PAIR`, with `key-proof-1`) using the `direct` hints carried in the QR
  offer, so pairing on the same Wi-Fi or Tailscale works even if the relay is unreachable. Codeless
  pairing by comparing digits (`pair-sas` / `PAIR_REQUEST`) stays relay-only and is refused on a
  direct carrier (`unsupported_extension` / `auth_failed`).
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
  against one set of limits whichever way they came (relay links and direct carriers together):
  eight at once and four per device key, whose oldest gives way once the new one is used (its first stream): until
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
  none is up within 100 ms it opens the relay too (or at 0 ms simultaneously if the relay won the
  previous open for that PC, cleared once direct wins, a direct probe succeeds, the network comes back
  `online` or the OS wakes) and keeps whichever channel is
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
- **Other PCs too.** A PC added through the relay ([remote-pcs.md](remote-pcs.md#through-the-relay))
  reaches it the same way from its own server: direct carriers first (same network before
  Tailscale), then the relay, probing earlier routes after admission, every 5 minutes at most and
  when its own addresses change or it wakes. It opens the session on the proven carrier before it
  closes the relay one, so the PC never shows as lost.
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
| [`packages/crypto/relay-pair-sas.ts`](../packages/crypto/relay-pair-sas.ts), [`apps/host/relay/pairing-approvals.ts`](../apps/host/relay/pairing-approvals.ts) | pairing by comparing digits: the commitment and digits, and the prompts waiting on the PC |
| [`apps/host/relay/suites.ts`](../apps/host/relay/suites.ts) | the suites the PC accepts, and `OVIS_RELAY_SUITE2` |
| [`packages/crypto/suite-record.ts`](../packages/crypto/suite-record.ts) | the signed suite record |
| [`packages/crypto/resume-keys.ts`](../packages/crypto/resume-keys.ts) | resume secrets, keys and the ratchet |
| [`packages/mux/relay-resume.ts`](../packages/mux/relay-resume.ts) | resume on both ends: the frame buffer, the counts, the parked engine and the phone's attempts |
| [`apps/host/relay/resume.ts`](../apps/host/relay/resume.ts) | the PC's resume table: candidates, the window's deadline and the gate |
| [`apps/web/src/lib/relay/`](../apps/web/src/lib/relay) | the hosted app: channel, device key, transport, file loading and screens |
| [`apps/web/public/sw.js`](../apps/web/public/sw.js) | the service worker; in the hosted app it also answers file addresses through the relay |
| [`scripts/shell-build.ts`](../scripts/shell-build.ts) | the hosted app's build (`bun run build:shell`, into `dist-shell/`) |
