# Changelog

herdr web ui is versioned with [semantic versioning](https://semver.org/). Each release is a
`vX.Y.Z` Git tag with a GitHub release. Installs update only to releases; commits on `main`
between releases do not reach them. Remote-PC runtime bundles are versioned separately as
`remote-vN` releases.

## [Unreleased]

## [0.6.0] - 2027-01-01

### Added
- Agents can request an accessibility tree with browser.read, hover over an element and choose an option in a dropdown using a short page reference.
  ([#8839](https://github.com/ovis-sh/ovis/pull/8839))
- An agent can attach a file to a web page by itself, as your CV to an application, with `browser.give_files`. It
  works in the browser of Ovis and in your own Chrome, where the files may have 32 MB together. You see the names of the
  files over the page. Keys, `.env` files and Ovis's own records are never given.
  ([#8812](https://github.com/ovis-sh/ovis/pull/8812))
- Answer **Yes, always** when an agent asks for your own browser, and no agent asks for that one again.
  **Ask me before a chat uses it** in **Settings → Browser** has them ask again.
  ([#8878](https://github.com/ovis-sh/ovis/pull/8878))
- An agent that uses a web page can hand it over to you and say why, for what is yours to do there: a sign-in or
  a code, or the last press if you keep that for yourself. Until you give the page back, the
  agent sees nothing of it, and its pane waits for you as with a question: in the list, in its count and in the
  alerts on your devices. `ovis sdk guide browser` tells agents to do so. It is a rule they are told, not a lock.
  ([#8250](https://github.com/ovis-sh/ovis/pull/8250))
- On a PC without a system Chrome, Ovis can download and keep the official Chrome for Testing Stable build in its state directory, then use it for agent browser pages. Set `OVIS_MANAGED_CHROME=0` to disable this fallback.
  ([#8820](https://github.com/ovis-sh/ovis/pull/8820))
- Connect the Ovis extension from Settings → Browser in desktop Chrome on Windows, macOS and Linux. Ovis retries a briefly interrupted connection while the tab is still in its group. Pressing Cancel ends the connection to those tabs.
  ([#8839](https://github.com/ovis-sh/ovis/pull/8839))
- An agent can work in your own Aside on a Mac as it does in your own Chrome, with the sites you are signed in to. Connect it
  under **Browser → My browsers** in the settings of the new Ovis screens, beside a Chrome or without one, and tell an agent to do
  something “in my Aside”. Aside takes the same extension from Chrome's store.
  ([#8816](https://github.com/ovis-sh/ovis/pull/8816))
- An agent can work in your own Chrome, with the sites you are signed in to: on the PC where your agents run, or on another
  one that it reaches over SSH, each a Mac or with Linux. In the new Ovis screens, connect it once under
  **Browser → My browsers** in the settings: Chrome asks you to add Microsoft's Playwright Extension and to press “Allow”.
  Then tell an agent to do something “in my Chrome”. Ovis asks you first: once for each conversation, or once for each turn
  where it cannot tell an agent's conversations apart, and once more after Ovis was started again. You can take that back or
  disconnect at any time. An agent gets only the tabs that Ovis opened for it, in a window of their own: no other tab, no
  cookies, no files, and nothing on your PCs or in your networks.
  ([#8662](https://github.com/ovis-sh/ovis/pull/8662))
- In the new Ovis screens, a line over a web page that you have in the browser of a PC says where a file went that
  the page saved: into that PC's folder for downloads, under its own name, or beside the one that has that name
  already. Nothing opens or runs it. Until somebody does something there again a page may save ten files, each of 2 GB
  at most, and the line says so when there was one more, or a window too many. An agent that opens the address of a
  file hears that it is one (`browser_leads_to_file`). Before this, a file was saved there without a word, and in an
  empty profile not at all.
  ([#8382](https://github.com/ovis-sh/ovis/pull/8382))
- In the new Ovis screens, a web page that you have in the browser of a PC can ask you for a file, as a form
  for a CV does. You pick it on the device you are at, or find it on that PC. What comes from your device is
  deleted from the PC again once the page is done with it. An agent hears that one is wanted, too. Before this, nothing showed when such a field was pressed.
  ([#8382](https://github.com/ovis-sh/ovis/pull/8382))
- A web page in the browser of a PC can ask something in a dialog: with an `alert`, a `confirm` or a `prompt`,
  or whether it may be left with something written in it. The dialog shows over the page, in the page's own
  words and under the name of its site, and whoever has the page answers it. An agent hears of it with the
  call that it opened on, and answers with `browser.answer_dialog`. A tool such as Playwright hears of it as in
  any Chrome, also of one that a new window opens at once. Before this, such a page stood still for good, and
  what an agent did there failed after half a minute.
  ([#8290](https://github.com/ovis-sh/ovis/pull/8290))
- In the new Ovis screens, a list of a web page that you have in the browser of a PC opens where its field is,
  and so do a date, a time and a colour. You choose with the mouse or with the keys, and the page goes on as if
  it had shown them itself. Before this, nothing showed when one was pressed.
  ([#8290](https://github.com/ovis-sh/ovis/pull/8290))
- A web page that an agent or you use in the browser of a PC can open windows, as one does for "Sign in with
  Google". The newest shows in place of the page, under its own address, until it closes or you close it. Before
  this, the page itself went to where the window was to go, and never heard that you had signed in. An agent
  reads and uses the window in front, and closes it with `browser.close_window`. A tool such as Playwright gets
  each as a popup.
  ([#8262](https://github.com/ovis-sh/ovis/pull/8262))
- An agent can choose from a drop-down list of a web page with `browser.select`, by the option's value, label or
  index. It works in the browser of Ovis and in your own Chrome or Aside, also on a Mac, where the list could not be
  used by keys. `browser.read` tells an agent which options each list has.
  ([#8852](https://github.com/ovis-sh/ovis/pull/8852))
- The web pages beside a pane stand side by side as the tabs of a browser: **+** opens one more, and a page or a window that
  a page opened is one press away and closes by itself. Those of an agent stand there too, with a sign that says so.
  ([#8801](https://github.com/ovis-sh/ovis/pull/8801))
- Run `ovis browser status` to see which browser Ovis will use and check Linux dependencies. Use `ovis browser install`, `update` and `remove` to manage Chrome for Testing separately from your own browser and profile.
  ([#8839](https://github.com/ovis-sh/ovis/pull/8839))
- An agent can replace what a text field of a web page has already, such as a saved draft, with `clear: true`
  on `browser.type`. Until now its text could only be added to it. Where the text cannot be replaced, the
  agent is told so and the form is not sent. It works in your own Chrome or Aside too, once the extension there is as new as this Ovis.
  ([#8864](https://github.com/ovis-sh/ovis/pull/8864))
- Agents wait for a web page by themselves. A press waits until its button is there, can be seen, is free and is not
  disabled, and then until the page that it leads to has come. After a form was sent, an agent no longer reads the page
  before it and sends the form twice.
  ([#8874](https://github.com/ovis-sh/ovis/pull/8874))
- `browser.wait` waits for words, an element or an address, or until one is gone. `browser.collect` gathers a long list,
  such as posts or search results, with one call and scrolls by itself.
  ([#8874](https://github.com/ovis-sh/ovis/pull/8874))
- Agents read and use what stands in frames, as a form for a card or a list of jobs of another site, and in shadow
  roots. They are told what stands in each field by now, but for passwords, codes and cards.
  ([#8874](https://github.com/ovis-sh/ovis/pull/8874))
- An agent is told when a page asks whether somebody is a person, as with reCAPTCHA, and hands it over to you.
  ([#8874](https://github.com/ovis-sh/ovis/pull/8874))
- `browser.press` takes other keys that are held, as `Shift+Tab` or `ControlOrMeta+a`.
  ([#8874](https://github.com/ovis-sh/ovis/pull/8874))
- On Linux, `OVIS_BROWSER_WINDOW=1` runs the browser that agents use with windows, on a virtual screen
  that nobody sees (Xvfb, which has to be installed): sites that refuse a headless browser open there
  too. It is off by default, and Ovis hides nothing of what drives the page.
  ([#8929](https://github.com/ovis-sh/ovis/pull/8929))
- New screens: a link in a chat has the sign of its site where Ovis has one, such as GitHub, YouTube or
  Wikipedia. The signs are part of the app, so nothing is asked of any server for them; other sites keep the
  globe.
  ([#8425](https://github.com/ovis-sh/ovis/pull/8425))
- New screens: a footnote in an answer is a small number that leads to its source and back.
  ([#8425](https://github.com/ovis-sh/ovis/pull/8425))
- New screens: where a link leads is shown while the mouse rests on it or the keyboard is at it.
  ([#8425](https://github.com/ovis-sh/ovis/pull/8425))
- The desktop app sets Ovis up without a terminal: download it for Mac, Windows or Linux, open it and choose
  **This computer**. The Ovis it puts there is the same as one from the install command, and starts again
  when you sign in.
  ([#8934](https://github.com/ovis-sh/ovis/pull/8934))
- A sheep in the tray, or in the menu bar of a Mac, tells how many agents wait for you. Click it to read the
  whole question and answer it without opening the window.
  ([#8934](https://github.com/ovis-sh/ovis/pull/8934))
- A file keeps the colours of its code while it is edited, on a computer and on a phone. A file whose
  language is not known, or of more than 256 KB, stays plain.
  ([#7573](https://github.com/ovis-sh/ovis/pull/7573))
- A picture beside a pane has **View larger** next to **Copy image**: it opens over the whole window,
  as a picture in a chat does, and goes on to the pictures in the other tabs.
  ([#8828](https://github.com/ovis-sh/ovis/pull/8828))
- Two fingers that go to the side on a trackpad lead to the file in the next tab, and to the next
  picture where one is shown over the whole window, in a chat too.
  ([#8828](https://github.com/ovis-sh/ovis/pull/8828))
- A tab beside a pane that shows an HTML page remembers that you pressed **Run scripts** for that
  file, in this browser. **Stop scripts** beside **Page** and **Source** forgets it. In a popup, each
  opening still asks.
  ([#7519](https://github.com/ovis-sh/ovis/pull/7519))
- **Settings → Usage → Go on after a usage limit**: an agent whose turn a usage limit ended is told to
  continue two minutes after it resets, once, with no page open. It is off until you turn it on, for
  all devices. The chat says when, with **Cancel**, and a limit that lasts longer than a day stays
  yours to decide. Until now each one needed a press on **Go on when it resets**.
  ([#8876](https://github.com/ovis-sh/ovis/pull/8876))
- The PC no longer falls asleep in the middle of an agent's work: while one works, or somebody uses
  Ovis on a device, and for a minute after, it stays awake on Linux, macOS and Windows. The screen
  still turns off. On battery it sleeps as before unless you turn on **Also on battery**, which holds
  down to 20%. **Settings → PCs & devices → More** turns it off and says how it stands. The desktop
  app did this until it was taken out; now the PC itself does, however Ovis was installed.
  ([#8875](https://github.com/ovis-sh/ovis/pull/8875))
- Code in Rust, Java, Kotlin, Swift, C#, Ruby, Lua, Dart, Elixir, PowerShell, Protocol Buffers,
  GraphQL, Scala, Groovy, Objective-C, Perl, R, Haskell, F#, Julia, Makefiles and properties files is
  coloured in Chat, in files and in changes.
  ([#7554](https://github.com/ovis-sh/ovis/pull/7554))
- The new screens can delete your Ovis account and sign every device out of it, in the settings under
  Account, and on the first page of app.ovis.sh and the phone apps, where no PC has to be on for it.
  ([#8636](https://github.com/ovis-sh/ovis/pull/8636))
- The new settings sign you in to your Ovis account and out again, list its PCs and devices, remove
  one, and add the PC you are at.
  ([#8426](https://github.com/ovis-sh/ovis/pull/8426))
- The new screens in the phone apps say "Update the app", with the way to the store, where a PC takes no
  app that old, and a page of app.ovis.sh that is older than a PC loads itself anew once.
  ([#8572](https://github.com/ovis-sh/ovis/pull/8572))
- The new screens have a first page of their own for app.ovis.sh and the phone apps: sign in, scan or
  paste the link of a PC, or open one by its address.
  ([#8439](https://github.com/ovis-sh/ovis/pull/8439))
- On the first page of app.ovis.sh and the phone apps you can take a PC off this device, also one that
  is gone for good.
  ([#8649](https://github.com/ovis-sh/ovis/pull/8649))
- The account's page of the new screens lists the ways to sign in to your Ovis account and what changed
  of them, and removes one. On app.ovis.sh and in the phone apps you can add another one there.
  ([#8653](https://github.com/ovis-sh/ovis/pull/8653))
- The new screens ask themselves whether a PC may join your account, and whether a device that was
  removed may come back over Tailscale: a card over whatever is open says who asks and from where, as
  far as that is known, and an alert on the phone leads to it.
  ([#8424](https://github.com/ovis-sh/ovis/pull/8424))
- Settings → Chat has a choice for the + at the end of the tabs, for each device: it opens a terminal as before,
  opens the form to choose an agent, or starts the agent you started last on this device at once, as your
  settings say. Where that agent is not on the PC, the form opens. The New tab shortcut still opens a terminal.
  ([#8897](https://github.com/ovis-sh/ovis/pull/8897))
- On a web page beside a chat you see what the agent does there: its pointer goes to what it presses, says what it does
  where nothing is written, and what it presses lifts for a moment. Nothing is drawn while you have the page.
  How much of it you see is set for each device in Settings, Appearance: full, quiet or off.
  ([#8492](https://github.com/ovis-sh/ovis/pull/8492))
- The new screens show the recap that Claude Code or Codex writes for whoever comes back after a while as a card at
  the end of the chat, whole and not cut to one line. The goal that Codex or OmO works toward stands with its plan and
  background tasks at the message box.
  ([#8457](https://github.com/ovis-sh/ovis/pull/8457))
- A background task in the new screens says what kind of work it is, and a helper also its model and how many tokens
  it holds. The same list says for how long the agent has worked in this conversation and how large its transcript is.
  ([#8457](https://github.com/ovis-sh/ovis/pull/8457))
- Earlier sessions in the new screens can be narrowed to one agent.
  ([#8457](https://github.com/ovis-sh/ovis/pull/8457))
- A question an agent asks can be answered in the new screens by typing the name of an option, such as `sqlite`.
  ([#8457](https://github.com/ovis-sh/ovis/pull/8457))
- With "Show delegated tasks" on, the new screens list the tasks agents handed to each other, lead to the other pane
  and cancel a task that this one gave away.
  ([#8457](https://github.com/ovis-sh/ovis/pull/8457))
- The new screens read conversations of OpenCode 1.x, and answer the questions of Pi's `questionnaire` extension on a
  card.
  ([#8457](https://github.com/ovis-sh/ovis/pull/8457))
- The line for a compacted conversation in the new screens says again how many tokens it took before and after, where
  the agent's record has both numbers.
  ([#8457](https://github.com/ovis-sh/ovis/pull/8457))
- In the new screens, a chat that is not at its end has a second round button, which leads to the last
  message you sent, so that a long answer can be read from where it starts.
  ([#8369](https://github.com/ovis-sh/ovis/pull/8369))
- In the new screens a chat says when it is behind its PC, and for how long: after five seconds in
  which something new did not arrive.
  ([#8369](https://github.com/ovis-sh/ovis/pull/8369))
- Collie: what it did stands in its chat as a card, by what it was for and counted below, and what it noted in its memory as another one that opens the lines. The button for earlier conversations is always there.
  ([#8679](https://github.com/ovis-sh/ovis/pull/8679))
- In the new screens a tab with one pane can be drawn onto a workspace of the list, and goes there.
  ([#8441](https://github.com/ovis-sh/ovis/pull/8441))
- An agent of the list can be drawn over the pane and opens beside it, up to three of them, also from
  another workspace or PC. **Open beside** in its menu does the same. In herdr every pane stays where
  it is.
  ([#8441](https://github.com/ovis-sh/ovis/pull/8441))
- Agents of the list are picked with Ctrl or Cmd and with Shift, and closed together after one
  question that names them. Escape, a plain click or work in a pane lets go of them.
  ([#8441](https://github.com/ovis-sh/ovis/pull/8441))
- **Alt+Enter** holds a message in the chat of the new screens until you press **Send** there. It can
  also be edited or discarded, and is still held after a reload.
  ([#8441](https://github.com/ovis-sh/ovis/pull/8441))
- A tab that is not open has its close button under the mouse too, and gets no wider by it.
  ([#8441](https://github.com/ovis-sh/ovis/pull/8441))
- In the new screens on a PC you can draw a pane by its head to any side of another pane, onto a tab, between two tabs
  or onto a workspace of the list, and a tab onto the screen. It really moves there, on all your devices, and says so
  before you let go; what runs in it goes on, in the folder it works in. **Undo** takes it back.
  ([#8739](https://github.com/ovis-sh/ovis/pull/8739))
- In the new screens a link to a file in a tab of its own (`?read=`) opens the file in a page of its
  own, with the way back to the terminal whose folder it is in.
  ([#8519](https://github.com/ovis-sh/ovis/pull/8519))
- In the new screens a Markdown file with several headings has a list of its contents, and a press
  goes to the heading.
  ([#8435](https://github.com/ovis-sh/ovis/pull/8435))
- In the new screens a picture that is open as a file can be copied with one press.
  ([#8435](https://github.com/ovis-sh/ovis/pull/8435))
- In the new screens files and folders of another PC that herdr-core reaches can be opened. The Ovis
  that runs on that PC decides what may be read there; where none runs, the page says so.
  ([#8498](https://github.com/ovis-sh/ovis/pull/8498))
- Settings, Terminal, "herdr window" has "Follow its focus" again: the pane you select in herdr's own window shows in Ovis
  too, unless you are typing here or have something open.
  ([#8514](https://github.com/ovis-sh/ovis/pull/8514))
- In the new screens an agent, a worktree, a workspace or a tab that you drag onto the screen is shown at the side
  where you let go of it: left or right of the open tab, above or below it, or at a side of another one that is shown.
  A light says before where that is. In the middle of one that is shown it takes that one's place, and the arrow in
  its title leads back.
  ([#8695](https://github.com/ovis-sh/ovis/pull/8695))
- What is shown there goes to another side by its title, and the lines between are drawn aside. **Take away** ends
  nothing: on its PC it stayed where it was.
  ([#8695](https://github.com/ovis-sh/ovis/pull/8695))
- On a tablet a finger that rests on a name of the list takes it to the screen as well.
  ([#8695](https://github.com/ovis-sh/ovis/pull/8695))
- New work in the new screens can begin at the address of a repository, an issue or a pull request:
  what is there and where it is cloned to is said first, and a pull request opens in a worktree.
  ([#8379](https://github.com/ovis-sh/ovis/pull/8379))
- In the new screens an account can be added through the hub again, under **Settings → Usage → Add account**.
  ([#8453](https://github.com/ovis-sh/ovis/pull/8453))
- The new screens speak Japanese and Simplified Chinese: every screen, notice and alert, and why a PC refused
  something. Choose the language in **Settings → Appearance**, or leave it on System to follow the device.
  ([#8395](https://github.com/ovis-sh/ovis/pull/8395))
- In the new screens the row of an agent says how far it is with its plan, as in "1/3".
  ([#8332](https://github.com/ovis-sh/ovis/pull/8332))
- In the new screens on a PC, "…" comes to a workspace, an agent and a PC in the list under the
  mouse, and opens what a right click does.
  ([#8332](https://github.com/ovis-sh/ovis/pull/8332))
- The search in a terminal has a button that empties the field, and marks the field one types in.
  ([#8332](https://github.com/ovis-sh/ovis/pull/8332))
- In the new screens "Show the sidebar on hover" is in the settings again (Appearance, More), off as before: while the list is
  folded away, the mouse brings it over the pane by resting on its button.
  ([#8625](https://github.com/ovis-sh/ovis/pull/8625))
- In the new screens agents on other PCs can be locked too, where Ovis is as new there. The lock belongs
  to the PC on which the agent runs: it holds for everybody who opens that PC, directly or through
  another one, goes along when the agent is moved, and ends with its terminal,
  also where herdr or the PC starts anew. The earlier screens and the SDK close no such agent either.
  What the earlier screens had locked on this PC is taken over once: a lock that is made there from now
  on is not known to the new ones, nor is one that they had on an agent of another PC.
  ([#8509](https://github.com/ovis-sh/ovis/pull/8509))
- Everything that is open on herdr is moved to herdr-core in the settings of the new screens: what becomes of
  each pane is shown first, agents that begin anew want a yes, and what still works is waited for or ended by
  name. They no longer lead to the earlier settings for it.
  ([#8569](https://github.com/ovis-sh/ovis/pull/8569))
- In the new screens, **Settings → Experimental → OMP: side conversations chip** lists at an OMP pane's
  message box again what its session was asked with `/btw`, with the answers. A device that had it on keeps it.
  ([#8692](https://github.com/ovis-sh/ovis/pull/8692))
- On a phone, you can look at the web page an agent is working on, move it with a finger and make it larger with two. A
  swipe to the right over the whole page leads back to the chat. The page keeps its size.
  ([#8584](https://github.com/ovis-sh/ovis/pull/8584))
- On a phone, you can take over the web page an agent is working on, and give it back: a tap presses, a finger scrolls,
  two make the page larger, and a button brings the keyboard.
  ([#8584](https://github.com/ovis-sh/ovis/pull/8584))
- In the new screens, the menu of a PC in the list moves it up or down. The order made in the earlier
  screens holds, and a new PC comes last.
  ([#8619](https://github.com/ovis-sh/ovis/pull/8619))
- The window of a pull request has its open review threads, sends a comment or the log of a failed check into the message box of its agent, and merges after a question of its own.
  ([#8632](https://github.com/ovis-sh/ovis/pull/8632))
- In the new screens a press on the mark of a pull request opens it there: its state, branches,
  author and checks, what failed first with the end of its log, and a way to its worktree and to
  GitHub. "Pull requests" in the menu of a pane lists all that are open on the PC, by what needs you.
  ([#8373](https://github.com/ovis-sh/ovis/pull/8373))
- The new screens install Ovis as an app where the browser offers that: in Settings, PCs & devices, and in
  the note that a phone shows about it.
  ([#8504](https://github.com/ovis-sh/ovis/pull/8504))
- The accounts of the usage are put in order and hidden in the settings of the new screens. What was set in
  the earlier ones holds.
  ([#8504](https://github.com/ovis-sh/ovis/pull/8504))
- In the new screens an open pull request that has no worktree on the PC has "Start in worktree",
  which opens new work with its address filled in.
  ([#8386](https://github.com/ovis-sh/ovis/pull/8386))
- In the new screens a tab is pinned and unpinned in its menu, as before: it stands first and
  small, on every device, and "Close other tabs" leaves it alone.
  ([#8316](https://github.com/ovis-sh/ovis/pull/8316))
- A PC in the list whose Ovis is too old for the new screens now updates by itself when you open the list, and opens once it
  is back, whether it was added by its address or is reached through your account or a pairing. It is only updated
  to a release that can be opened here, and never by a device that only watches. After a failed update,
  **Update Ovis** tries again.
  ([#8829](https://github.com/ovis-sh/ovis/pull/8829))
- Tell an agent to go on with the page that you have open in your own Chrome. It finds that among your open tabs and
  works in a copy, with what you have typed there and your sign-in, while your own tab stays as it is. This needs
  Chrome to be connected by Ovis's own extension.
  ([#8880](https://github.com/ovis-sh/ovis/pull/8880))
- The switch beside each of your browsers under **Browser → My browsers** in the settings keeps agents out for a while, and
  lets them in again. The browser stays connected, open pages stay open, and you can use it yourself meanwhile. **Disconnect**
  has its own button.
  ([#8871](https://github.com/ovis-sh/ovis/pull/8871))
- **Add PC** also reaches another Linux or macOS PC with this PC's own **SSH**: no code, no open port
  and no Tailscale. It lists the PCs in your SSH config, installs Ovis there if you ask for it, and
  shows what to run where a key or a host key is missing.
  ([#8813](https://github.com/ovis-sh/ovis/pull/8813))
- A picture in a file box is made larger and smaller there, with buttons, the wheel or two fingers, and fits again with one press.
  ([#8776](https://github.com/ovis-sh/ovis/pull/8776))
- `ovis sdk follow TASK_ID...` is one command that waits for the tasks an agent handed out. It returns when one
  of them reports, ends, dies or shows a new prompt, or when Ovis restarted, and says what to do next. Run again
  after it was cut off, it misses nothing. The `ovis-workspace` skill and `ovis sdk guide orchestration` name it
  as the way to wait.
  ([#7548](https://github.com/ovis-sh/ovis/pull/7548))
- The list of PCs at the foot of the sidebar shows every PC the phone app has saved, whether it opens over
  the Ovis relay, Tailscale or another address, and a tap switches to it. **Your PCs** there opens the page
  with all of them, now also in a browser. That page lists the PCs with an address of their own too: in the
  app those it has saved, in a browser those opened from that page. (by @mdobro)
  ([#8856](https://github.com/ovis-sh/ovis/pull/8856))
- The new screens show text that was never sent: what stood in a box when your terminals were restarted, a message to a
  PC that is no longer in the list, and what the earlier screens could not send. Open **Recover unsent text** in a pane's
  menu, or press it where a line tells you about such text. Each one goes into the message box, to the clipboard or
  away, and none is sent by itself. Until now this was only in the earlier screens.
  ([#8497](https://github.com/ovis-sh/ovis/pull/8497))
- A new worktree made without a first message is no longer listed as `worktree-clear-valley-41ab`: once
  you chat with its agent, it takes the name of that conversation, as the agent's tab does. Its branch,
  its folder and names of your own stay. **Settings → Appearance → Name worktrees after their
  conversation** turns this off.
  ([#8841](https://github.com/ovis-sh/ovis/pull/8841))

### Changed
- Adding a PC by its address needs no pairing code when both PCs are signed in to Tailscale as you: leave
  the code empty. A PC that does not let this one in by its Tailscale login, or runs an older Ovis, still
  asks for its code.
  ([#8792](https://github.com/ovis-sh/ovis/pull/8792))
- An alert no longer shows a secret on a locked phone: a key of a well-known service, an
  `Authorization` line, the value of `--token` or `password=`, a password in an address, a private key
  or a card number stands as `•••` in its title and text. An alert that leaves something out has no
  Allow and Deny buttons, as it does not show all that you would allow; a tap opens the pane.
  ([#8877](https://github.com/ovis-sh/ovis/pull/8877))
- Alerts held back while you use Ovis go to your phone about 10 seconds after you leave, instead of at the end of the
  five minutes. A window counts as in use only after a key, a pointer move or a touch in the last two minutes, so one
  left open on the PC no longer keeps your phone quiet.
  ([#7585](https://github.com/ovis-sh/ovis/pull/7585))
- A finish no longer rings your phone once you opened its pane in Ovis, or used the window that shows it.
  ([#7585](https://github.com/ovis-sh/ovis/pull/7585))
- For a browser that was off for a while, the push service keeps only the last alert of a pane, for up to four panes. The
  phone app still gets each one.
  ([#7585](https://github.com/ovis-sh/ovis/pull/7585))
- The push service drops a finish that a device did not get within an hour.
  ([#7585](https://github.com/ovis-sh/ovis/pull/7585))
- An agent that you tell to pay, apply, post or delete on a web page does that to the end. To do
  the last press yourself, turn on **I press the last button myself** in **Settings → Browser**.
  ([#8878](https://github.com/ovis-sh/ovis/pull/8878))
- An agent may ask for your own browser by itself where a task needs your sign-ins.
  ([#8878](https://github.com/ovis-sh/ovis/pull/8878))
- When an agent asks you to do something on its web page, the button that gives the page back now says what it
  does: **Hand it to Claude Code**, with the name of your agent, instead of **Done**.
  ([#8941](https://github.com/ovis-sh/ovis/pull/8941))
- The built-in browser reduces the size of moving pictures when all active viewers are falling behind. It restores sharpness as they catch up and keeps the settled picture in WebP.
  ([#8839](https://github.com/ovis-sh/ovis/pull/8839))
- The settings of the new Ovis screens have a page **Browser**, with **My browsers**, **I press the last button myself** (it stood under
  Permissions) and **Agents on a web page** (it stood under Appearance).
  ([#8662](https://github.com/ovis-sh/ovis/pull/8662))
- An agent that opens a web page which another agent uses gets a page of its own, and is no longer told that the page is taken.
  ([#8662](https://github.com/ovis-sh/ovis/pull/8662))
- Where eight web pages are open on a PC, one more takes the place of the one that nobody has used for the longest time, ten
  minutes at least. Until now it was refused until somebody closed one.
  ([#8662](https://github.com/ovis-sh/ovis/pull/8662))
- While you use a page that an agent drives in the browser panel, the agent can no longer read it, take
  a screenshot of it or follow it with a tool such as Playwright, so it does not see a password or a code
  as you type it. Until now the agent was only kept from clicking, typing and running scripts. Nor can it
  end its control or close the panel under you. Once the page is the agent's again, its tool connects anew,
  and the agent can read what you left on the page.
  ([#8235](https://github.com/ovis-sh/ovis/pull/8235))
- An agent that clicks a point of a page (`browser.click` with `x` and `y`) is told to take a new screenshot
  when the page has another size than its last one had.
  ([#8244](https://github.com/ovis-sh/ovis/pull/8244))
- A web page in the browser of a PC is closed once nobody has used it for three hours, and takes no more memory and
  processor there. It stays for as long as you have it, it waits for you, a window shows it, its agent works or a file
  of it is on its way. Its panel stays too, and the agent opens the page there again when it needs it.
  ([#8382](https://github.com/ovis-sh/ovis/pull/8382))
- What you type above a web page and is no address is searched for: with Google in your own Chrome, and with DuckDuckGo in the
  Ovis browser, as Google takes that one for a robot. Before this, Ovis said that it was no address.
  ([#8801](https://github.com/ovis-sh/ovis/pull/8801))
- Over a web page stand two rows and no more: its tabs, and its address. The agent's own sign at the end of the first hands it the
  page, and **Take over** stands beside the address. What the agent asks you to do there hangs from that sign, until you go on in
  the page: then a dot on the sign says that it still waits.
  ([#8801](https://github.com/ovis-sh/ovis/pull/8801))
- The box of a web page has no **Keep it here** any more. Files have it as before.
  ([#8801](https://github.com/ovis-sh/ovis/pull/8801))
- `browser.read` tells each control in one line instead of twice, which is most of what an agent reads of a page.
  With `visible` it tells what is in view alone. Add `elements` for each control as an object with its selector.
  ([#8874](https://github.com/ovis-sh/ovis/pull/8874))
- A web page that never finishes loading is of use after ten seconds, and no longer fails after thirty.
  ([#8874](https://github.com/ovis-sh/ovis/pull/8874))
- Browser pages keep their image bytes in binary form while a frame moves through Ovis, and use WebP for the settled catch-up picture. This reduces intermediate allocations and keeps the final picture sharper at a smaller size.
  ([#8807](https://github.com/ovis-sh/ovis/pull/8807))
- Pull requests can be merged through a merge coordinator of your own, where the server is told of one
  (`MERGE_REQUEST_REPOS`): agents can follow a merge that waits there. Without one they go to GitHub directly, as before.
  ([#8737](https://github.com/ovis-sh/ovis/pull/8737))
- Chat folds what an agent did and said on the way into one line as soon as it is done, and no longer only with your
  next message. If you are reading further up, or have opened a step or marked text there, it stays open,
  and so does a turn that you stop.
  ([#8775](https://github.com/ovis-sh/ovis/pull/8775))
- The lines of commands in a chat stand closer together on a computer. On a touch screen they stay as high as a finger needs.
  ([#8775](https://github.com/ovis-sh/ovis/pull/8775))
- New screens: links with a sign before them are underlined only under the mouse and the keyboard, a mail
  address has no globe any more, and a right click on a link offers only what is of the link.
  ([#8425](https://github.com/ovis-sh/ovis/pull/8425))
- For SDK callers: a send that names no target, to a Claude Code that has only just started and has no conversation yet,
  fails with `agent_not_ready` instead of `pending_target_changed`. Nothing is typed; wait a moment and send it again.
  ([#7492](https://github.com/ovis-sh/ovis/pull/7492))
- An agent that gives work to Codex hears at once when this Ovis cannot hand it over (on Herdr, on
  Windows, or on herdr-core without `OVIS_CODEX_SHELL=1`), and no tab opens. Before, a Codex tab
  opened that could never get its task.
  ([#7667](https://github.com/ovis-sh/ovis/pull/7667))
- Settings → PCs & devices begins with this PC: its relay switch, its Tailscale address with a copy
  button and its account stand under its name. The devices that reach it and the other PCs it reaches
  are two lists of their own, and what is done with each is in its **⋯** menu.
  ([#8815](https://github.com/ovis-sh/ovis/pull/8815))
- One **Connect** button replaces Add a connection and Connect your phone. It shows a QR code at once
  where one can be made, with the six digits it carries, and **Route** switches between the relay and
  Tailscale. **Add PC** also lists the PCs of your own Tailscale login, each added by one press.
  ([#8815](https://github.com/ovis-sh/ovis/pull/8815))
- Turning the relay on in Settings asks first where that closes the PC to browsers that are not paired.
  ([#8815](https://github.com/ovis-sh/ovis/pull/8815))
- The first page of the phone apps and of app.ovis.sh is shorter: **Scan QR**, the sign-ins, and
  **Address · Link**. With PCs, it is a list with **Add PC** under it, and **Forget** is in the **⋯** menu.
  ([#8815](https://github.com/ovis-sh/ovis/pull/8815))
- The anonymous usage counts now say what is used of Ovis and what is not, so that what nobody needs can go: how
  often nearly every button, menu entry, field and shortcut is used and which of them were there to be seen, for phones
  and computers apart; which settings people change, and whether they keep them; and what agents and programs do
  without the app open, such as SDK and MCP calls and tasks between agents. Each is a fixed name with a range, such as
  3-9 times a day: never what you typed, a name, a path, an address or a time, and nothing of another PC's panes. Ovis
  says so again before any of it is counted. The whole message is under **Settings → About → Send anonymous usage counts →
  What is sent**, and the same switch, `OVIS_TELEMETRY=0` and `DO_NOT_TRACK=1` turn it off.
  ([#7716](https://github.com/ovis-sh/ovis/pull/7716))
- The desktop app is now a window for the one Ovis of your computer, and no longer runs one of its own. If
  Ovis is installed already, the app opens that one as it is, so the app, the browser and your phone show the
  same. Agents and your phone go on when you quit the app.
  ([#8934](https://github.com/ovis-sh/ovis/pull/8934))
- If you have the app of 0.5, it updates itself into the new one and keeps your sign-in, paired phones,
  settings and open terminals.
  ([#8934](https://github.com/ovis-sh/ovis/pull/8934))
- A turn that stops on an error now alerts by default on each device. If you had turned **Stopped on an error** off, it
  stays off. Settings now names every agent that reports errors: Claude Code, Codex, OmO and Letta.
  ([#7586](https://github.com/ovis-sh/ovis/pull/7586))
- The tabs of the open files and the title of the file are one row now, which looks like the tabs of
  the workspace. A long name is cut in its middle, tabs without room are in a list, and the size and
  the path of a file are in its **More** menu.
  ([#8814](https://github.com/ovis-sh/ovis/pull/8814))
- A file is kept in a box of its own with **Show on its own below** in its **More** menu, in place of
  the pin in its header. **Close all** in the same menu closes all tabs of files.
  ([#8814](https://github.com/ovis-sh/ovis/pull/8814))
- Pictures, PDFs, videos, sounds and every other file open as tabs beside the pane, as text does.
  A video or sound pauses when its tab goes behind another.
  ([#7519](https://github.com/ovis-sh/ovis/pull/7519))
- Devin CLI, Gajae Code (`gjc`), Kimi Code, Muse Code and Gemini CLI work in the new screens: their Chat from the
  agent's own record, cards for approvals and questions, the message box with its queue and stop, `/` commands, earlier
  conversations, and their rows in **Settings → Agents**. The plan limits of Devin and Kimi are in **Settings → Usage**.
  ([#8834](https://github.com/ovis-sh/ovis/pull/8834))
- Gajae Code needs no extension of Ovis any more: its own files tell which conversation a pane holds.
  ([#8834](https://github.com/ovis-sh/ovis/pull/8834))
- Gemini CLI, which tells neither herdr nor herdr-core what it does, has its status and alerts from the title it gives
  its terminal. If you turned that title off in its settings, its status stays unknown.
  ([#8834](https://github.com/ovis-sh/ovis/pull/8834))
- The collapsed desktop sidebar strip now groups panes by project (each workspace with its
  worktrees, pinned projects first) with the project's colour tag and name.
  ([#8794](https://github.com/ovis-sh/ovis/pull/8794))
- When a typed answer to an agent's question could not be confirmed, Chat now says for every agent, not
  only for Codex, that a draft may be left in the agent's input.
  ([#7575](https://github.com/ovis-sh/ovis/pull/7575))
- A PC too old to check that an agent is running now says "Update this PC to send this message." for a
  plain message, which it had called a comment on a reply.
  ([#7575](https://github.com/ovis-sh/ovis/pull/7575))
- On a phone the terminal's letters are 13px unless you chose a size, as on a desktop. They were 12px. A size you
  set in Settings or with two fingers stays.
  ([#8945](https://github.com/ovis-sh/ovis/pull/8945))
- The settings page **Browser** shows side by side what Ovis's own browser and yours are each good for, and whether yours is
  connected.
  ([#8868](https://github.com/ovis-sh/ovis/pull/8868))
- To connect your browser you see the choice and the steps first; the long explanations are folded.
  ([#8868](https://github.com/ovis-sh/ovis/pull/8868))
- Ovis 0.6 opens the new screens on a PC at the same address, including from bookmarks and alerts.
  Addresses that begin with `/next` lead to the same place. The earlier screens are
  gone, and a saved link to one of them opens the same thing in the new ones.
  ([#8389](https://github.com/ovis-sh/ovis/pull/8389))
- Message drafts, terminal input lines and alerts carry over at the same address. If the new
  screens lack your built-in theme they show Codex and keep the original choice.
  ([#8389](https://github.com/ovis-sh/ovis/pull/8389))
- The new screens pair a device and take the access token themselves. A QR code or a bookmark with a
  token opens the page it names, and a device that was signed out stays on its page until it is let in
  again, where the earlier screens opened for that before.
  ([#8422](https://github.com/ovis-sh/ovis/pull/8422))
- While a PC is off, the new screens still show the list and the chats a device had open. That is more
  than 0.5.19 showed, which waited for the PC. A device that was signed out or removed hides them in
  every tab once it hears so, until it is let in again.
  ([#8422](https://github.com/ovis-sh/ovis/pull/8422))
- A chat message that begins with `!` goes as words to Antigravity, Grok, Oh My Pi and Hermes too.
  ([#8594](https://github.com/ovis-sh/ovis/pull/8594))
- In the new screens a workspace or worktree that is drawn to another place in the list goes with the pointer as one small
  row, with the number of its worktrees, and a line shows where it would come. The list goes along at its ends, a place
  where it cannot go is seen, and it settles without a jump. On a phone hold a row and then move it; held and let go
  of, it has its menu as before.
  ([#8380](https://github.com/ovis-sh/ovis/pull/8380))
- With many Oh My OpenAgent panes open, finding out which conversation each one has open reads a
  seventh of what it did, and takes less than half the time.
  ([#8471](https://github.com/ovis-sh/ovis/pull/8471))
- A picture you attach in the new screens has its label, `[Image #1]`, in the message where the caret
  stands, so a sentence can name it. Label and picture come and go together, and the agent is told
  which picture each label is.
  ([#8428](https://github.com/ovis-sh/ovis/pull/8428))
- The new screens open with less to load: the style of what is opened later comes with that.
  ([#8534](https://github.com/ovis-sh/ovis/pull/8534))
- In the new screens "…" on a tab, which stands there on touch screens, opens the same menu as a right click, which can
  split the tab too.
  ([#8332](https://github.com/ovis-sh/ovis/pull/8332))
- In the new screens on a PC, a PC is renamed in its row and a tab in the tab, without a dialog.
  ([#8332](https://github.com/ovis-sh/ovis/pull/8332))
- In the new screens a PC with nothing open says so by its name, above a button for new work.
  ([#8332](https://github.com/ovis-sh/ovis/pull/8332))
- The details of a PC's load say in days and hours how long it has been on.
  ([#8332](https://github.com/ovis-sh/ovis/pull/8332))
- Hide the pane header bar when only a single pane is displayed (a single-pane tab with no other
  pane tiled around it); split tabs (including zoomed panes) and tiled layouts keep the pane header.
  ([#8725](https://github.com/ovis-sh/ovis/pull/8725))
- Keep worked duration and transcript size inside the work and pages popovers instead of showing
  them inline in the chat composer bar.
  ([#8725](https://github.com/ovis-sh/ovis/pull/8725))
- **More** in the new screens begins with the next agent that waits again and has its other entries in
  the order of the earlier screens, with the new ones after them. On a phone it has **Search** again. **Close workspace** is no longer in it:
  it is in the menu of the workspace in the list, and with herdr-core also for one whose worktrees are to
  stay open. In the order of the agents **Waiting first** stands
  first again, and in the menu of a tab the two splits stand behind its name and its pin.
  ([#8420](https://github.com/ovis-sh/ovis/pull/8420))
- In the new screens the question before something is closed names it on its button, such as "Close 3
  tabs", as before.
  ([#8316](https://github.com/ovis-sh/ovis/pull/8316))
- In the new screens the button at the head of a pane is always there and opens the menu of a right
  click, with the search and "Bring pane here…" that were missing there.
  ([#8316](https://github.com/ovis-sh/ovis/pull/8316))
- In the new screens the menu of a PC says under its name whether it runs, how it is reached and
  which herdr it has.
  ([#8316](https://github.com/ovis-sh/ovis/pull/8316))
- In the new screens a workspace gets its new name in its row of the list on a PC, without a window.
  ([#8316](https://github.com/ovis-sh/ovis/pull/8316))
- In the new screens a menu on a phone says under the name where that is: branch and folder of a
  workspace, and of an agent its PC, workspace and tab, there on a PC too.
  ([#8332](https://github.com/ovis-sh/ovis/pull/8332))
- In the new screens the menu of a tab on a phone marks the pane one is in, shows each agent's own
  mark, and keeps what closes a pane apart from what closes the tab.
  ([#8332](https://github.com/ovis-sh/ovis/pull/8332))
- In the new screens the menu of a workspace or worktree in the list is shorter. "Move up" and "Move down" are gone: draw
  the row with a mouse or a finger that has rested on it, or press Alt with an arrow. "New tab with agent…" is in the menu of a tab and in the "…" of a pane,
  and the pull requests are at their mark. "Earlier sessions…" is gone too: "Go on with an earlier conversation" is
  in the form of new work, where it now stays in sight below the fields.
  ([#8374](https://github.com/ovis-sh/ovis/pull/8374))
- Whoever opens the settings by their address, or loads the page again there, has them sooner: the list and the
  open page come first, and the chat or the terminal that lies under them after that.
  ([#8628](https://github.com/ovis-sh/ovis/pull/8628))
- In the new screens what you show beside a tab stays there whichever tab you open, also one of another PC, until you
  take it away. Its words, its place in the chat and its terminal go on as they were.
  ([#8718](https://github.com/ovis-sh/ovis/pull/8718))
- Press in what is shown, or click its title, to work in it: its title and its name in the list are lit, and the next
  name that you press in the list comes to its place. The arrow in its title leads back.
  ([#8718](https://github.com/ovis-sh/ovis/pull/8718))
- Each window has its own beside the tab, also after a reload. A new window begins with what was shown last.
  ([#8718](https://github.com/ovis-sh/ovis/pull/8718))
- In the new screens on a computer with a mouse, a tab shows no "…" over its name any more. Its menu opens by a right click, or
  by the menu key or Shift+F10 with the focus on the tab.
  ([#8613](https://github.com/ovis-sh/ovis/pull/8613))
- A file you open on a wide window is now a tab beside its pane, and the pane stays in view. To keep
  the popup, set **Open files** to **In a popup** (Settings → Chat). An earlier choice there is not
  carried over, so choose it once more if you used the popup.
  ([#7519](https://github.com/ovis-sh/ovis/pull/7519))
- The header has one **Files** button in place of three. It opens a list beside the pane, or over the
  file that is open there, with **Files**, **Changes** and **Pull request** behind one switch. The
  list closes as soon as you pick something. Changes and all pull requests are also in the header's
  **More** menu.
  ([#7519](https://github.com/ovis-sh/ovis/pull/7519))
- The bar over a file beside a pane keeps the preview switch and **Copy**. **Edit file**, **Outline**,
  **Reload file**, **Download** and the rest are in its **More** menu, with **Close all**. Every tab
  has its own close button.
  ([#7519](https://github.com/ovis-sh/ovis/pull/7519))
- The address of a file open beside a pane no longer names that file. A copied address opens the
  pane; a file in a popup is still named.
  ([#7519](https://github.com/ovis-sh/ovis/pull/7519))
- A popup stays a popup when you widen the window.
  ([#7519](https://github.com/ovis-sh/ovis/pull/7519))
- A PC in the list whose Ovis is too old for the new screens opens on its own page, in a new tab, when you added it by
  its address. For one that is reached through the relay the list says where it opens until you update it. **Update
  Ovis** stands beside it as before.
  ([#8599](https://github.com/ovis-sh/ovis/pull/8599))
- Another PC is back in the list about a second after its Ovis was updated; it could take several.
  ([#7979](https://github.com/ovis-sh/ovis/pull/7979))
- In your own browser an agent opens every site that you can open there, such as one of your company's network, a server
  on `localhost` or a page behind a proxy. Before, those were refused. Ovis itself stays closed to it there, on any of
  your PCs.
  ([#8879](https://github.com/ovis-sh/ovis/pull/8879))
- While you connect your own browser, the new Ovis screens draw the buttons that you have to press there.
  ([#8913](https://github.com/ovis-sh/ovis/pull/8913))
- Where a computer cannot be connected as "My Chrome" because nobody is signed in at its screen,
  Ovis now also says what works on a computer without one: Ovis's browser, where you sign in to a
  site yourself on the page that an agent opens. Agents are told of this cause, too.
  ([#8937](https://github.com/ovis-sh/ovis/pull/8937))
- Click the folder icon in the pane header again to close the current folder and keep other files open.
  ([#8777](https://github.com/ovis-sh/ovis/pull/8777))
- PCs over SSH are added in a new way: this PC finds the other one's own Ovis over SSH, starts it and
  pairs with it, with no bridge of its own beside it. The PCs you had added over SSH before are not
  listed any more; add them again under **Settings → PCs & devices → Other PCs → Add**, with **SSH**
  beside **Route**. Windows PCs are reached by address or through the relay. SSH in the phone
  apps stays, under **Address · Link** on their first screen.
  ([#7706](https://github.com/ovis-sh/ovis/pull/7706))
- That something was copied or downloaded is told in a small notice over the page, everywhere the same one, and no longer
  in a line that moved a file down. It goes by itself, or with a swipe. On a phone it stands below the header.
  ([#8776](https://github.com/ovis-sh/ovis/pull/8776))
- In the new screens "+" in the list opens a shell in a new workspace at once, in the folder of the
  pane one looks at, or in the home folder on another PC. "New work", with an agent, a folder and a
  name to choose, is in the menu of the PCs at the foot of the list, and its shortcut is as before.
  ([#8493](https://github.com/ovis-sh/ovis/pull/8493))
- The new screens draw how agents stand as the Herdr app does, for whoever has chosen no signs. What
  was chosen stays, and the others are under Settings, Appearance, Status indicators.
  ([#8493](https://github.com/ovis-sh/ovis/pull/8493))
- Every group in the list of the agents can be folded.
  ([#8493](https://github.com/ovis-sh/ovis/pull/8493))
- Whoever chooses "New worktree" or "Open worktree…" in a menu of the new screens sees the form for
  just that, without a choice that offers a new tab.
  ([#8477](https://github.com/ovis-sh/ovis/pull/8477))
- An agent that another agent gave a task no longer alerts you when it finishes. It still does for its questions and errors.
  The agent that gave the task alerts you once it finishes itself, or the worker does if that agent stops short of it. **Task
  for another agent finished** under **Settings → Alerts** brings each one back.
  ([#7606](https://github.com/ovis-sh/ovis/pull/7606))
- A link to an Ovis session in a chat or a terminal, such as `http://127.0.0.1:7317/?pane=…`, goes to that
  session in the same window. Before this it opened Ovis once more, in a new window or as a web page beside
  the chat. With Ctrl or Cmd it still opens apart.
  ([#8896](https://github.com/ovis-sh/ovis/pull/8896))
- Settings are easier to read: a row is a name and one control, with no icon before it, and the two stay
  close together in a wide window.
  ([#8908](https://github.com/ovis-sh/ovis/pull/8908))
- What a setting is for is told at its name: rest the mouse there, tap it, or press the **i** beside it. A
  mouse that rests on a control no longer brings up a note over the row above.
  ([#8908](https://github.com/ovis-sh/ovis/pull/8908))
- Lists in Settings say under each choice what it does: the order of the agents, the status indicators, how
  you type into a terminal, how it fits the screen, and the herdr window.
  ([#8908](https://github.com/ovis-sh/ovis/pull/8908))
- Settings → Alerts begins with one switch for this device. Each kind of alert has a switch of its own, and
  finished turns are one choice: off, long turns or every turn.
  ([#8908](https://github.com/ovis-sh/ovis/pull/8908))
- Settings → Shortcuts shows each shortcut once, as keys. Press the keys to choose another from a list, or
  **Record** beside them to press a new one.
  ([#8908](https://github.com/ovis-sh/ovis/pull/8908))
- Settings → Appearance shows every theme at once, and with **System** both the dark and the light ones.
  ([#8908](https://github.com/ovis-sh/ovis/pull/8908))
- On a phone, the menu button has a dot while setup has steps left, as its list counts them.
  ([#7626](https://github.com/ovis-sh/ovis/pull/7626))
- The list of delegated and received tasks above the message box is now off by default. Turn on
  **Settings → Chat → Show delegated tasks** to see it on this device. The tasks themselves and the
  alerts of a waiting pane are unchanged.
  ([#7546](https://github.com/ovis-sh/ovis/pull/7546))
- On the PC itself, the tab that a sign-in comes back to is one of the new screens. It says and does what it did before.
  ([#8553](https://github.com/ovis-sh/ovis/pull/8553))
- The browser and phone demos now show the new screens. Try answering an agent, sending a
  message, typing in a terminal or reviewing a change. Reload to start over.
  ([#8427](https://github.com/ovis-sh/ovis/pull/8427))
- Every skill in the list of commands above the message box has the same book icon as in the chat. A
  filtered list and the `@` list now say in words where a skill comes from: User, Project, Built in or
  Plugins. A skill whose name already starts with its plugin, such as `superpowers:brainstorming`, has
  no extra word.
  ([#7438](https://github.com/ovis-sh/ovis/pull/7438))
- An agent that hands a review to another agent through Ovis tells it not to edit or commit, and checks
  afterwards that the checkout did not change: the `ovis-workspace` skill now says so.
  ([#8835](https://github.com/ovis-sh/ovis/pull/8835))
- The list of commands above the message box is easier to read: each description stands right beside
  its command instead of at the far edge, group names are no longer in capitals, and a filtered list
  names a command's source only when it is not built in.
  ([#7412](https://github.com/ovis-sh/ovis/pull/7412))
- Two fingers that go to the side over a file or an enlarged picture move it with them: the next one
  comes in beside it, a short swipe goes back, and the last one springs.
  ([#8843](https://github.com/ovis-sh/ovis/pull/8843))
- On an iPhone or iPad, a terminal takes far less power to draw: scrolling through old lines about a third of what
  it took, and a program that keeps drawing its screen about a fifth less.
  ([#8851](https://github.com/ovis-sh/ovis/pull/8851))
- Right-clicking a workspace in the sidebar now puts **New worktree** and **Open worktree…** first,
  keeps management actions in the middle, puts destructive close and delete actions at the bottom in
  increasing scope, and drops the redundant **Collapse** / **Expand** entry (the row's own fold
  toggle remains).
  ([#8795](https://github.com/ovis-sh/ovis/pull/8795))
- On desktop, workspace context menus open directly on the first action without a top title/path
  header box and highlight the targeted sidebar row while open; mobile bottom sheets keep the
  header.
  ([#8795](https://github.com/ovis-sh/ovis/pull/8795))
- A new worktree is named after its first message, in the language of the message. While you type, the
  branch becomes for example `worktree/fix-login-error-41ab`, or the same in Korean, Japanese or
  Chinese, and the name shows the start of the message. What you write in either field stays.
  ([#8780](https://github.com/ovis-sh/ovis/pull/8780))
- **New worktree** and **Open worktree…** are now in the menu of a workspace whose folder is not in a
  Git repository. They offer the repositories inside that folder, up to two folders down, or say
  that there is none. Before, both were missing without a word.
  ([#8933](https://github.com/ovis-sh/ovis/pull/8933))

### Removed
- Support for GitHub Copilot CLI, Kiro CLI and Command Code (`cmd`) is gone: their Chat, prompt cards, status, resume,
  install and sign-in rows. Each still runs as an ordinary terminal, and what you had set for them is ignored.
  GitHub Copilot's plan limits stay in **Settings → Usage**.
  ([#7699](https://github.com/ovis-sh/ovis/pull/7699))
- An extension of Ovis you put into Gajae Code or Command Code yourself does nothing any more. To take it out, delete
  `~/.gjc/agent/extensions/herdr-web-ui.js` or `~/.commandcode/mods/ovis-session.ts`.
  ([#7699](https://github.com/ovis-sh/ovis/pull/7699))
- Five addresses of the server that no part of Ovis called are gone: `GET /api/workspace/git/log`, `/branches` and
  `/show`, `GET /api/pane/summary` and `POST /api/machines/runtime/move-all`. Each PC is moved
  by its own `POST /api/machines/:id/runtime/move`. A script of your own that asks one of them gets a 404.
  ([#8765](https://github.com/ovis-sh/ovis/pull/8765))
- The new screens show no hints at the first start, and no line that says that this PC takes direct
  connections on your network. The warning that anyone on your network can type into every pane stays.
  ([#8389](https://github.com/ovis-sh/ovis/pull/8389))
- New screens: Settings no longer lists what the new screens do not do yet, or always do in one way, nor what only
  opened the earlier settings: the Ghostty config and Browse for fonts. What was chosen stays saved.
  ([#8352](https://github.com/ovis-sh/ovis/pull/8352))
- **Settings → Alerts → Also send to** is gone: Ovis no longer posts alerts to ntfy, Slack, Discord, Telegram or an
  address of your own. Alerts on phones and in browsers stay as they were, so turn them on there if you relied on it.
  The address or bot token you saved is no longer read or sent; to erase it, delete `alert-webhook.json` in the state
  folder (`~/.config/ovis`, or `~/.config/herdr-web-ui` on an older install).
  ([#7712](https://github.com/ovis-sh/ovis/pull/7712))
- The connection map of **Settings → PCs & devices** is gone, and so is its full-screen view. The list
  under it stays as it was: your devices, the PCs this one reaches, each one's state and how it is reached.
  ([#7695](https://github.com/ovis-sh/ovis/pull/7695))
- The Portal panel, which gave this PC a public address. After the update that address stops working. A
  Portal you start yourself still works like any reverse proxy, with an access token set. Without one,
  the Ovis relay reaches this PC from anywhere.
  ([#7693](https://github.com/ovis-sh/ovis/pull/7693))
- The panel on the right of the window, with its **Files panel** setting. What it showed opens beside
  the pane or in a popup, web pages included.
  ([#7519](https://github.com/ovis-sh/ovis/pull/7519))
- `ovis tui`, the screen that showed herdr-core's terminals inside a terminal, and plain `ovis` opening it. Your
  terminals and agents keep running in herdr-core: open Ovis in a browser to see them. Plain `ovis` now always prints
  what `ovis status` prints.
  ([#7685](https://github.com/ovis-sh/ovis/pull/7685))
- Voice input is gone: the mic in the message box, the terminal's input line and the key bar, its
  shortcut (Ctrl+Shift+Space, Cmd+Shift+Space on a Mac) and its settings, with the server's
  `OVIS_OPENAI_API_KEY` and `OVIS_OPENAI_BASE_URL`. Your phone keyboard's own dictation types into
  Ovis as before. An OpenAI key you saved in the app is no longer read; to erase it, delete
  `voice.json` in the state folder.
  ([#7694](https://github.com/ovis-sh/ovis/pull/7694))
- Removed the experimental predictive echo and underline settings along with the client-side
  predictive echo implementation, the terminal scrollback size and renderer picker settings, and the
  device speed row in Settings → About.
  ([#8728](https://github.com/ovis-sh/ovis/pull/8728))
- Connected PCs no longer pass their subscription usage readings to each other: each PC shows what it read itself.
  **All PCs** in **Settings → Usage** still asks every connected PC and shows an account they share once, with its
  newest reading. A connected PC on an older Ovis keeps working and shows its own readings.
  ([#7710](https://github.com/ovis-sh/ovis/pull/7710))

### Fixed
- What a device had asked for is no longer done once its access has ended, also where that waited on
  another PC, for a usage limit to be over, for an upload to finish or for a stopped agent to start.
  Another PC has to run this version too.
  ([#8722](https://github.com/ovis-sh/ovis/pull/8722))
- The new screens keep nothing of your sign-in beside the list of your account's PCs, and take out what
  an earlier version had kept there.
  ([#8432](https://github.com/ovis-sh/ovis/pull/8432))
- Settings and Manage account now show the same PCs when your account cannot be read for a moment. A failed read
  used to empty the list of PCs in one place and replace it with "PCs could not be loaded." in another; both now
  keep the PCs they last read. The same goes for a PC waiting to be added, and for the list of your devices.
  ([#7434](https://github.com/ovis-sh/ovis/pull/7434))
- When you sign out or sign in to another account in one tab, the other tabs now follow at once. They used to go on
  showing the first account's PCs, devices and PCs waiting to be added until you came back to them.
  ([#7434](https://github.com/ovis-sh/ovis/pull/7434))
- Removing a device from a PC's own list does nothing once another tab has signed in to another account. It used to
  ask that other account to remove the device.
  ([#7434](https://github.com/ovis-sh/ovis/pull/7434))
- The name of a new account is checked before the sign-in starts: a name with capital letters or
  spaces is refused at its field instead of by the PC.
  ([#8324](https://github.com/ovis-sh/ovis/pull/8324))
- A PC that wakes, or starts before its network is up, reads its account again within seconds. A device
  disconnected from the account meanwhile could still get in for up to 5 minutes.
  ([#7561](https://github.com/ovis-sh/ovis/pull/7561))
- On herdr-core, the Agents list's **Activity** order and the Longest wait and Recent orders within a state follow
  when each agent's state began. With one PC the rows stayed in the workspaces' order. Opening a
  finished agent of this PC no longer moves it to the top, also beside other PCs' agents. (by @yaaayaaa)
  ([#7592](https://github.com/ovis-sh/ovis/pull/7592))
- Settings no longer says "Added" or "Not finished yet" about this PC for an account you have just signed out of,
  for example in another tab.
  ([#7484](https://github.com/ovis-sh/ovis/pull/7484))
- Pressing "Add this PC to my account" twice lists the PC once. The second press used to list it again.
  ([#7484](https://github.com/ovis-sh/ovis/pull/7484))
- The agent browser no longer takes over the account of the computer. From 0.5.18 on it could, where
  Ovis opens web pages in Microsoft Edge, as on Windows without Chrome: Edge signs a new profile in by
  itself with the account that you use on the computer, and uses it at Microsoft's sites. In Ovis, Edge
  has another profile now, without that account. Sign in to your sites there once more; the page's
  panel says so until somebody has read it. The profile from before is not deleted: it is the folder
  `agent-browser` in Ovis's state folder. If Ovis opened pages in Edge before this release, it does not
  use that folder any more, and you can delete it. If it only opened them in Chrome, Chromium or Brave,
  nothing changes: keep the folder, as your sign-ins are still in it.
  ([#8462](https://github.com/ovis-sh/ovis/pull/8462))
- You can sign in to a newly installed agent without restarting Ovis.
  ([#8979](https://github.com/ovis-sh/ovis/pull/8979))
- On Linux and macOS, Settings shows when an agent installer stops without installing the agent.
  You can open its terminal or try again without waiting ten minutes.
  ([#8979](https://github.com/ovis-sh/ovis/pull/8979))
- Typing the first letters of an agent goes to it in the agent list of New workspace.
  ([#7670](https://github.com/ovis-sh/ovis/pull/7670))
- **New work** offers an agent soon after it was installed, without a restart of Ovis, also where your
  shell takes long to start.
  ([#8904](https://github.com/ovis-sh/ovis/pull/8904))
- The view of a file says how large it is also where that is more than 1 MB, and a download of up to 4 MB
  shows how far it is.
  ([#8904](https://github.com/ovis-sh/ovis/pull/8904))
- A video of more than 8 MB plays in an HTML page again, where the PC is reached without the relay.
  ([#8904](https://github.com/ovis-sh/ovis/pull/8904))
- A file that an agent names without its folder is found also beside a folder with thousands of files.
  ([#8904](https://github.com/ovis-sh/ovis/pull/8904))
- An attached picture whose name says another kind, as a WebP called `photo.jpg`, is named after what it
  is, so that the agent can look at it.
  ([#8904](https://github.com/ovis-sh/ovis/pull/8904))
- OmO is OmO again while Claude works for it, behind a launcher of your own and on Windows, with its own
  conversation, status and questions, and messages to it are sent again. It was called Claude Code, Pi or nothing.
  ([#8900](https://github.com/ovis-sh/ovis/pull/8900))
- Codex and others have their chat again where a launcher such as `continues` has started them.
  ([#8900](https://github.com/ovis-sh/ovis/pull/8900))
- gentle-shell has its chat again, as the Pi that it runs.
  ([#8900](https://github.com/ovis-sh/ovis/pull/8900))
- On herdr-core, Hermes has its chat and approval cards again, however it was installed, and Codex, OpenCode,
  OmO and omp from npm or bun are known from their start.
  ([#8900](https://github.com/ovis-sh/ovis/pull/8900))
- An alert about an Antigravity pane names its conversation, as the list does, and not its folder or
  "1 needs you". (by @jlapenna)
  ([#8855](https://github.com/ovis-sh/ovis/pull/8855))
- Sending the first Chat message or task to a new Antigravity (`agy`) tab now works when a custom
  `statusLine` command in `settings.json` replaces or suppresses the `? for shortcuts` footer,
  including Hindsight's `Hindsight · <bank>` status line and status commands that print nothing. (by @jlapenna)
  ([#8855](https://github.com/ovis-sh/ovis/pull/8855))
- On Herdr 1, the first task for a new Antigravity worker, and the first Chat message to a new Antigravity, are no
  longer refused with nothing typed because Antigravity was drawing its screen again at that moment. Ovis looks again
  for up to a second. If the start screen does not come back, the same refusal comes up to a second later than before.
  ([#7668](https://github.com/ovis-sh/ovis/pull/7668))
- A turn of Antigravity that was stopped or failed is over for everybody, also for who looks only later.
  ([#8886](https://github.com/ovis-sh/ovis/pull/8886))
- In the new screens chats have all that they had in 0.5.19: how a background task of Antigravity ended, pictures of Antigravity,
  Grok and OpenCode, a skill of OpenCode as you typed it, and the model of Grok, OpenCode and Hermes.
  ([#8886](https://github.com/ovis-sh/ovis/pull/8886))
- Grok counts as at work while a command it left goes on, and Grok Build 2.0 has its chat back on Linux.
  ([#8886](https://github.com/ovis-sh/ovis/pull/8886))
- DeepSeek Harness has its chat and its question card back on Linux, and can be started from Ovis again.
  ([#8886](https://github.com/ovis-sh/ovis/pull/8886))
- The chat with Antigravity names its model and effort also while a background task runs, where a
  device that opened it only then said "Select model", and offers the efforts of that model also in
  a mode such as plan.
  ([#8810](https://github.com/ovis-sh/ovis/pull/8810))
- Show Antigravity’s own tool descriptions before commands and paths in chat, when it supplies
  them. (by @hump-back)
  ([#8735](https://github.com/ovis-sh/ovis/pull/8735))
- Send a message in Antigravity when a suspended job's old prompt is still visible above the current input. (by @hump-back)
  ([#8858](https://github.com/ovis-sh/ovis/pull/8858))
- In the chat, a request to Antigravity that its provider's safety filters block is shown as failed, with the
  provider's own words. (by @hump-back)
  ([#8731](https://github.com/ovis-sh/ovis/pull/8731))
- Keep Antigravity’s queue editing hint out of the model name in chat. (by @hump-back)
  ([#8733](https://github.com/ovis-sh/ovis/pull/8733))
- Keep Antigravity chat visible after resuming a conversation whose earlier terminal job is suspended. (by @hump-back)
  ([#8858](https://github.com/ovis-sh/ovis/pull/8858))
- On Linux, send messages to a resumed Antigravity conversation when the foreground CLI confirms the active conversation and its earlier job is suspended. (by @hump-back)
  ([#8858](https://github.com/ovis-sh/ovis/pull/8858))
- `/swarm board` sent to Antigravity from Chat now says **Runs in the terminal** and offers to open
  it. Before, Chat showed it as an ordinary task, although it opens Antigravity's full-screen board
  in the pane.
  ([#7633](https://github.com/ovis-sh/ovis/pull/7633))
- Chat no longer suggests `/plugins` for Antigravity: version 1.6.2 answers it with "Unknown
  command". `/plugin` works as before.
  ([#7633](https://github.com/ovis-sh/ovis/pull/7633))
- The workers of an Antigravity swarm are listed in the chat with their names, and in the new Ovis the
  conversation of each opens from there. A worker that waits for a message on the board counts as done
  until one wakes it.
  ([#8763](https://github.com/ovis-sh/ovis/pull/8763))
- Chat shows an Antigravity conversation on Windows again, to read only. Send from Terminal, which
  the line in the message box's place opens. Chat finds the conversation by the session Herdr
  reports or by `agy --conversation <id>`, and shows none when that is not the one agy has open.
  ([#7550](https://github.com/ovis-sh/ovis/pull/7550))
- Antigravity 1.6.6 or newer started by Ovis no longer asks "Do you trust the contents of this
  project?" in each new git worktree of a repository whose main checkout you already trust. Any
  other folder still asks, and on Windows every new folder does.
  ([#8846](https://github.com/ovis-sh/ovis/pull/8846))
- Ovis goes on where an alert was sent and its own folder cannot be written, as on a full disk. It stopped
  some seconds later. It also starts when one of its files is empty or damaged, as after a power cut: it does
  without that one, and its log says so.
  ([#8883](https://github.com/ovis-sh/ovis/pull/8883))
- A Hub account that you hid stays hidden after its file and its address changed and Ovis was started again,
  and no other account goes missing with it.
  ([#8883](https://github.com/ovis-sh/ovis/pull/8883))
- Plan limits are read again on a Mac where Ovis was started over SSH. They were shown as locked.
  ([#8883](https://github.com/ovis-sh/ovis/pull/8883))
- In a browser with several PCs, turning alerts off now stops the alerts of every PC, also of those whose page is not open. An open tab follows the switch too.
  ([#7566](https://github.com/ovis-sh/ovis/pull/7566))
- A PC that restarts while a page loads no longer makes that page show the same alert as the push.
  ([#7566](https://github.com/ovis-sh/ovis/pull/7566))
- Settings → Alerts says when this device was never allowed to show notifications, with the button that turns alerts on.
  ([#7566](https://github.com/ovis-sh/ovis/pull/7566))
- A push subscription the browser replaced while the PC was off reaches the PC once it is back, instead of being lost.
  ([#7566](https://github.com/ovis-sh/ovis/pull/7566))
- While Ovis is open, alerts that are over go from the device in every browser: a question answered
  on another device, a finish the agent has worked on from. New ones come in the language the device
  uses now, and the sound comes from another window where the one that was to play it was closed.
  ([#8889](https://github.com/ovis-sh/ovis/pull/8889))
- A setting changed right before a phone puts Ovis away is saved, Back no longer opens settings you
  closed, and a part of a settings page that loads late no longer takes the keyboard from you.
  ([#8889](https://github.com/ovis-sh/ovis/pull/8889))
- Settings say in your language why a PC did not update itself, and on a phone the font sizes you can
  type are no larger than the ones beside them.
  ([#8889](https://github.com/ovis-sh/ovis/pull/8889))
- Closing a file beside a pane gives the keyboard back to where you opened it, and what you chose to
  compare under **Changes** stays while you are in another workspace or in one of its files.
  ([#8889](https://github.com/ovis-sh/ovis/pull/8889))
- Opening Ovis on a slow connection shows that it is loading, instead of an empty page. Safari may
  still show nothing until Ovis is there.
  ([#8889](https://github.com/ovis-sh/ovis/pull/8889))
- In Korean, a working agent and a finished one have one name everywhere.
  ([#8889](https://github.com/ovis-sh/ovis/pull/8889))
- Alerts go only to addresses on the internet, never into the PC's own network.
  ([#8987](https://github.com/ovis-sh/ovis/pull/8987))
- A phone that opens a PC by two addresses with a pairing for each, say one to drive and one to watch
  only, keeps the alerts of each pairing apart: neither changes the other's choices or turns its
  alerts off. The phone still rings once for one question, as long as one of the two wants to hear of
  it. Pairing again at the same address replaces the pairing before it there, its alerts included.
  ([#7660](https://github.com/ovis-sh/ovis/pull/7660))
- An agent's error, an ended terminal or a lost terminal that comes while a window is open is held back and then told,
  instead of never reaching your phone.
  ([#7585](https://github.com/ovis-sh/ovis/pull/7585))
- The Android app no longer closes by itself now and then a few seconds after it was opened for the first time, or for
  the first time since its data was cleared.
  ([#8984](https://github.com/ovis-sh/ovis/pull/8984))
- On Android, the terminal no longer loses single letters typed on the phone's keyboard. A letter could go missing now
  and then, however slowly you typed, and so could the space right after a Korean syllable.
  ([#7887](https://github.com/ovis-sh/ovis/pull/7887))
- Chat can open Antigravity histories whose conversation databases exceed the snapshot limit on Linux
  x64. The latest page reads the end of the transcript and loads older entries on demand. (by @hump-back)
  ([#8859](https://github.com/ovis-sh/ovis/pull/8859))
- The phone apps keep their opening screen until a PC's new screens are drawn. It went as soon as the page was there, and
  left an empty one while the screens were still on their way.
  ([#8529](https://github.com/ovis-sh/ovis/pull/8529))
- The phone apps name the page of the settings as the PC does: "PCs & devices", also in the camera's
  question on an iPhone.
  ([#8661](https://github.com/ovis-sh/ovis/pull/8661))
- Yes or No on a Claude approval card reaches Claude when it asks for another approval, or drops one, at that
  same moment. The answer was dropped before, and the card had to be answered again.
  ([#7525](https://github.com/ovis-sh/ovis/pull/7525))
- An approval card shows the whole command again, or the terminal's screen where Ovis does not have all of
  it (OpenCode, omp, Antigravity), and presses the keys you gave omp. Signs that nobody sees, and such
  that turn a command around, stand there by their number, also in an alert, which has no Yes then.
  ([#8932](https://github.com/ovis-sh/ovis/pull/8932))
- OpenCode's card for a change names every file in it, and not the first one alone. Where Ovis does not know
  whether there are more, it says so, and an alert has no Yes for it.
  ([#8932](https://github.com/ovis-sh/ovis/pull/8932))
- "No, cancel" on an Antigravity card with numbered lines in its command can no longer take another answer.
  ([#8932](https://github.com/ovis-sh/ovis/pull/8932))
- An answer for an agent that you stopped with Ctrl+Z no longer goes to its shell, where it ran what stood
  on the line, nor to another program that runs there by now.
  ([#8932](https://github.com/ovis-sh/ovis/pull/8932))
- Claude Code's questions with numbered lines in them, and Antigravity's under a status line of your own,
  have cards again. "Show the question" is back for one that is scrolled out of sight in Claude Code.
  ([#8932](https://github.com/ovis-sh/ovis/pull/8932))
- On herdr-core, an answer to an approval card reaches only the card you answered. If someone had just typed in
  that terminal, the key could wait up to three seconds and then answer the agent's next approval. **Send now** into
  a working Codex or Antigravity had the same wait, and its key could cancel an approval, stop the next turn, or send
  another person's draft. These keys now go at once, after one more look at the screen, or not at all.
  ([#7488](https://github.com/ovis-sh/ovis/pull/7488))
- OmO and Antigravity at rest show the blue ring of background work again while jobs of theirs go on, as Claude Code
  does: in the list, on the tabs and over the pane. A finish you have not seen yet, a question or an error still comes
  first.
  ([#8800](https://github.com/ovis-sh/ovis/pull/8800))
- A file that you pick for a page in your own Chrome gets there. Before this, Ovis said that the page did not get it.
  ([#8812](https://github.com/ovis-sh/ovis/pull/8812))
- An agent's click in a frame of another site, such as a payment or an upload form, is no longer lost where it
  follows a screenshot at once while you watch the page on a sharp or scaled screen. And the agent hears at once
  that such a frame asks for a file.
  ([#8912](https://github.com/ovis-sh/ovis/pull/8912))
- A web page that an agent opened for you stays beside its pane when the agent is done with it (`browser.end`), and no
  longer closes at once. Ask for more in the same conversation, and the agent goes on there as it left it. Any other agent
  gets a new page at the panel's address, with nothing of what was written in the one before. `browser.close` closes a page
  and its panel.
  ([#8450](https://github.com/ovis-sh/ovis/pull/8450))
- What an agent has under way in a web page ends as soon as its control does, or as you take the page over. A read or a
  press that the page did not answer held up whoever came next, for up to half a minute.
  ([#8450](https://github.com/ovis-sh/ovis/pull/8450))
- Away from home a web page of an agent moves more smoothly where the line has room for it: up to eight of its pictures are
  on their way at a time, no longer two. On a narrow line it is as before.
  ([#8703](https://github.com/ovis-sh/ovis/pull/8703))
- A file you give to a web page beside a chat goes to the field that asked for it, or to none. When the page was just
  being left for another site, a field of that one could have got it, and you were told that it was given.
  ([#8714](https://github.com/ovis-sh/ovis/pull/8714))
- In the browser that agents use, a Korean syllable that you are writing as the page opens a tab no
  longer stands there twice.
  ([#8929](https://github.com/ovis-sh/ovis/pull/8929))
- A web page of an agent that scrolls, or that something moves in, is shown about twice as often and evenly: before there
  was a gap of a tenth of a second after every three pictures.
  ([#8694](https://github.com/ovis-sh/ovis/pull/8694))
- Where the browser of a PC does not start, the panel of a web page says which one that was, and so does the error that an
  agent gets, so that it can tell you. Ovis's log says why: where Chrome has no sandbox that it can use on a Linux PC, it
  names the setting for that again. It only said that the browser had ended.
  ([#8586](https://github.com/ovis-sh/ovis/pull/8586))
- In a web page in the browser of a PC, a press of the mouse that was meant for the page before no longer lands in the
  one that has come in its place meanwhile. What you type goes on as before.
  ([#8417](https://github.com/ovis-sh/ovis/pull/8417))
- The web page beside a pane is no longer left without a picture where its window opens, or changes its size, just as Chrome does
  not answer.
  ([#8662](https://github.com/ovis-sh/ovis/pull/8662))
- Whoever opens a web page's window just as that page goes on no longer sees the page before under the next one's address, and an
  agent is given no picture of a page that you had taken over and that has gone on since.
  ([#8662](https://github.com/ovis-sh/ovis/pull/8662))
- A web page in the browser of a PC that asks one thing after another without end, as with an `alert` in a
  loop, can be left for any other page. Before this, the next page of the same site never came, and on a Mac
  the browser there could end a minute and a half later, with every page in it.
  ([#8473](https://github.com/ovis-sh/ovis/pull/8473))
- In Safari, a press on a date or a colour in a web page in the browser of a PC opens the calendar or the palette
  at once. Before this, the first press only showed the field, and it took a second one.
  ([#8525](https://github.com/ovis-sh/ovis/pull/8525))
- In the new Ovis screens on a computer, the web page that an agent begins to use, also in your own Chrome, or
  hands over to you comes beside its pane by itself while you are at that pane. Once you close it, that page stays
  away, and the line in the chat leads to it. On a phone nothing opens by itself.
  ([#8791](https://github.com/ovis-sh/ovis/pull/8791))
- A web page that an agent has open closes together with that agent's terminal, also where the terminal was closed right after the
  page had opened. Such a page stayed open for good, as one of the eight that a PC may have.
  ([#8746](https://github.com/ovis-sh/ovis/pull/8746))
- A page in the browser panel keeps its height after a tool that an agent connected to it, and that had
  set the page's size, disconnects.
  ([#8235](https://github.com/ovis-sh/ovis/pull/8235))
- The browser panel no longer stays on an older picture of an agent's page that changed several times at
  once, as while it scrolls, and then stopped.
  ([#8235](https://github.com/ovis-sh/ovis/pull/8235))
- A page that an agent's tool was still opening no longer comes in place of the one you took over.
  ([#8235](https://github.com/ovis-sh/ovis/pull/8235))
- A program that uses the SDK under a name the host cannot record, such as `My Agent`, no longer passes for
  one of your windows, which alone may use such a page or hand it back.
  ([#8235](https://github.com/ovis-sh/ovis/pull/8235))
- A web page under an agent's browser control that was put into a split or a tab of its own stays when that placement is
  closed: the controlled page goes on beside the agent's pane, with its form state. It went with the empty terminal that
  it had been put beside. An uncontrolled localhost page can be redrawn when its placement closes.
  ([#8574](https://github.com/ovis-sh/ovis/pull/8574))
- An agent reads why a browser control ended: its pane was closed, the page was closed, nobody used it for three hours,
  or its browser ended. Known browser-control refusals say in words what they mean. Other host errors, such as a closed
  pane reported as `pane_not_found`, retain their normal SDK error handling.
  ([#8574](https://github.com/ovis-sh/ovis/pull/8574))
- What you press or type on a page that an agent drives reaches it at once, also while another page is on its
  way there, and no longer gets stuck for up to half a minute as that one comes.
  ([#8244](https://github.com/ovis-sh/ovis/pull/8244))
- A page that draws the same picture again and again, as some that wait or blink do, takes less of the
  processor while an agent drives it.
  ([#8244](https://github.com/ovis-sh/ovis/pull/8244))
- The first key after a colour is chosen in a web page in the browser of a PC goes to the page. Before this, the browser on
  the PC often still had a palette of its own open, where nobody sees it, and that took the key.
  ([#8566](https://github.com/ovis-sh/ovis/pull/8566))
- Whoever answers what a web page in the browser of a PC asks, and goes on at once to write an address or a message,
  goes on writing there. Before this, the keyboard went back to the page a moment later, and with it what was typed.
  ([#8566](https://github.com/ovis-sh/ovis/pull/8566))
- A list, a date or a colour in a web page in the browser of a PC opens also where it is pressed right after something
  else in that page. Before this, it was sometimes closed again without a word while the page was still busy with the press
  before.
  ([#8566](https://github.com/ovis-sh/ovis/pull/8566))
- In a web page in the browser of a Mac, a list that you press opens in Ovis each time. It seldom did: what the
  Mac had opened for it was closed again before Ovis asked what there is to choose from.
  ([#8473](https://github.com/ovis-sh/ovis/pull/8473))
- The panel of a web page in the browser of a PC no longer stays empty now and then as the page opens, also while a
  picture in it never finishes loading. Nor does it go on showing the page before where Chrome loses the picture of the
  one that came, or keep its old size while a page waits for its style sheet.
  ([#8415](https://github.com/ovis-sh/ovis/pull/8415))
- An agent stays signed in to a site that keeps a sign-in only until the browser closes, as many do, until Ovis is
  started again. Before this it was signed out as soon as the last page of its browser closed.
  ([#8382](https://github.com/ovis-sh/ovis/pull/8382))
- With Brave as the browser of a PC, the pages that agents had open before no longer come back in it, more of them
  each time it starts.
  ([#8382](https://github.com/ovis-sh/ovis/pull/8382))
- The reason an agent gives as it hands you a page keeps the joining characters that Persian and other
  languages need, and a sign such as ⚠️ looks as it was written.
  ([#8262](https://github.com/ovis-sh/ovis/pull/8262))
- A page that an agent has open in your own Chrome sends its pictures only while somebody looks at it. One that moves sent about
  29 Mbit/s from that computer for as long as it was open.
  ([#8751](https://github.com/ovis-sh/ovis/pull/8751))
- On a Mac the picture of a page could stop as it went on to another one, for as long as that one moved: it came in the size of
  Chrome's own window, and nobody asked for the right one again.
  ([#8751](https://github.com/ovis-sh/ovis/pull/8751))
- The first press in a page that has just come to your own Chrome is no longer lost. Chrome lets none into a page that it has not drawn
  yet: about half of those that came at once went nowhere.
  ([#8751](https://github.com/ovis-sh/ovis/pull/8751))
- An agent can use an upload button that a web page has drawn itself: `browser.read` lists the visible
  label of a file field, checkbox or radio button that is hidden, instead of leaving the label out or
  listing the hidden field, which could not be clicked.
  ([#8842](https://github.com/ovis-sh/ovis/pull/8842))
- An agent that reads a page in the browser is told of the controls that the page has made itself: the
  options of a list that it draws, its switches and radio buttons, and what is clicked without being a
  link or a button, such as the apply CTA at careers.kakao.com. It had their text alone, and had to click by
  a screenshot.
  ([#8789](https://github.com/ovis-sh/ovis/pull/8789))
- Accessibility snapshots leave out names that Chrome builds from filled fields. Ovis also rejects stale pointer actions and late extension reconnections, respects configured browser paths, and uses visible viewers for streaming quality.
  ([#8844](https://github.com/ovis-sh/ovis/pull/8844))
- What an agent types into a secret field of a web page, such as a password, a code or the number of a card, is told
  nowhere in Ovis: only that something was done there.
  ([#8469](https://github.com/ovis-sh/ovis/pull/8469))
- While an agent waits for you in a web page that it handed over, you can go on talking with it, and Ovis now shows that
  it works on what you said. It said **Needs you** the whole time until now. Once the agent has answered, it waits for
  you in the page again.
  ([#8941](https://github.com/ovis-sh/ovis/pull/8941))
- `browser.type` goes on after what the named field has, and no longer in the middle of it.
  ([#8874](https://github.com/ovis-sh/ovis/pull/8874))
- An agent is told why a press failed, such as that something lies over the button, and why a page did not load.
  ([#8874](https://github.com/ovis-sh/ovis/pull/8874))
- **Cancel** while the phone app or the hosted app tries to reach a PC shows **Your PCs** at once. It
  waited for another page to load, so on a slow connection it stayed on **Connecting…**, without one it
  ended on the browser's error page, and pressed as the app went on to the next PC it did nothing.
  ([#7621](https://github.com/ovis-sh/ovis/pull/7621))
- Android's Back while the app tries to reach a PC goes to **Your PCs** instead of leaving the app, and
  Back from **Your PCs** no longer connects to the PC you gave up on.
  ([#7621](https://github.com/ovis-sh/ovis/pull/7621))
- A Hermes question, and a menu Ovis shows as plain keys for Hermes, is offered in Chat only while that
  agent has the terminal. With the agent stopped or gone, an answer to its last card was typed into the
  shell. On Windows, Hermes's questions and menus are now answered in the terminal, as its approvals
  already were.
  ([#7477](https://github.com/ovis-sh/ovis/pull/7477))
- Hermes's approval card also shows for the session that goes on after an update.
  ([#7477](https://github.com/ovis-sh/ovis/pull/7477))
- An answer to a card of Hermes or Antigravity stops before its next key when the agent was stopped or
  ended after the card was shown, so nothing more is typed into the shell.
  ([#7477](https://github.com/ovis-sh/ovis/pull/7477))
- On herdr-core, an answer to an agent's question or menu reaches only the card you answered, as an approval's
  already does. If someone had just typed in that terminal, each key could wait up to three seconds and then land on
  the card that came up next. The same goes for the keys that open and close the waiting questions of Codex and OmO.
  ([#7513](https://github.com/ovis-sh/ovis/pull/7513))
- On herdr-core, an interrupt sent through the SDK stops the agent at once, not up to three seconds later.
  ([#7513](https://github.com/ovis-sh/ovis/pull/7513))
- A message sent from Chat right after the agent has ended, before the page shows it, is no longer
  typed into the pane's shell either: the PC looks at what runs in the pane each time it types. Chat
  says that no agent is running and keeps the text. What you type in the Terminal view still goes to
  the shell.
  ([#7552](https://github.com/ovis-sh/ovis/pull/7552))
- In Chat, the first message of a conversation stays when the agent never writes it down, as at a usage limit. It says
  that it is not in the conversation and gives its words back, as later messages do. It was gone after 20 seconds.
  ([#8949](https://github.com/ovis-sh/ovis/pull/8949))
- In Chat, a formula that ends with a forced space (`\(x\ \)`) is drawn again, and a formula of several lines is
  copied and quoted with all its lines and their indent.
  ([#8940](https://github.com/ovis-sh/ovis/pull/8940))
- Chat no longer freezes on a list item with thousands of lines of HTML or XML tags.
  ([#8938](https://github.com/ovis-sh/ovis/pull/8938))
- An agent's long answer stays in sight when it only does one more thing after it, such as keeping a note, and ends with
  a few words on that. Chat folded the answer away and showed the closing words alone.
  ([#8790](https://github.com/ovis-sh/ovis/pull/8790))
- On a slow device, scrolling up in Chat with the wheel, a finger, the keys or the scrollbar no longer
  throws you back to the end while the messages above are still being measured.
  ([#7540](https://github.com/ovis-sh/ovis/pull/7540))
- With more than 16 Antigravity conversations open, Chat no longer jumps back to the bottom again and again while you
  read further up. The same is fixed for a conversation whose file was rewritten in place, past 64 open ones. (by @dazuiba)
  ([#7595](https://github.com/ovis-sh/ovis/pull/7595))
- A message sent from Chat after the agent has exited is no longer typed into the pane's shell,
  where it ran as a command: Chat says that no agent is running and keeps the text in the box. This
  also holds while herdr still names the agent that exited. The Terminal view types into the shell
  as before. (by @dudedagger42)
  ([#7478](https://github.com/ovis-sh/ovis/pull/7478))
- A pane that you opened as a chat from a link or a bookmark opens as a chat again when you come back to the bare
  address on a computer. It used to come back as its terminal unless you had switched to the chat by its button.
  ([#8488](https://github.com/ovis-sh/ovis/pull/8488))
- Chat no longer freezes for seconds on a reply that repeats the same few characters many times.
  ([#8907](https://github.com/ovis-sh/ovis/pull/8907))
- In Chat, `www.example.com` opens the web, brackets around an address are not part of it, and a name such as
  `docs.rs` is only a link to a file when there is such a file.
  ([#8907](https://github.com/ovis-sh/ovis/pull/8907))
- Boxes with Korean, Japanese or Chinese text close in a straight line, every Mermaid chart is readable in every
  theme, and lists and paragraph spacing fit large text.
  ([#8907](https://github.com/ovis-sh/ovis/pull/8907))
- Two changed lines in a long file show as two changed lines, not as the whole file removed and added again.
  ([#8907](https://github.com/ovis-sh/ovis/pull/8907))
- Chat follows the active Codex thread ID on a shared local server, even when
  two conversations show identical messages or no messages are visible.
  ([#8826](https://github.com/ovis-sh/ovis/pull/8826))
- A message sent from Chat to a working agent right after you switched panes, or after Ovis restarted, is no
  longer refused with "The pane is not attached and ready": it waits up to five seconds for the pane's
  terminal and then goes by itself.
  ([#7656](https://github.com/ovis-sh/ovis/pull/7656))
- A message you were writing stays in its box, and a chat stays a chat, when Ovis restarts on Windows
  with herdr-core. Every restart there, so every update, emptied the box and closed the chat. Text still
  goes to Recover unsent text when another herdr really took the other one's place, and Ovis now says
  so. (by @dudedagger42)
  ([#7604](https://github.com/ovis-sh/ovis/pull/7604))
- A chat opened from a link or an alert no longer turns into the terminal while herdr reads no agent in
  the pane for a moment. (by @dudedagger42)
  ([#7604](https://github.com/ovis-sh/ovis/pull/7604))
- After a lost connection an answer shows as soon as there is another one. It could take up to 19 seconds.
  ([#8899](https://github.com/ovis-sh/ovis/pull/8899))
- Each message stands in the chat once, under the device that sent it, also where two devices sent the
  same words or Antigravity leaves out an icon. One that Antigravity keeps until its background jobs
  are over says that it waits, and no longer "Not in the conversation."
  ([#8899](https://github.com/ovis-sh/ovis/pull/8899))
- What you read or have just sent stays where it is: on a phone as a message goes out, under a finger
  that rests or taps there while an answer grows, and as you close a long block of code at the end of
  a chat.
  ([#8899](https://github.com/ovis-sh/ovis/pull/8899))
- The times in a chat that stays open go on: after midnight "11:58 PM" becomes "yesterday".
  ([#8899](https://github.com/ovis-sh/ovis/pull/8899))
- A chat says why it is only the terminal's text and leads there, and that a reply is awaited until an
  agent is seen at work. A device that may only watch sees the plan and the background work again.
  ([#8899](https://github.com/ovis-sh/ovis/pull/8899))
- Commands and skills stand out in the messages you send. In a wide window a line beside the chat for
  each of your messages shows where you are and leads there.
  ([#8899](https://github.com/ovis-sh/ovis/pull/8899))
- Check again on a PC now always checks it. The press could end without a check when an earlier one was still
  waiting and you had signed out and in, the PC had moved to another relay, or its pairing had just been removed.
  ([#7536](https://github.com/ovis-sh/ovis/pull/7536))
- When you press Check again on two PCs, the second no longer waits behind another tab's automatic checks.
  ([#7536](https://github.com/ovis-sh/ovis/pull/7536))
- Questions of Claude Code 2.1.353 and later are cards again: a command, a file change or a web page to allow, a
  plan, **Switch model?**, `/model`, `/effort` and `/goal`. Ovis showed a plain card over old terminal text instead, with
  extra **Enter** and **Esc** answers, and many presses on it did nothing.
  ([#7669](https://github.com/ovis-sh/ovis/pull/7669))
- Claude Code's **Make auto mode your default permission mode?** and **Auto mode can't check actions in this session**
  are cards with Claude's own answers, and the pane reads as waiting for you. So is the **Do you want to proceed?**
  Claude asks after you stay in auto mode.
  ([#7669](https://github.com/ovis-sh/ovis/pull/7669))
- The plain card for a Claude Code question Ovis does not know takes the first press while a dot blinks above the
  question.
  ([#7669](https://github.com/ovis-sh/ovis/pull/7669))
- An approval of a file taller than the terminal offers its numbered answers.
  ([#7669](https://github.com/ovis-sh/ovis/pull/7669))
- Chat shows the terminal's own Claude Code conversation again on Windows, behind a script that sets
  `CLAUDE_CONFIG_DIR`, in an `hc attach` tab, and while a `claude -p` runs inside. The same goes for several
  conversations in the background.
  ([#8898](https://github.com/ovis-sh/ovis/pull/8898))
- The list of earlier conversations has those kept under `CLAUDE_CODE_PROJECT_DIR_NAME` again. While a command of
  your own, such as a sandbox, runs Claude in a folder, Ovis no longer resumes a conversation there outside of it,
  and says why.
  ([#8898](https://github.com/ovis-sh/ovis/pull/8898))
- On herdr-core, **Clear it and send**, taking back a message that Claude Code did not send, and sending again after a
  cancelled message empty Claude's input box at once. If someone had just typed in that terminal, the clearing keys could
  wait up to three seconds and then delete words typed meanwhile, stop a turn that had just started, or open Claude's
  rewind list. They now go right after one more look at the box, or not at all.
  ([#7526](https://github.com/ovis-sh/ovis/pull/7526))
- When Claude Code's input box changes right before **Clear it and send** empties it, the message can be sent again at
  once. Ovis said that the draft may have been cleared, though no key had gone, and refused the same message for ten
  minutes.
  ([#7526](https://github.com/ovis-sh/ovis/pull/7526))
- When the box changes, or a card opens, right before Ovis takes a cancelled message out of it, the note now says that.
  It said "the sender may no longer send".
  ([#7526](https://github.com/ovis-sh/ovis/pull/7526))
- Chat keeps the running command in place when Claude Code redraws its
  status beneath an answer that has already been saved.
  ([#8847](https://github.com/ovis-sh/ovis/pull/8847))
- A message for a Claude Code that runs background tasks or agents is no longer refused because the counts below its
  input box ("263 background tasks") changed while Ovis checked the box. A queued one now also waits up to a second for
  Claude to finish redrawing before it is typed, as a message sent at once does. (by @brett19)
  ([#7479](https://github.com/ovis-sh/ovis/pull/7479))
- The first message of a new Claude, such as a Collie's or one you type into New workspace, goes by itself once Claude
  is ready, also after a slow start of up to a minute or a question Claude asks first, and while you look at another pane.
  Before, it stayed in the pane and asked you to review it, and Send now could refuse it for good. While it waits, it says
  so: "Waiting for Claude to start…".
  ([#7665](https://github.com/ovis-sh/ovis/pull/7665))
- Chat sends to Claude Code again when a color theme of your own draws the grey words in its empty
  input box in another color. Chat said that the box already held them. A command such as `/compact`
  that you typed in the terminal still stops the send, also where your theme draws it in grey.
  ([#7619](https://github.com/ovis-sh/ovis/pull/7619))
- A Chat message with an invisible character in it, such as the zero-width space that often comes along with text copied
  from a web page, is sent to Claude Code. It stayed in the input box without Enter before, because Claude does not
  draw that character. An emoji made of several is still told from its parts.
  ([#7492](https://github.com/ovis-sh/ovis/pull/7492))
- Chat reads Claude conversations again when `~/.claude/projects` is your own link to a folder of
  yours, such as one on a faster disk. It showed the empty start screen for every Claude pane. (by @vsem-azamat)
  ([#8857](https://github.com/ovis-sh/ovis/pull/8857))
- A long message sent from Chat or the SDK to Claude Code no longer stays in its input box unsent. Ovis
  now reads the box by Claude's own line-breaking rule, so messages with long lines, repeated spaces, tabs or
  accented letters, and messages taller than the box on a small screen, are recognized and sent.
  ([#7425](https://github.com/ovis-sh/ovis/pull/7425))
- A Chat message taller than a low terminal pane is sent to Claude Code in its classic display. Its first rows leave the
  pane at the top there, so the message stayed in the input box without Enter. Ovis now reads those rows from the
  terminal's history, and presses Enter only when the whole box holds exactly the message.
  ([#7506](https://github.com/ovis-sh/ovis/pull/7506))
- Chat follows a Claude Code conversation that `←` moved to the background, once you open it again in the same terminal.
  Before, Chat stayed on the old transcript, and a message sent from it was marked "Not in the conversation".
  ([#7507](https://github.com/ovis-sh/ovis/pull/7507))
- While Claude shows its list of agents, Chat shows the terminal. Of two Claude terminals that both show a moved
  conversation, each chat goes by the words on its own screen.
  ([#7507](https://github.com/ovis-sh/ovis/pull/7507))
- Helpers that Claude Code starts with a name are listed again, can be opened, and the pane tells whether they still
  work. A pane whose command still runs no longer reads Done once another terminal reports to its agent, and a command
  that has ended no longer stays in the list as running.
  ([#8911](https://github.com/ovis-sh/ovis/pull/8911))
- Chat leaves out what you took back with a rewind in Claude Code when a command such as `/context` came first, names
  the model you chose before many `!` commands, opens the `scratchpad/` files that Claude names, and shows what scripts
  of its experimental Code Mode printed.
  ([#8911](https://github.com/ovis-sh/ovis/pull/8911))
- Ovis now starts Claude Code, and reads the model list in the chat's model menu, when Claude is the
  native install in `.local/bin` and that folder is not on the PATH of the panes' shells (Windows):
  it falls back to that file instead of failing with "The term 'claude' is not recognized". A
  `claude` found on the PATH is still the one that runs, and Claude counts as installed in the New
  session list. (by @dudedagger42)
  ([#7429](https://github.com/ovis-sh/ovis/pull/7429))
- A new picture in a Claude session of several gigabytes shows in Chat at once while Claude keeps
  working: it could take up to a minute, or stay empty. (by @brett19)
  ([#7652](https://github.com/ovis-sh/ovis/pull/7652))
- A picture Claude looked at shows in Chat again in a very long session, also while Claude keeps
  working: its preview stayed empty and could not be opened. (by @brett19)
  ([#7608](https://github.com/ovis-sh/ovis/pull/7608))
- Chat no longer jumps up and down while Claude Code runs a command. The terminal's
  `Running 1 shell command…` row was read as part of the reply on every other blink of its dot. (by @osen77)
  ([#8857](https://github.com/ovis-sh/ovis/pull/8857))
- With Claude Code's own panel of changes (`/diff`) open beside it, its questions and approvals have their
  cards, and no card has words of that panel in it. Code in the panel no longer counts as a message that
  you have begun to write, nor does its colour hide one that you have.
  ([#8948](https://github.com/ovis-sh/ovis/pull/8948))
- When a question of Claude Code's is scrolled out of sight, "Show the question" comes up also where the
  last row in sight is a line across the view.
  ([#8953](https://github.com/ovis-sh/ovis/pull/8953))
- A message is no longer refused with "Claude selection changed during the foreground read" because two of Ovis's own
  looks at a Claude Code tab overlapped, in that tab or in any other. Ovis looks again. If the look after the paste
  of a message meant only for an agent still fails, the answer says that the text is in the terminal's input line and
  was not sent.
  ([#7488](https://github.com/ovis-sh/ovis/pull/7488))
- A message to Claude Code is no longer refused now and then because Ovis read the small file where Claude keeps its own
  state while Claude was writing it. Ovis now reads that file again.
  ([#7502](https://github.com/ovis-sh/ovis/pull/7502))
- A Chat message to Claude Code is no longer refused, or left in the input box without Enter, when Claude saves its own
  state in the same moment. It does so several times a turn, and once more when it names a new conversation, about when
  its first reply ends.
  ([#7492](https://github.com/ovis-sh/ovis/pull/7492))
- The first message right after Claude Code starts is sent. Before, it could be refused because the conversation had
  "changed". While Claude is still starting, the message says so.
  ([#7492](https://github.com/ovis-sh/ovis/pull/7492))
- A Chat message, or the first prompt of a delegated task, is no longer refused or left in Claude Code's input box
  because Claude was redrawing its screen at that moment. Ovis looks again for up to a second. If Claude still shows
  something else, the same refusal comes up to a second later than before.
  ([#7400](https://github.com/ovis-sh/ovis/pull/7400))
- Ovis presses Enter in Claude Code only once Claude's input shows the message, also for a queued one. An empty input
  box, or none on the screen, was enough before.
  ([#7400](https://github.com/ovis-sh/ovis/pull/7400))
- On Linux and macOS, the context ring in the message box shows for a Claude Code started from the new
  screens too, where Claude Code has a status line of yours. It was missing however full the context
  was. Your status line draws as before, and a change to it shows in a running session.
  ([#8840](https://github.com/ovis-sh/ovis/pull/8840))
- The context ring no longer goes missing from an open chat that is read at the moment Claude Code
  draws its status line.
  ([#8840](https://github.com/ovis-sh/ovis/pull/8840))
- A chat message sent to a working Claude Code right after another one is no longer refused because
  the input box still shows the first. (by @adnankassem)
  ([#8857](https://github.com/ovis-sh/ovis/pull/8857))
- Chat no longer refuses a message to Claude, by chance and most often on a busy PC, saying that the
  pane's terminal or agent session changed when nothing had.
  ([#7593](https://github.com/ovis-sh/ovis/pull/7593))
- A Chat message to a Claude Code that needs more than a second to show it, as on a busy PC, is sent again instead of being
  left in the input box. Ovis waits up to five seconds for the message to appear there before it leaves it without Enter.
  ([#7655](https://github.com/ovis-sh/ovis/pull/7655))
- Chat no longer shows "Background task ended" for a Claude subagent that only waits for its own
  background work. The card comes when the subagent ends, with its report, also for a subagent that
  Claude asked again: its later reports were missing before. (by @brett19)
  ([#7591](https://github.com/ovis-sh/ovis/pull/7591))
- Chat no longer shows a saved Claude reply again, on and off, while a command runs under it or after
  Claude Code shortened it on its screen. (by @jlapenna)
  ([#8976](https://github.com/ovis-sh/ovis/pull/8976))
- Answering Claude Code's "Trust this folder?" card from the chat no longer fails with "The
  interactive prompt changed". Claude draws that check before it has a session, so Ovis had no
  session to pin the answer to and refused it; it now pins the pane's one Claude process instead,
  and still refuses when another process, a named session or a changed dialog is in front.
  (by @dudedagger42)
  ([#7428](https://github.com/ovis-sh/ovis/pull/7428))
- "Send it" and "Take it back" now work for a Claude Code message with a space or a tab before a line break. Ovis
  said that it could not verify the pasted message, although Claude's input box held exactly that text.
  (by @dudedagger42)
  ([#7487](https://github.com/ovis-sh/ovis/pull/7487))
- New work at the address of a pull request whose repository is cloned first begins every time. Now and
  then it ended with "fatal: invalid reference: refs/pull/…" after the clone, until one pressed again.
  ([#8416](https://github.com/ovis-sh/ovis/pull/8416))
- An answer of Codex that quotes `<oai-mem-citation>` in a code block or in a list is shown to its end.
  Everything after that tag was missing from Chat.
  ([#8892](https://github.com/ovis-sh/ovis/pull/8892))
- Chat names the model and the effort of a new Codex in Fast mode before its first answer.
  ([#8892](https://github.com/ovis-sh/ovis/pull/8892))
- Codex's limits show within 5 seconds, not 15, when OpenAI does not say until when limit resets are good.
  ([#8892](https://github.com/ovis-sh/ovis/pull/8892))
- A file that Codex cites in an answer is a link that opens it, no longer `:codex-file-citation{…}`.
  ([#8892](https://github.com/ovis-sh/ovis/pull/8892))
- "Yes, and don't ask again for these files" on a file change of Codex works from Chat where Codex
  runs on Ovis's own app server. It was refused with "The question on screen changed".
  ([#7699](https://github.com/ovis-sh/ovis/pull/7699))
- Answering a question Codex asks while it goes on working no longer fails now and then with "The
  question on screen changed". Codex counts the seconds it has worked, and when the count moved on while
  Ovis checked which conversation the terminal shows, Ovis took it for another screen.
  ([#7699](https://github.com/ovis-sh/ovis/pull/7699))
- Chat of a working Codex no longer goes empty for a moment while Codex runs commands and writes.
  ([#7630](https://github.com/ovis-sh/ovis/pull/7630))
- Chat stays in a Codex conversation while you type in its terminal, while Codex asks whether it may run
  a command and while a list is open there. It showed the terminal's text until all of that was gone.
  ([#8884](https://github.com/ovis-sh/ovis/pull/8884))
- Chat finds the conversation of a Codex that npm's launcher or a script has started, on Windows and with
  an older Node.js, and of one on an app server you run yourself (`codex --remote`), also with several tabs
  on that server.
  ([#8884](https://github.com/ovis-sh/ovis/pull/8884))
- Chat no longer shows another Codex conversation of the folder because a tool prints it.
  ([#8884](https://github.com/ovis-sh/ovis/pull/8884))
- `/status`, a second Codex in the same terminal, `codex resume` with options before the ID and a Windows
  folder that is written in other letters no longer leave Chat with the terminal's text.
  ([#8884](https://github.com/ovis-sh/ovis/pull/8884))
- On macOS and Windows too, a `thread-id` that Codex cuts with "…" identifies the conversation when the shared
  daemon of its own Codex home holds it.
  ([#7547](https://github.com/ovis-sh/ovis/pull/7547))
- Chat no longer takes a Codex conversation whose thread was closed, or taken over by another Codex, while Chat
  looked it up.
  ([#7547](https://github.com/ovis-sh/ovis/pull/7547))
- Codex Chat no longer loses the conversation after **Default status line** is chosen in Codex's
  `/statusline`. Ovis now reads `status_line_provider = "default"` as Codex's own line, so the
  `thread-id` shown there identifies the conversation as before.
  ([#7441](https://github.com/ovis-sh/ovis/pull/7441))
- On herdr 0.9.3, a Codex that has come to rest no longer stays under **Status unknown** where it sets
  no terminal title, or that herdr could not fetch its newer rules. It is told as done, with its last
  words, or as failed, with the reason, where an error ended its turn, and alerts call for both.
  ([#8939](https://github.com/ovis-sh/ovis/pull/8939))
- The alert for the end of a long turn also comes where, for a while before, nobody knew whether the
  agent was still working.
  ([#8939](https://github.com/ovis-sh/ovis/pull/8939))
- Codex on a Windows PC that this PC's herdr-core reaches takes a follow-up while it works and a reply to a
  quoted line from Chat, and an SDK `sessions.send` without a target. They were refused with "No agent is in front of
  this pane now". Once Codex has ended there, a message is no longer taken into the queue either.
  ([#7661](https://github.com/ovis-sh/ovis/pull/7661))
- With `OVIS_CODEX_SHELL=1` on Windows, a message sent at once with a picture, an `@file`, a `$skill` or a slash
  command no longer stays in Codex's input box while Chat says it was sent.
  ([#7661](https://github.com/ovis-sh/ovis/pull/7661))
- "Clear it and send" on a draft in Claude Code's box says why it was refused when nothing was typed, and no longer
  that the draft may have changed.
  ([#7661](https://github.com/ovis-sh/ovis/pull/7661))
- With several Codex agents at work in one folder, Ovis read a megabyte of each one's conversation
  at every line any of them wrote, to tell which conversation each terminal is in. It reads the new
  lines now.
  ([#8564](https://github.com/ovis-sh/ovis/pull/8564))
- Closing Codex no longer leaves its temporary `ovis-codex-…` folder behind now and then.
  ([#7448](https://github.com/ovis-sh/ovis/pull/7448))
- Opening a named Codex fork whose prompt mentions the parent thread no longer hides the
  original chat and its clickable links. (by @jlapenna)
  ([#8854](https://github.com/ovis-sh/ovis/pull/8854))
- Messages go out again to a Codex whose `sessions` folder is a link, as where two accounts share their
  conversations. Each one after the first was refused, because the terminal had gone on to another conversation. (by @Yoonwoo-Ha)
  ([#8977](https://github.com/ovis-sh/ovis/pull/8977))
- With a long history of Codex conversations, Ovis stops for less long after it starts and at each look at a Codex session:
  it no longer reads most of Codex's list of them to find a few.
  ([#8173](https://github.com/ovis-sh/ovis/pull/8173))
- The chat of a Codex pane no longer loses its conversation for a moment when Codex closes some
  other file just then.
  ([#8571](https://github.com/ovis-sh/ovis/pull/8571))
- Chat answers a question waiting in Codex's queue when you gave Codex another shortcut for it, such as
  Alt+Q: Ovis presses the key Codex shows, both to open the question and to go back to the main prompt.
  It takes Alt with a letter or digit, and an arrow with Ctrl, Shift or Alt; with any other key, answer
  the question in the terminal. (by @gpayer)
  ([#7607](https://github.com/ovis-sh/ovis/pull/7607))
- Ovis no longer reads all of a long Codex conversation again each time it looks at it. With
  several Codex agents at work it read gigabytes a minute, held gigabytes of memory and kept more
  than one processor core busy; it now reads the end of each conversation and what is new in it.
  A Codex chat opens with its newest messages, and the earlier ones come as one scrolls up.
  ([#8564](https://github.com/ovis-sh/ovis/pull/8564))
- Chat finds the conversation of a Codex tab started with `codex --remote` on an app server of the same
  PC, also when several tabs share that server or were started in another folder. It often showed only
  recent terminal output. This works on Linux, and on a Mac for a server on a `unix://` address. (by @satelite54 and @dudedagger42)
  ([#7640](https://github.com/ovis-sh/ovis/pull/7640))
- Chat keeps the conversation of a Codex tab while another Codex tab is working or after you interrupted
  a turn there, as long as the last question and a reply to it are on the screen and no other open
  conversation has the same question. (by @satelite54 and @dudedagger42)
  ([#7640](https://github.com/ovis-sh/ovis/pull/7640))
- Chat of a Codex with a side chat open shows the chat that is in front in the terminal, also in a
  narrow pane, while an agent works and with `--no-alt-screen`. It was empty most of that time.
  ([#7649](https://github.com/ovis-sh/ovis/pull/7649))
- A message reaches the Codex chat it was written in. After a switch between the main chat and a side
  chat in the terminal, Ovis no longer sends it to the other one, and it no longer loses a message
  sent while Codex asks whether to archive a side chat.
  ([#7649](https://github.com/ovis-sh/ovis/pull/7649))
- Chat follows the focused column of Codex's `/btw` and `/side` split again, for the layout Codex has drawn
  since 0.171, instead of falling back to the terminal's text.
  ([#7455](https://github.com/ovis-sh/ovis/pull/7455))
- On a short or narrow terminal, a `thread-id` that Codex cuts with "…" still identifies the conversation when it
  fits only one, held by this Codex process or, on Linux, by the shared daemon of its own Codex home.
  ([#7455](https://github.com/ovis-sh/ovis/pull/7455))
- On Linux, Chat keeps showing the Codex conversation and its links while Codex holds
  its SQLite maintenance lock alongside the launcher lock. (by @jlapenna)
  ([#8854](https://github.com/ovis-sh/ovis/pull/8854))
- A new Claude Code that opens with a question on Herdr, such as its offer to make auto mode the
  default, no longer fails its task. The task waits until you answered, then sends itself.
  ([#7667](https://github.com/ovis-sh/ovis/pull/7667))
- `ovis sdk follow` no longer tells an agent to open a second tab when a task could not be sent to
  the first one. It names the next step in that same tab.
  ([#7667](https://github.com/ovis-sh/ovis/pull/7667))
- The `ovis-workspace` skill and its guides say where a tab's name is, use an agent in their
  examples that can take a task, and say what each refusal of a task means.
  ([#7667](https://github.com/ovis-sh/ovis/pull/7667))
- Codex started from a shell with Ovis following its conversation no longer fails to connect now and then
  on a busy PC: its socket is offered only once it takes connections.
  ([#7416](https://github.com/ovis-sh/ovis/pull/7416))
- Chat shows a Codex conversation on Windows again when several Codex tabs work in one folder. It showed
  only recent terminal output, because Codex keeps the lock files of all its tabs in one background
  process and Ovis took none of them for the tab's own. When two conversations read the same on screen,
  Chat still says that it cannot tell. (by @satelite54)
  ([#7605](https://github.com/ovis-sh/ovis/pull/7605))
- Chat also finds the Codex conversation when the answer is taller than the terminal and Codex keeps
  the question in the top row. (by @satelite54)
  ([#7605](https://github.com/ovis-sh/ovis/pull/7605))
- Chat no longer loses the conversations of two Codex tabs in one folder while a Codex tab or a
  `codex exec` run works in another folder.
  ([#7605](https://github.com/ovis-sh/ovis/pull/7605))
- Ovis on Windows no longer stands still for a moment each time it looks which conversation a Codex or
  Antigravity tab has open. (by @dudedagger42)
  ([#7605](https://github.com/ovis-sh/ovis/pull/7605))
- On Windows, Chat finds the conversation of a Codex started with npm's `codex.cmd` from PowerShell or with
  a script of your own, also when that tab started Codex's background process. (by @dudedagger42)
  ([#7674](https://github.com/ovis-sh/ovis/pull/7674))
- On Windows, a message you send to Codex no longer stays in its input box while Ovis says it was sent. Ovis now presses Enter
  once Codex shows the whole message, and says so when the message did not go. (by @dudedagger42)
  ([#7501](https://github.com/ovis-sh/ovis/pull/7501))
- On Windows, a Codex chat can stay open while the same process holds its own subagents’ conversation files. (by @dudedagger42)
  ([#8860](https://github.com/ovis-sh/ovis/pull/8860))
- A message or a terminal input line for Codex on another Windows PC, reached through this PC's herdr-core, no longer
  stays in Codex's input box while Ovis says it was sent. When Codex has ended there, a message is refused and not
  typed into the shell.
  ([#7557](https://github.com/ovis-sh/ovis/pull/7557))
- On Windows, with Codex's Side Chat open, a Chat message goes to the main conversation only, and is refused while the
  Side Chat has the keyboard. A line from the terminal's own input line goes to the one that has the keyboard.
  ([#7557](https://github.com/ovis-sh/ovis/pull/7557))
- On Windows, a line you send to Codex from the terminal's own input line no longer stays in Codex's input box while Ovis
  says it was sent. Its Enter now waits until Codex shows the line.
  ([#7524](https://github.com/ovis-sh/ovis/pull/7524))
- On a slow PC or a slow connection, a file in the editor or the viewer gets its colours, and a
  Markdown file its preview, also when the part of Ovis that draws them takes over two seconds to
  load. The file used to stay plain, and the viewer could call it too long to highlight.
  ([#7644](https://github.com/ovis-sh/ovis/pull/7644))
- On a phone, a Korean syllable or a word that the keyboard still composes stands in the terminal where it is typed,
  also in the input of an agent that draws a cursor of its own and in rows folded to the width of the phone. It stood
  at the right end of the row. One that goes past the end of a row goes on in the next, and one before which the
  agent begins a new line is no longer there twice for a moment.
  ([#8151](https://github.com/ovis-sh/ovis/pull/8151))
- The composer's usage badge shows the account the pane's Claude is signed in to, not the first one listed. With
  several Claude accounts on a PC and none known for a pane, it shows no badge. (by @dudedagger42)
  ([#7544](https://github.com/ovis-sh/ovis/pull/7544))
- A page on another port of the same host can no longer sign a device out of Ovis.
  ([#8987](https://github.com/ovis-sh/ovis/pull/8987))
- On Windows, installing an update of Ovis no longer fails where another program's `tar`, such as Git's, comes
  first on the PATH.
  ([#8934](https://github.com/ovis-sh/ovis/pull/8934))
- The `/` menu of a Devin that runs with a home folder of its own takes the skills of a project from up to that folder,
  and no longer from up to the home folder of Ovis.
  ([#8942](https://github.com/ovis-sh/ovis/pull/8942))
- The `/` menu of an OpenCode whose settings folder was moved with `XDG_CONFIG_HOME` has the commands and skills from
  there again, also where Ovis itself runs without that.
  ([#8942](https://github.com/ovis-sh/ovis/pull/8942))
- A terminal screen full of Korean, Japanese or Chinese is drawn as promptly as one in English when an
  agent keeps redrawing it. It was taken for a flood of output about three times too early.
  ([#7617](https://github.com/ovis-sh/ovis/pull/7617))
- Chat's model menu offers Claude Code's reasoning levels before the first message, and shows the
  model and effort Claude's own start screen names. Before, there was no Reasoning choice until
  Claude had answered once (herdr-core), and the model's name was missing once an effort was set. (by @dudedagger42)
  ([#7636](https://github.com/ovis-sh/ovis/pull/7636))
- After `/effort auto` in Claude Code, Chat no longer shows the level set before it as the one in
  force, nor says a pick of that level was applied without sending it.
  ([#7636](https://github.com/ovis-sh/ovis/pull/7636))
- A plain shell you close no longer alerts "terminal ended", as an alert, a card in the app or a sound. Only a terminal
  an agent runs or ran in does.
  ([#7586](https://github.com/ovis-sh/ovis/pull/7586))
- The line a phone shows when it cannot read an alert says "Ovis needs you" instead of herdr's name.
  ([#7586](https://github.com/ovis-sh/ovis/pull/7586))
- Escape reaches a terminal, or leaves the field for a new name, at once also while the pointer rests
  on a link in a chat beside it. It only closed the address that is shown there, and had to be pressed
  again.
  ([#8964](https://github.com/ovis-sh/ovis/pull/8964))
- Escape in the field for a new name leaves the old one at once, also while the pointer rests on the pull
  requests of a row in the list. It only closed the card with those, and had to be pressed again.
  ([#8960](https://github.com/ovis-sh/ovis/pull/8960))
- In your own Chrome, a press that an agent had given up no longer happens later, when a computer that was busy or asleep
  goes on. An agent that then pressed once more could have ordered or posted twice.
  ([#8873](https://github.com/ovis-sh/ovis/pull/8873))
- The Ovis extension answers at once on a busy computer. Chrome gave it the least of the processor. It asks for one more
  permission for that (`offscreen`), of which Chrome shows no warning.
  ([#8873](https://github.com/ovis-sh/ovis/pull/8873))
- A file open beside a pane comes back by itself after its request was lost, instead of saying that the
  PC is not reachable until Check again is pressed.
  ([#7670](https://github.com/ovis-sh/ovis/pull/7670))
- A double-click on a file in the list beside a pane opens the file without selecting a word of it.
  ([#7670](https://github.com/ovis-sh/ovis/pull/7670))
- Another tab of a file stands there at once, and no longer slides in from the side.
  ([#8828](https://github.com/ovis-sh/ovis/pull/8828))
- Files and folders open on Linux also where their disk is mounted a second time at a place this account may not look into. All of them were refused with **This PC does not allow it**. (by @jlapenna)
  ([#8732](https://github.com/ovis-sh/ovis/pull/8732))
- In Firefox a chat could stay blank after the page was loaded again, until you scrolled. It is there now.
  ([#8707](https://github.com/ovis-sh/ovis/pull/8707))
- In Firefox what you copy out of an answer has no longer a new line at each file and link that is named in it.
  ([#8712](https://github.com/ovis-sh/ovis/pull/8712))
- Opening Ovis with a very long agent conversation no longer freezes every terminal: after a start of
  Ovis, the first read of a Claude session of several gigabytes stopped all output and typing for
  seconds, on a busy PC for most of a minute.
  ([#7658](https://github.com/ovis-sh/ovis/pull/7658))
- A terminal found by its name in the list opens when you press it, not the pane you saw last beside
  it. An agent that pauses between two steps keeps its place there, with what herdr's plugins say of it.
  ([#8891](https://github.com/ovis-sh/ovis/pull/8891))
- On a phone, the open tab of a split has the name of the pane you see. A tap on it lists the others,
  and the keyboard stays when you pick one.
  ([#8891](https://github.com/ovis-sh/ovis/pull/8891))
- Recent folders leave out worktrees and temporary ones, **Settings → Shortcuts** turns Alt+Enter off
  again, and lines are darker where your device asks for more contrast.
  ([#8891](https://github.com/ovis-sh/ovis/pull/8891))
- The Pull request tab in Files and the Pull requests list ask for the GitHub CLI only when a repository can be on
  GitHub. For a repository on another host such as Gitee, one with no remote, or a folder outside git, they told you
  to install or sign in to `gh`, which would have changed nothing.
  ([#7597](https://github.com/ovis-sh/ovis/pull/7597))
- A repository whose folder belongs to another account is now named as one git does not trust, with the command that
  makes git trust it. Changes only said "git could not compare these.", and Pull requests found no repository.
  ([#7597](https://github.com/ovis-sh/ovis/pull/7597))
- Chat can read a long Grok conversation. One of more than 16 MB in all could only be seen in the
  terminal; now its newest turns show at once and older ones load as you scroll up.
  ([#7618](https://github.com/ovis-sh/ovis/pull/7618))
- **Close group** closes only the workspaces of its own repository, also after herdr has begun anew.
  ([#8906](https://github.com/ovis-sh/ovis/pull/8906))
- Terminals on herdr open with Hindi, Bengali or Tamil on them, show the cursor of Claude Code in a light
  theme, and say why herdr cannot be started. A page that nobody is at no longer changes their size, and
  a click takes it back.
  ([#8906](https://github.com/ovis-sh/ovis/pull/8906))
- A terminal on herdr opens also in a window whose right edge cuts through a Korean or Chinese letter.
  ([#8906](https://github.com/ovis-sh/ovis/pull/8906))
- On another machine of herdr-core worktrees stand under their repository, pictures and files can be
  attached, and new work can start the agents it has.
  ([#8906](https://github.com/ovis-sh/ovis/pull/8906))
- A new tab opens again on a herdr-core the Herdr app arranges, where it was refused since 0.5.17. It is
  labeled into its workspace; the app's own layout document is not written. (by @jms830)
  ([#8981](https://github.com/ovis-sh/ovis/pull/8981))
- In the chat, code that Hermes runs is shown by its first line, not only as `execute_code`. (by @hump-back)
  ([#8666](https://github.com/ovis-sh/ovis/pull/8666))
- On Linux and macOS, Chat sends to Hermes again at its first start after an update. It said that no
  agent was running in the pane.
  ([#7593](https://github.com/ovis-sh/ovis/pull/7593))
- Hiding the PC you are looking at and closing Settings right away no longer brings the hidden PC back. The address
  could still name it, and the app went back to it as Settings closed.
  ([#7514](https://github.com/ovis-sh/ovis/pull/7514))
- After a start Ovis read a conversation with very long lines (pictures, long tool answers) more than
  twice over while it caught up with the agent's plan. It reads each such line once now.
  ([#8564](https://github.com/ovis-sh/ovis/pull/8564))
- An address that you write in the box for web pages keeps the keyboard when the terminal beside it comes
  later. The rest of it, and Enter, went to the terminal.
  ([#8956](https://github.com/ovis-sh/ovis/pull/8956))
- A row of an open menu that gets other words, as "Changed files" does once their number is known, keeps the
  keyboard and the click that has begun on it.
  ([#8956](https://github.com/ovis-sh/ovis/pull/8956))
- The buttons over a file beside a chat or a terminal keep the keyboard as the file comes.
  ([#8956](https://github.com/ovis-sh/ovis/pull/8956))
- A paste of several megabytes into a terminal on a PC added by its address arrives over a slow
  connection too, instead of ending that connection again and again.
  ([#8244](https://github.com/ovis-sh/ovis/pull/8244))
- Skill discovery now applies ignore rules from a nested folder to matching names further down
  that folder. OpenCode replies keep updating when the service sends events with Windows line
  endings or splits the data across several lines.
  ([#8778](https://github.com/ovis-sh/ovis/pull/8778))
- Plan limits of the accounts signed in on this PC show at once where the Hub is slow or does not answer. They came
  up to 15 seconds late, and so did new ones after a refresh.
  ([#8919](https://github.com/ovis-sh/ovis/pull/8919))
- An account of this PC that you hid by its row of the Hub stays hidden while the Hub does not answer.
  ([#8919](https://github.com/ovis-sh/ovis/pull/8919))
- A link that names only a pane this PC does not have now opens no pane and says so, instead of
  opening another pane where the next text you type would go. (by @dudedagger42)
  ([#7470](https://github.com/ovis-sh/ovis/pull/7470))
- A PC whose herdr-core has other machines added to it (`hc machine add`) no longer waits for them each
  time Ovis reads, splits or closes one of its own panes, so a machine that is far away or asleep does
  not slow this PC's Chat and layout. (by @brett19)
  ([#7480](https://github.com/ovis-sh/ovis/pull/7480))
- In the new screens, the list of agents stands in the groups somebody chose also where Safari opens the page on
  a busy device and the PC tells of them before the list listens.
  ([#8568](https://github.com/ovis-sh/ovis/pull/8568))
- `ovis logout` on a PC that never had its account's list of devices no longer keeps every device out
  until Ovis restarts: adding the PC again, or pairing a device at it, ends that. Until then the
  command says that no device gets in, and why. It also says that the devices it revoked stay out
  after the next `ovis login`, and how each comes back.
  ([#8825](https://github.com/ovis-sh/ovis/pull/8825))
- `ovis status` and `ovis logout` count the devices that use the PC through your account.
  ([#8825](https://github.com/ovis-sh/ovis/pull/8825))
- A message no longer stays in the agent's input line unsent, where it kept the next ones from going too: a
  long one to Oh My Pi, "ok" or "hi" to OpenCode, Grok or Oh My Pi, code with tabs to Hermes, a last line with
  "cancel" in it to Pi, a log with color codes, one that is taller than a small terminal, a command to
  Antigravity while it lists several, or a long one to Codex on Windows.
  ([#8910](https://github.com/ovis-sh/ovis/pull/8910))
- Grok in its minimal display (`grok --minimal`) and an Oh My Pi that draws its own cursor take messages again.
  ([#8910](https://github.com/ovis-sh/ovis/pull/8910))
- A long Claude Code conversation with a command still running in the background is no longer read
  from its first line every few seconds while its agent works: a conversation of several hundred
  megabytes was read whole up to six times in half a minute. It is now read whole at a pace of a
  megabyte a second, and at once when you open its tasks.
  ([#8587](https://github.com/ovis-sh/ovis/pull/8587))
- A long message pasted as text is restored to the message box when the terminal stops before
  submission, and an uncertain submission is never sent a second time automatically.
  ([#8603](https://github.com/ovis-sh/ovis/pull/8603))
- A PC that has paired devices before and lost its device list (`devices.json`) no longer takes itself for a new one. It
  used to open to its network and make paired phones forget it. It now stays closed, says what happened in Settings → PCs &
  devices, and starts a new list only when you pair a device again at the PC itself or add the PC to your account.
  ([#7611](https://github.com/ovis-sh/ovis/pull/7611))
- A device that could not be removed because the disk took no write can now be removed with a second try. It stays locked
  out and listed until then. Before, the second try found no such device, and no device could connect until Ovis restarted.
  ([#7611](https://github.com/ovis-sh/ovis/pull/7611))
- On a phone whose screen is so low that the only tab has no row, choosing another pane of that tab in the
  page's menu while you write keeps the keyboard up: you go on writing in that pane.
  ([#8924](https://github.com/ovis-sh/ovis/pull/8924))
- When a phone app does not trust the home folder of a Mac it reaches over SSH, because of an access list
  entry for an account that no longer exists, or for a group with a space in its name, it now gives the
  command that removes the list. The command it named changed nothing. Such an entry that only allows
  reading no longer stops the connection.
  ([#7634](https://github.com/ovis-sh/ovis/pull/7634))
- On a Mac without git the new screens say so. Before this a clone was offered there, and failed with
  a line in English. With herdr-core, Ovis no longer starts git every few seconds on such a Mac,
  which can bring up macOS's window that offers to install the developer tools.
  ([#8414](https://github.com/ovis-sh/ovis/pull/8414))
- Work at the address of a repository no longer clones to the wrong PC: for a PC that was added with
  `hc machine add` it was looked up and cloned on the PC that Ovis runs on. The form now says that
  this does not work on such a PC yet.
  ([#8414](https://github.com/ovis-sh/ovis/pull/8414))
- **Five or more windows of one PC**: they no longer push each other's connection out again and again. Four stay connected; a window in the background waits until you open it, and one on screen says that the PC is open in too many windows, with a button to use it there.
  ([#7579](https://github.com/ovis-sh/ovis/pull/7579))
- **Reloading a page**: the connection an earlier page left behind now makes room first, not another window that is in use.
  ([#7579](https://github.com/ovis-sh/ovis/pull/7579))
- On Linux, the first Korean, Japanese or Chinese syllable typed after you marked text in a terminal with the mouse is
  no longer lost, and a period typed with an input method no longer deletes what you typed before it.
  ([#7949](https://github.com/ovis-sh/ovis/pull/7949))
- A double-click on the right half of a word's last letter in a terminal now marks that word. It used to mark the
  blank after it.
  ([#7949](https://github.com/ovis-sh/ovis/pull/7949))
- The masked field for a password asked in the terminal no longer goes away by itself when the
  program writes its line break a moment after the question.
  ([#7644](https://github.com/ovis-sh/ovis/pull/7644))
- The pull request window now tracks queued merges across reloads and shows when a request is
  waiting, blocked, removed from the queue or confirmed merged.
  ([#8744](https://github.com/ovis-sh/ovis/pull/8744))
- The file viewer keeps the sign-ins of more programs and of further accounts closed.
  ([#8987](https://github.com/ovis-sh/ovis/pull/8987))
- A tab opened by another terminal can move to Other terminals while its parent stays open. (by @jlapenna)
  ([#8736](https://github.com/ovis-sh/ovis/pull/8736))
- After you accept the suggestion to move to herdr-core, the move's own dialog opens, so you see which panes
  it waits for and can cancel it there.
  ([#7628](https://github.com/ovis-sh/ovis/pull/7628))
- The suggestion to move to herdr-core goes away when a move is started, or the suggestion answered, on another device.
  ([#7628](https://github.com/ovis-sh/ovis/pull/7628))
- A muted terminal stays muted when it moves to another tab or workspace. A new terminal that gets the number of one that is gone no longer starts muted.
  ([#7584](https://github.com/ovis-sh/ovis/pull/7584))
- Mute alerts on a terminal of another PC of your account is now saved on that PC, which sends its alerts, so they stop. A PC too old to keep mutes no longer offers it.
  ([#7584](https://github.com/ovis-sh/ovis/pull/7584))
- A muted terminal stays muted when Herdr starts again, for an update or with the PC. Closing the last terminal takes its
  mute with it, so no new terminal starts muted in its place.
  ([#7653](https://github.com/ovis-sh/ovis/pull/7653))
- Grok, Gemini, Gajae Code and omp up to 19.2 carry out the command that you sent, or none. Before, a
  name that they do not have could run another one: `/save` in Grok turned on `/always-approve`, with
  no more questions before it acts.
  ([#8962](https://github.com/ovis-sh/ovis/pull/8962))
- A message to an OpenCode 1 that is at work goes in. Before, it stayed in the input line.
  ([#8962](https://github.com/ovis-sh/ovis/pull/8962))
- A message to Grok that ends in a word like `/app` arrives as you wrote it. Before, Grok could make
  one of its commands of that word: "What is in /app" became "What is in /always-approve".
  ([#8962](https://github.com/ovis-sh/ovis/pull/8962))
- The first finish or question of a new conversation (`/clear`, `/new`, `/resume`) no longer goes without its
  notification when Ovis reads the pane list before the notification is due. A Codex turn read while it still worked
  lost it for good.
  ([#7465](https://github.com/ovis-sh/ovis/pull/7465))
- A finish right before a `/clear` is still notified. When the conversation changed since, the notification names the
  folder and tab, not a conversation.
  ([#7465](https://github.com/ovis-sh/ovis/pull/7465))
- In the phone apps a sign-in that you call off yourself is no longer told as failed, and iOS asks for
  "Ovis" there. Signing in at app.ovis.sh says so where the account service cannot be reached, and
  signing out works on your device then too.
  ([#8609](https://github.com/ovis-sh/ovis/pull/8609))
- The first page of app.ovis.sh and the phone apps, and the account on it, can be scrolled: on a small
  phone, or one on its side, "Delete account" and the field for an address were out of reach.
  ([#8672](https://github.com/ovis-sh/ovis/pull/8672))
- Where a newer device may not remove an older one, the account says so instead of "Try again".
  ([#8672](https://github.com/ovis-sh/ovis/pull/8672))
- On app.ovis.sh the first page of the new screens asks the browser to keep your pairings and your
  sign-in, says so where a browser has cleared them, and tells you in Safari on an iPhone or iPad to
  add Ovis to the Home Screen so that a pairing stays.
  ([#8583](https://github.com/ovis-sh/ovis/pull/8583))
- A new tab in a folder that is there but that this account may not open now says that the folder
  cannot be opened. It used to open in the home folder without a word. A folder that is gone still
  opens the tab at home.
  ([#7616](https://github.com/ovis-sh/ovis/pull/7616))
- In the new screens **Revoke all** says that nothing was revoked where the PC could not save it, and a
  device that may only watch has no **Sign in again** in the usage limits, which the PC would refuse.
  ([#8459](https://github.com/ovis-sh/ovis/pull/8459))
- In the new screens a PC that you hide in the settings while you look at it is left once these are closed.
  ([#8459](https://github.com/ovis-sh/ovis/pull/8459))
- A menu that is opened while the web page beside a chat is still coming stays open.
  ([#8700](https://github.com/ovis-sh/ovis/pull/8700))
- On herdr-core a page that stands beside an empty terminal is handed back to the agent that opened it.
  ([#8700](https://github.com/ovis-sh/ovis/pull/8700))
- New work at an address says right below it that only the repository can be opened, and keeps
  describing what was sent while it starts.
  ([#8406](https://github.com/ovis-sh/ovis/pull/8406))
- A press on the choice of the agent in New work opens it also in the moment in which the agents of the PC come (Safari).
  ([#8623](https://github.com/ovis-sh/ovis/pull/8623))
- OmO and Antigravity show when they are ready for a message, though jobs of theirs go on in the
  background. A watch can wake them again without repeating the completion alert.
  Update both the page and the PC sending alerts to avoid duplicate notices from older versions.
  ([#8443](https://github.com/ovis-sh/ovis/pull/8443))
- On Windows with herdr 1, New work in the new screens starts the agent every time. Often the new terminal opened with
  nothing in it and an error, as Ovis asked about its shell before that was running.
  ([#8391](https://github.com/ovis-sh/ovis/pull/8391))
- On Windows, the first message you write in New work now goes to the agent as it starts, from PowerShell too. It used
  to stay behind as not delivered.
  ([#8391](https://github.com/ovis-sh/ovis/pull/8391))
- On Windows, making a file under the name of another file now says that something of this name is there already.
  ([#8391](https://github.com/ovis-sh/ovis/pull/8391))
- Chat messages to Antigravity go again after a swarm was used in its conversation. Before, each was
  refused with "the terminal shows another view", and the list did not tell whether it worked.
  ([#8601](https://github.com/ovis-sh/ovis/pull/8601))
- On herdr an Antigravity pane is called by its conversation, without "Antigravity CLI" or how many
  conversations need you before it.
  ([#8626](https://github.com/ovis-sh/ovis/pull/8626))
- An alert that you open after Ovis was closed on an iPhone's home screen leads to its own terminal and
  not to the last one you looked at.
  ([#8481](https://github.com/ovis-sh/ovis/pull/8481))
- On an Android phone the last word of a long paste that became a file is no longer written into the box
  again with the next letter, as Samsung's keyboard did. (by @Yoonwoo-Ha)
  ([#8771](https://github.com/ovis-sh/ovis/pull/8771))
- In the phone app, on the page of a PC that is reached by its address, alerts are turned on and off and tried in the new
  settings and by the bell, as on app.ovis.sh.
  ([#8589](https://github.com/ovis-sh/ovis/pull/8589))
- The first page of app.ovis.sh and the phone apps says again which of your PCs is on.
  ([#8612](https://github.com/ovis-sh/ovis/pull/8612))
- In the new screens a paste that the browser blocks says that its settings for this site allow it.
  ([#8612](https://github.com/ovis-sh/ovis/pull/8612))
- In the new screens a phone's Back no longer leaves the chat when it comes while the search you chose, or the
  question before something is closed, is still loading: it calls that off.
  ([#8361](https://github.com/ovis-sh/ovis/pull/8361))
- In the new screens the chat of an agent that a restart stopped is always back after "Restore", and the line with
  the words an agent was started with comes without a wait when the PC was slow to confirm them.
  ([#8361](https://github.com/ovis-sh/ovis/pull/8361))
- A chat message that begins with `!` goes to the agent as words. Claude Code, Codex, Pi and OmO ran
  it as a shell command without asking. Where Ovis does not know that an agent takes it as words, the
  message is not sent, and says so.
  ([#8594](https://github.com/ovis-sh/ovis/pull/8594))
- In the new screens on a PC, Files, a file or a web page that you press while the part that shows it could not be loaded
  now says so and lets you try again. Before, nothing happened.
  ([#8708](https://github.com/ovis-sh/ovis/pull/8708))
- A terminal of the new screens no longer says "Opening the terminal…", "Waiting for the PC to confirm input…" or
  "Connection lost" where the PC is only busy for a moment: what is over within three seconds is told by no word.
  ([#8578](https://github.com/ovis-sh/ovis/pull/8578))
- Whoever comes back to the page is told that the connection of a terminal is lost only where it is: the terminal is
  asked first, and stays as it stood.
  ([#8578](https://github.com/ovis-sh/ovis/pull/8578))
- In the new screens two panes that change places no longer change back where the connection breaks in that very moment and
  the browser sends the request a second time.
  ([#8726](https://github.com/ovis-sh/ovis/pull/8726))
- What changed stays in sight while its PC is off or the connection is lost, and says so to whoever opens it only then. It is read again as soon as the PC is back.
  ([#8677](https://github.com/ovis-sh/ovis/pull/8677))
- A chat that was read deep in a long answer keeps its place over a reload while the page's letters are still on their
  way, and as they come: the line went out of sight for a moment, on a slow line for longer.
  ([#8494](https://github.com/ovis-sh/ovis/pull/8494))
- A file chosen with the arrow keys behind @ in the message box stays the chosen one when the PC answers
  with a new list. Enter could put another file into the message.
  ([#8596](https://github.com/ovis-sh/ovis/pull/8596))
- What is written for other work while a repository is being cloned stays when the clone ends.
  ([#8408](https://github.com/ovis-sh/ovis/pull/8408))
- The question whether to close a tab or a pane goes away once another PC is shown. It stayed where
  both PCs had a tab of the same number, and a yes then closed the one of the other PC.
  ([#8539](https://github.com/ovis-sh/ovis/pull/8539))
- Codex 0.180 takes messages right after a new conversation has begun also in a terminal of many colours,
  where its dots drift over the ground of its line. Messages sent behind a `/new` were refused there. (by @Yoonwoo-Ha)
  ([#8760](https://github.com/ovis-sh/ovis/pull/8760))
- Codex 0.180 takes messages right after a new conversation has begun, while its dots drift over the
  screen. They were refused for about 15 seconds.
  ([#8652](https://github.com/ovis-sh/ovis/pull/8652))
- A message from the chat no longer goes into the editor or shell that Codex opened in the terminal with
  Ctrl+G. The chat says that the terminal shows another view, and keeps the message.
  ([#8738](https://github.com/ovis-sh/ovis/pull/8738))
- A message from the chat no longer goes into Codex's search of earlier messages (Ctrl+R). The chat says that the terminal
  shows another view, and keeps the message.
  ([#8798](https://github.com/ovis-sh/ovis/pull/8798))
- A message sent to Codex behind a `/new` or `/clear` that still waits for the turn to end is no longer
  lost. It goes to the new conversation once that is there, and until then the chat says that it waits. (by @Yoonwoo-Ha)
  ([#8652](https://github.com/ovis-sh/ovis/pull/8652))
- A `/new` or another command sent while Codex works on the first message of a conversation goes into its
  queue. Often it stayed in Codex's line without being sent, and what came behind it was refused. (by @Yoonwoo-Ha)
  ([#8769](https://github.com/ovis-sh/ovis/pull/8769))
- The chat of a Codex conversation that was gone back in keeps what was said before that point. With the
  next message everything before it was gone from the chat, though Codex still had it. (by @Yoonwoo-Ha)
  ([#8854](https://github.com/ovis-sh/ovis/pull/8854))
- Collie: a file of keys is known by its name, such as `secrets.json`, `token.txt` or `.envrc`: it reads none by itself any more, and asks before a command or a change that names one, also where it is to do all without a question.
  ([#8699](https://github.com/ovis-sh/ovis/pull/8699))
- Collie: the menu at the shield says what is really held back: it asks where a place of keys is named, and cannot stop what a program opens by itself.
  ([#8674](https://github.com/ovis-sh/ovis/pull/8674))
- What you mark in a file or in code in the very moment in which its colours come stays marked as well, and is copied as it stands.
  ([#8597](https://github.com/ovis-sh/ovis/pull/8597))
- In the new screens **Settings → PCs & devices → Connect** leads to a QR code on a PC without
  Tailscale too: it offers the Ovis relay, says what turning it on changes, and leads through Tailscale's
  steps on request. Where a phone cannot be connected it says why, instead of only showing a code.
  ([#8409](https://github.com/ovis-sh/ovis/pull/8409))
- Where the browser refuses a copy late, what you type meanwhile stays where you type it.
  ([#8646](https://github.com/ovis-sh/ovis/pull/8646))
- In the new screens, a mark in a terminal is copied by itself only where herdr does that too: with `copy_on_select = false`
  in herdr's own settings it stays marked, and Ctrl+C or Copy takes it.
  ([#8487](https://github.com/ovis-sh/ovis/pull/8487))
- In the new screens quotes or lists that stand more than 200 deep in each other are shown as they were
  written, with the rest of the file or the answer around them. Safari could report an error for them.
  ([#8518](https://github.com/ovis-sh/ovis/pull/8518))
- In the new screens an agent, a workspace or a tab that you drag right after the page has opened comes along with the
  mouse as well. Before, nothing happened until you let go of it and tried again.
  ([#8705](https://github.com/ovis-sh/ovis/pull/8705))
- An agent that is locked is closed from nowhere in the new screens either: no menu, key, cross or
  middle click ends its pane, tab, group or workspace, and each says why. Its menu locks a pinned agent
  and unlocks it. What was locked before on this PC stays locked.
  ([#8441](https://github.com/ovis-sh/ovis/pull/8441))
- On Linux a middle click anywhere on a tab closes it and pastes nothing.
  ([#8441](https://github.com/ovis-sh/ovis/pull/8441))
- The question before a worktree is deleted says how many agents end with it.
  ([#8441](https://github.com/ovis-sh/ovis/pull/8441))
- In the app of an iPhone's home screen the title of a link's menu is not marked any more where it rises
  under the finger.
  ([#8441](https://github.com/ovis-sh/ovis/pull/8441))
- At the first visit the right button on an agent, a workspace, a tab or a terminal opens its menu also in the first seconds,
  before the part of the page that has the menu is here. The browser showed its own.
  ([#8595](https://github.com/ovis-sh/ovis/pull/8595))
- The new screens tell again when a terminal ended by itself, and when all terminals of a PC stopped
  at once, also while no page of Ovis is in sight. They follow the choice for finished work.
  ([#8580](https://github.com/ovis-sh/ovis/pull/8580))
- In the new screens a long Markdown file no longer holds up the page: it is laid out part by part,
  and its source is shown where that would take too long.
  ([#8435](https://github.com/ovis-sh/ovis/pull/8435))
- In the new screens a search in a folder says why it failed, and not always that there is no file.
  ([#8435](https://github.com/ovis-sh/ovis/pull/8435))
- In the new screens a branch can be compared with any other one again, not with the main one alone; the
  headings of a long document stand beside it where there is room, with the one you read marked; a diff can
  leave one line around each change; and the arrow keys go through the files of a folder.
  ([#8622](https://github.com/ovis-sh/ovis/pull/8622))
- In the new screens the list of files has a sign for each kind of file again and shows which of them stand
  open, and a file or a diff that is too long to be coloured says so.
  ([#8644](https://github.com/ovis-sh/ovis/pull/8644))
- In the new screens files do again what they did in 0.5.19: a document opens to be read in a tab of its
  own, with its raw file one row below; the documents of a folder come with the newest first, each with its
  time; a file can have the whole page (Settings, Chat, Open files); what was closed last opens again; and
  the installed app copies a link to a file.
  ([#8546](https://github.com/ovis-sh/ovis/pull/8546))
- In a terminal whose old lines herdr keeps, turns of the wheel that were still on their way no longer move a text out of sight that was found after them.
  ([#8688](https://github.com/ovis-sh/ovis/pull/8688))
- What you ask an agent for while a watch of it runs is told at its end also where it was over within
  two seconds, and where it stopped on an error first that you did not want to hear of.
  ([#8508](https://github.com/ovis-sh/ovis/pull/8508))
- In the new screens an agent that has finished counts as read only once the end of its answer has been in sight: not
  while the chat still loads or cannot be read, nor by a key while one reads further up or in older lines of the
  terminal.
  ([#8489](https://github.com/ovis-sh/ovis/pull/8489))
- The first message you write in New work now also reaches an agent that npm installed on Windows, and one that starts
  from `cmd.exe` or another shell that cannot hand it on. Ovis sends it as a chat message once the agent is ready. If
  the agent asks something first, such as whether to trust the folder, the message stays with you, not sent.
  ([#8398](https://github.com/ovis-sh/ovis/pull/8398))
- Two PCs of one name are told apart on the first page of the app, by the beginning of their ids.
  ([#8671](https://github.com/ovis-sh/ovis/pull/8671))
- In the new screens a line that you look for in a file or in changed lines stays in sight when the
  keyboard of a phone comes up after it was found.
  ([#8456](https://github.com/ovis-sh/ovis/pull/8456))
- A clone that git refuses says why, and whether it is about rights, instead of "Cloning into …".
  ([#8379](https://github.com/ovis-sh/ovis/pull/8379))
- The menu behind `/` offers for Grok the skills of plugins and of the folders in its settings again, and none that its settings ignore. One that is called like a command of Grok is offered with where it is from, as `user:docs`.
  ([#8681](https://github.com/ovis-sh/ovis/pull/8681))
- For Pi it offers the skills that the settings name, and those of a trusted project from any folder in it.
  ([#8681](https://github.com/ovis-sh/ovis/pull/8681))
- herdr's prefix keys work in Ovis again for whoever turns them on in Settings, Shortcuts: herdr's prefix,
  then the key its config.toml binds to a tab, a split, zoom, a workspace, the sidebar, the settings or the search.
  ([#8658](https://github.com/ovis-sh/ovis/pull/8658))
- Hermes command discovery follows its configured commands, bundles, and trusted skill roots.
  ([#8678](https://github.com/ovis-sh/ovis/pull/8678))
- A chat message to Hermes no longer stays in its input line unsent.
  ([#8627](https://github.com/ovis-sh/ovis/pull/8627))
- On app.ovis.sh alerts are turned on and off in the new settings and by the bell, and tried in the settings. Those said
  that alerts need HTTPS there.
  ([#8526](https://github.com/ovis-sh/ovis/pull/8526))
- When new work opens its terminal but cannot start the agent in it, the form now offers to open that
  terminal. Start used to be there as before, and pressing it again made a second workspace or tab.
  ([#8611](https://github.com/ovis-sh/ovis/pull/8611))
- On an iPhone with several PCs, a page opened right after another one was left finds what this device keeps at once, and does not wait for the one that was left.
  ([#8630](https://github.com/ovis-sh/ovis/pull/8630))
- A picture that is pasted into the input line of a terminal, on a phone by a long press, is stored beside the pane again
  and its path put into the line, also over a marked word. In the new screens it was lost without a word.
  ([#8512](https://github.com/ovis-sh/ovis/pull/8512))
- A link of the earlier screens to one group of the settings, as `?settings=chat&section=quick-replies`, opens the new
  settings at that group.
  ([#8499](https://github.com/ovis-sh/ovis/pull/8499))
- In the new screens a link for new work (`?new=workspace` or `?new=tab` with a folder, a name, an
  agent or a first message) fills in the form. It says so, says what does not fit this PC, and starts
  nothing until Start is pressed.
  ([#8496](https://github.com/ovis-sh/ovis/pull/8496))
- In the new screens the line at the bottom counts an agent whose turn failed, as the list does, and
  leads there after those that ask.
  ([#8332](https://github.com/ovis-sh/ovis/pull/8332))
- In the new screens in Korean the title over closing something is a question again.
  ([#8332](https://github.com/ovis-sh/ovis/pull/8332))
- What was chosen for all devices, as the theme and the groups of the agents, comes to a page also where a part of it could
  not be loaded at first. The page then stood without it until its PC had something else to say.
  ([#8540](https://github.com/ovis-sh/ovis/pull/8540))
- In the chat of the new screens a held message that the browser does not give out no longer keeps the
  messages behind it waiting.
  ([#8509](https://github.com/ovis-sh/ovis/pull/8509))
- A long line that a file is opened at stays where it was brought as the letters of the page come (Safari).
  ([#8660](https://github.com/ovis-sh/ovis/pull/8660))
- The new screens no longer stop with "Ovis stopped on a mistake of its own" where a PC tells very much at once.
  ([#8511](https://github.com/ovis-sh/ovis/pull/8511))
- What is marked in a file, in its changes or in the code of an answer stays marked as the colours of the code come. The mark
  went to the beginning of the lines, and other text was copied than what was marked.
  ([#8541](https://github.com/ovis-sh/ovis/pull/8541))
- A menu that is open as a chat comes keeps the keyboard, and its rows stay where they are: the message box took the keyboard
  whoever had it, and rows that came later pushed others from under the pointer. They stand under the others now. On a phone
  all of them jumped where the window got lower in the same moment.
  ([#8555](https://github.com/ovis-sh/ovis/pull/8555))
- **Bring pane here…** in the new screens says in which tab each pane is, and not its name once more.
  ([#8420](https://github.com/ovis-sh/ovis/pull/8420))
- In the app of an iPhone's home screen a link in a chat of the new screens has its menu again when a
  finger rests on it: copy, open and share.
  ([#8420](https://github.com/ovis-sh/ovis/pull/8420))
- The question before the last pane of a workspace closes names what its button closes, an entry of a
  menu that closes something has a red sign too, and after a tab is closed with the middle button the
  keyboard is at the next one.
  ([#8420](https://github.com/ovis-sh/ovis/pull/8420))
- An open menu of a tab, a pane or a workspace, and the question whether to close one, go away once
  herdr on that PC has begun anew. It gives its numbers out again, and a yes could close another tab.
  ([#8539](https://github.com/ovis-sh/ovis/pull/8539))
- A message that waits for its PC no longer goes to another agent where that PC was started anew meanwhile and gave the
  pane's number out again. The chat says that it was not sent, and sends it once somebody wants that.
  ([#8560](https://github.com/ovis-sh/ovis/pull/8560))
- Once herdr on a PC has begun anew, the name one was writing for a tab, a tab one was dragging, an
  open menu of the list and the agents picked in it no longer go to whatever has that number now,
  also where the connection was lost in between. With herdr-core, which gives no number out again,
  they stay.
  ([#8549](https://github.com/ovis-sh/ovis/pull/8549))
- What you type right after Start in New work, with a plain shell chosen, goes into that shell once it is
  there. It was lost. A start that clones a repository first takes no keys until its terminal is shown.
  ([#8567](https://github.com/ovis-sh/ovis/pull/8567))
- In a terminal, the button to the newest line leads there also where a program has printed more since one turned the wheel up. It stopped so many lines short of it, and was gone.
  ([#8696](https://github.com/ovis-sh/ovis/pull/8696))
- On a phone, the button to the newest line of a terminal no longer calls the keyboard.
  ([#8697](https://github.com/ovis-sh/ovis/pull/8697))
- A note you were writing on a changed line no longer stands in another agent's pane after herdr was
  restarted. It is kept under **Recover unsent text**.
  ([#8577](https://github.com/ovis-sh/ovis/pull/8577))
- In the new screens the chat of an OmO pane stays the conversation while a long output or a turn of
  tool calls fills the terminal, also after Ovis starts again: it is the record that OmO itself has
  open, and a message goes only there. A first start that warns of something shows an empty chat.
  ([#8431](https://github.com/ovis-sh/ovis/pull/8431))
- Where no record of a conversation is found, the reason stays in sight above the terminal's text,
  and its lines keep their width and move sideways.
  ([#8431](https://github.com/ovis-sh/ovis/pull/8431))
- Every question that OmO waits for takes an answer in your own words on its card, also one that takes several
  answers, together with these, and one that has none to choose from. (by @Yoonwoo-Ha)
  ([#8853](https://github.com/ovis-sh/ovis/pull/8853))
- Chat keeps the message box open for a question that OmO asks while it works. Type a reply there
  even when herdr-core says that OmO is waiting. (by @Yoonwoo-Ha)
  ([#8975](https://github.com/ovis-sh/ovis/pull/8975))
- The menu behind `/` offers the skills that come with OmO again, but for those that somebody turned off. It finds them however OmO was installed.
  ([#8680](https://github.com/ovis-sh/ovis/pull/8680))
- The menu behind `/` offers for omp what its settings have it take in again: the skills and commands of Claude, Codex, OpenCode and of plugins, its prompts, those of its profile and of the folders that somebody names. What the settings turn off is in it no longer.
  ([#8685](https://github.com/ovis-sh/ovis/pull/8685))
- Text that ends in a line break no longer presses Enter a second time when it is sent to a terminal from
  the input line or as a quick reply. That could have answered a question the command asks.
  ([#8579](https://github.com/ovis-sh/ovis/pull/8579))
- The menu behind `/` offers for OpenCode the skill that it brings along again, and none of other programs where it was started to leave them alone.
  ([#8693](https://github.com/ovis-sh/ovis/pull/8693))
- Stop works for OpenCode also about five seconds after the stop before. OpenCode counted only one
  of the two keys then, and went on.
  ([#8563](https://github.com/ovis-sh/ovis/pull/8563))
- Chat no longer switches to a different conversation when a tool quotes another agent's work.
  If the records conflict, Ovis checks which conversation is open before sending anything.
  ([#8440](https://github.com/ovis-sh/ovis/pull/8440))
- A link to a PC that is not set up on this device says so, in place of telling that its terminal is closed, and opens nothing of another PC.
  ([#8606](https://github.com/ovis-sh/ovis/pull/8606))
- In the new screens on a phone the quick replies are high enough for a finger, and they stay while
  you type, attach a file or quote; the note of a copied link covers neither them nor the message box.
  ([#8337](https://github.com/ovis-sh/ovis/pull/8337))
- In the new screens what the key bar opens on a phone lifts the terminal, so the line you type in
  stays in sight.
  ([#8337](https://github.com/ovis-sh/ovis/pull/8337))
- In the new screens a phone opens in the chat you were in last, and a pane without an agent is
  always shown as a terminal.
  ([#8337](https://github.com/ovis-sh/ovis/pull/8337))
- In the new screens a question has its short topic over it, a plan asks in the language of the app,
  and a waiting line names what it waits for instead of the agent's tool.
  ([#8337](https://github.com/ovis-sh/ovis/pull/8337))
- In the new screens a file dragged over the message box is shown there while you write in it, too.
  ([#8337](https://github.com/ovis-sh/ovis/pull/8337))
- In the new screens a phone that is on the list stays there when the page is loaded again.
  ([#8353](https://github.com/ovis-sh/ovis/pull/8353))
- In the new screens what the key bar opens on a phone lifts the terminal further when it grows, and
  the terminal is back in its place as soon as that is closed.
  ([#8353](https://github.com/ovis-sh/ovis/pull/8353))
- In the new screens the line of a question that no card shows has the text of the question again,
  and a tool of a server called "agent" is not counted as a helper.
  ([#8353](https://github.com/ovis-sh/ovis/pull/8353))
- In the new screens, what somebody types right after the plus of the list or of the tabs, or after Start of
  New work, goes into the new shell from the press on, also where the page has only just opened, and into
  that shell alone where two were asked for.
  ([#8642](https://github.com/ovis-sh/ovis/pull/8642))
- What Claude proposes to say next is gone from the message box as soon as you send a message, and not only
  once Claude is seen to work: a second Tab and Enter in that moment said the same once more.
  ([#8659](https://github.com/ovis-sh/ovis/pull/8659))
- A question of OpenCode that is asked together with others can be passed over on its card again, as in the earlier
  screens.
  ([#8524](https://github.com/ovis-sh/ovis/pull/8524))
- What was ticked on the card of one PC no longer stands ticked on the card of another one that asks the very same.
  ([#8524](https://github.com/ovis-sh/ovis/pull/8524))
- A question such as the one before a pull request is merged does not go again by the second of two quick presses.
  ([#8709](https://github.com/ovis-sh/ovis/pull/8709))
- In the new screens a quick reply that you change while a second Ovis window is open is changed, and no
  longer comes back as it was beside the new one.
  ([#8465](https://github.com/ovis-sh/ovis/pull/8465))
- In the new screens the devices and the account of a PC are read again after its relay identity was reset: those
  that the reset ends stood there until the page was loaded again.
  ([#8474](https://github.com/ovis-sh/ovis/pull/8474))
- In the new screens a message goes out at once also with six or more windows open at an address without
  https whose connection was cut a few times. It could wait there for 20 seconds.
  ([#8468](https://github.com/ovis-sh/ovis/pull/8468))
- A long text is copied at once also over a connection without HTTPS, where the page stood still for seconds.
  ([#8710](https://github.com/ovis-sh/ovis/pull/8710))
- The buttons for a size in the settings keep the keyboard as the size comes to its end.
  ([#8710](https://github.com/ovis-sh/ovis/pull/8710))
- A message that is sent right as herdr has ended waits until it is known which run of herdr is there, and goes to no agent of the
  next one that has the same number. Where nothing comes back it is told as not sent.
  ([#8592](https://github.com/ovis-sh/ovis/pull/8592))
- In Chrome and Edge what a page says as it is left or loaded again reaches the PC: a setting that was changed in that moment,
  or that a pairing code is put away. It went through the page's service worker, where the browser lost it now and then.
  ([#8562](https://github.com/ovis-sh/ovis/pull/8562))
- In the new screens a PC without git says so where somebody gives the address of a repository or looks at the
  changes. Before this it was an "internal error", or "There is no such file".
  ([#8410](https://github.com/ovis-sh/ovis/pull/8410))
- The settings no longer say that a PC cannot be reached while the page only connects to it.
  ([#8410](https://github.com/ovis-sh/ovis/pull/8410))
- On a PC without an agent, "Install agent" shows the ones that can be installed at once.
  ([#8410](https://github.com/ovis-sh/ovis/pull/8410))
- What a restart stopped in one of two panes is said in that pane, and not over both.
  ([#8410](https://github.com/ovis-sh/ovis/pull/8410))
- In the new screens two quick presses on a button no longer choose what comes up under them: a way to work
  without asking for Collie, an effort for the model, a row of a menu on a phone, or the yes of a question
  such as **Revoke all**.
  ([#8551](https://github.com/ovis-sh/ovis/pull/8551))
- A bookmark for a workspace with Settings open now shows that workspace when you close Settings,
  even if the PC was still starting. Signing in again later leaves Settings closed.
  ([#8394](https://github.com/ovis-sh/ovis/pull/8394))
- If you tap two alerts while the PC is reconnecting, the last one determines which workspace opens,
  even when both alerts name the same pane number.
  ([#8394](https://github.com/ovis-sh/ovis/pull/8394))
- A link to a closed workspace says so even if it also names a terminal. When possible, Ovis reopens
  the last pane you viewed.
  ([#8394](https://github.com/ovis-sh/ovis/pull/8394))
- Returning to 0.5.19 no longer selects the earlier screens for the next update.
  ([#8394](https://github.com/ovis-sh/ovis/pull/8394))
- In the settings of the new screens no name is broken within a word any more on a small phone: what stands
  beside it goes under it instead. The effort of an agent is not cut there either.
  ([#8470](https://github.com/ovis-sh/ovis/pull/8470))
- New screens: a window that opens inside Settings now darkens the page behind it, and on a phone it comes up from
  the bottom, as in the earlier screens. The questions before closing or deleting something do the same, start on
  Cancel, and mark the button that goes ahead in red.
  ([#8335](https://github.com/ovis-sh/ovis/pull/8335))
- New screens: Settings → About shows the version of an Ovis that cannot update itself, says how to update it, and
  has Update herdr again.
  ([#8335](https://github.com/ovis-sh/ovis/pull/8335))
- New screens: Settings → Usage names the PCs that could not be asked, and Settings → PCs & devices says
  Reconnecting… while a PC is being tried again and counts what you changed under More settings.
  ([#8335](https://github.com/ovis-sh/ovis/pull/8335))
- New screens: Settings says again where a new pairing code comes from after you sign out, that revoking every device
  keeps Tailscale devices out too, and where to get Tailscale.
  ([#8335](https://github.com/ovis-sh/ovis/pull/8335))
- New screens: the button that empties a search, in the list and in the files, is large enough for a finger.
  ([#8335](https://github.com/ovis-sh/ovis/pull/8335))
- New screens: the help for quick replies says when they are not shown, and the list of quick replies in Settings is
  the one the chat sends.
  ([#8335](https://github.com/ovis-sh/ovis/pull/8335))
- In the new screens a change that another device makes to the groups of agents or the pinned tabs, right
  after one of your own, no longer disappears from the page.
  ([#8447](https://github.com/ovis-sh/ovis/pull/8447))
- A font size that is written outside its range says which sizes there are, and wide digits are taken.
  ([#8668](https://github.com/ovis-sh/ovis/pull/8668))
- Whoever chooses a theme with a light or dark twin gets that for the other side too, unless they chose one there.
  ([#8504](https://github.com/ovis-sh/ovis/pull/8504))
- A name that is typed for a device is not lost when an alert that is tapped closes the settings.
  ([#8504](https://github.com/ovis-sh/ovis/pull/8504))
- Where Safari was busy, the open tab could stay out of sight in the row of tabs until somebody moved the row.
  ([#8528](https://github.com/ovis-sh/ovis/pull/8528))
- In the new screens a press on the "…" of a tab, right after the page has loaded, opens its menu. It could be
  lost where the parts of the menus came in another order.
  ([#8517](https://github.com/ovis-sh/ovis/pull/8517))
- On a phone, a tap close to the cursor of a terminal reaches its program on the cell that was tapped, and not on the
  cursor's own.
  ([#8495](https://github.com/ovis-sh/ovis/pull/8495))
- In the new screens a terminal that is ready late no longer takes the keyboard from a menu or a window that
  you opened meanwhile, such as the usage limits.
  ([#8467](https://github.com/ovis-sh/ovis/pull/8467))
- A terminal's input line that grows to several lines lies over the last rows now. It gave the program
  another size with each line, on every device that shows that terminal.
  ([#8535](https://github.com/ovis-sh/ovis/pull/8535))
- In the new screens, a terminal on herdr-core keeps the lines above its screen, and the place you read at, when its
  size changes: a phone that is turned or comes back to it, a window made wider. They were gone until a reload.
  ([#8460](https://github.com/ovis-sh/ovis/pull/8460))
- In the new screens, the wheel and a finger move the old lines of a terminal also while OmO waits with a question.
  ([#8460](https://github.com/ovis-sh/ovis/pull/8460))
- In the new screens, who has scrolled up in a terminal on herdr-core reads on at the same line after a look at another
  tab. It was at the newest line again. Where its agent asks something meanwhile, that shows.
  ([#8491](https://github.com/ovis-sh/ovis/pull/8491))
- A prompt that an agent hands over in a `text` block stays one block when it has commands in blocks of
  their own. It ended behind the first of them. (by @Yoonwoo-Ha)
  ([#8766](https://github.com/ovis-sh/ovis/pull/8766))
- What is typed into a terminal in the moment before its lost connection is noticed is not lost without a word any
  more when you go to another pane at once. It is kept under **Recover unsent text**, and never typed by itself.
  What may be a password is not kept: then you are told only that something may not have arrived.
  ([#8565](https://github.com/ovis-sh/ovis/pull/8565))
- In the new screens letters are no longer lost from a field, such as the search of the settings, when the
  page gets news from the PC in the very moment they are typed.
  ([#8463](https://github.com/ovis-sh/ovis/pull/8463))
- That the PC has not confirmed yet what you typed into a terminal is said until the lost connection is, and does not go
  away for a second and a half in between.
  ([#8438](https://github.com/ovis-sh/ovis/pull/8438))
- On a Windows PC with herdr, Ctrl+Enter in the terminal of the new screens is Ctrl+Enter again: Claude Code
  takes a queued message at once, where it was a plain Enter.
  ([#8590](https://github.com/ovis-sh/ovis/pull/8590))
- A chat message that the PC did not take comes back into the message box once, also with two
  windows open on that chat.
  ([#8624](https://github.com/ovis-sh/ovis/pull/8624))
- In the new screens words have room in every language, also on a folded phone: the three choices of New work, the
  recent folders there, the names of agents to install, long entries of a menu, the hint of the key bar's editor, and
  what is sent as anonymous usage counts, which ran out of the window.
  ([#8412](https://github.com/ovis-sh/ovis/pull/8412))
- On a folded phone a file keeps its name beside "Read" and "Source", which stand below it, and the text beside a
  button in the settings is no narrow column.
  ([#8412](https://github.com/ovis-sh/ovis/pull/8412))
- In New work the end of a long folder is in sight, and on a phone "Link copied" no longer lies over the title.
  ([#8412](https://github.com/ovis-sh/ovis/pull/8412))
- With herdr the folder of a worktree is no longer deleted while an agent that was moved to another workspace
  still works in it, not even by **Delete anyway**. Ovis says who is there. With herdr and herdr-core this holds
  as well for a terminal whose shell is in that folder while what it runs is elsewhere.
  ([#8656](https://github.com/ovis-sh/ovis/pull/8656))
- In the phone apps, SSH connects again to a PC whose home folder is on an NFSv4 drive, as on many
  clusters. The apps refused it even when the folder was yours alone.
  ([#7596](https://github.com/ovis-sh/ovis/pull/7596))
- When a phone app does refuse a PC's home folder, it names the command that helps there: for the
  permissions, for a Mac's access list, or one that shows who owns the folder. It no longer advises
  `chmod g-w,o-w ~` where that changes nothing.
  ([#7596](https://github.com/ovis-sh/ovis/pull/7596))
- Ovis Nightly for Android opens a PC that still runs 0.5.19 again, in the screens of that release. It said that the
  Ovis on that PC is too old, also where no newer release was out.
  ([#8817](https://github.com/ovis-sh/ovis/pull/8817))
- `sessions.send` (the SDK, `ovis sdk call` and agents that write to each other) and a queued message no longer go into
  an editor that Codex opened with Ctrl+G on Linux or macOS. They were typed there with Enter, and the sender heard that
  the message went. Now nothing is typed, and the sender hears that Codex has one of its own screens open.
  ([#8796](https://github.com/ovis-sh/ovis/pull/8796))
- On a busy PC with Herdr 1, opening a terminal no longer types `1016;4$y1;2c` into the shell or the
  agent running there.
  ([#7644](https://github.com/ovis-sh/ovis/pull/7644))
- A message marked "Not confirmed" now goes away once the conversation shows it, also after a
  reload. The row used to stay after a lost connection even when the agent had taken the message.
  Messages under 30 characters ("yes", "continue") keep their row, because the ones in the
  conversation may be others you sent. (by @dudedagger42)
  ([#7504](https://github.com/ovis-sh/ovis/pull/7504))
- "Not sent: the agent is waiting for an answer" leaves the message box once the agent has its answer
  and is done, also when it was answered in the terminal or on another device. The message stays in the box.
  ([#7670](https://github.com/ovis-sh/ovis/pull/7670))
- Opening Ovis, or its coming back after a lost connection, closes the alerts that are over on that
  device: a question already answered, a finish the agent has worked on from, a pane that closed.
  ([#7582](https://github.com/ovis-sh/ovis/pull/7582))
- With two windows of Ovis open, the alert sound stays quiet for a pane being read in one of them.
  ([#7582](https://github.com/ovis-sh/ovis/pull/7582))
- A screen reader no longer hears of a muted pane, of a PC turned off under **Alerts from**, or of
  something not chosen under **Alert me when**.
  ([#7582](https://github.com/ovis-sh/ovis/pull/7582))
- Removing a device also stops a large download or a video that it is still loading in a page opened
  before the update, whether from this PC or, through it, from another one.
  ([#8926](https://github.com/ovis-sh/ovis/pull/8926))
- Chat no longer refuses a message to OmO with "the pane's terminal or agent session changed" while OmO runs its
  turns with Claude Code and herdr labels the pane `claude`.
  ([#7485](https://github.com/ovis-sh/ovis/pull/7485))
- On Linux and macOS, a message for OmO is no longer typed while a Claude Code or another agent that you started
  yourself runs in the same foreground job, where it could take the text.
  ([#7485](https://github.com/ovis-sh/ovis/pull/7485))
- OmO shows its reasoning effort beside the model again, including in long conversations and when
  the terminal shows the provider before the model name.
  ([#8423](https://github.com/ovis-sh/ovis/pull/8423))
- Which conversation an OmO agent has open is read anew also where the file of another project was
  written over in the same moment that Ovis had read it.
  ([#8547](https://github.com/ovis-sh/ovis/pull/8547))
- The ring beside the message box shows again how full the context of an omp or an OmO is.
  ([#8914](https://github.com/ovis-sh/ovis/pull/8914))
- OmO's background tasks are listed by name again, its commands and monitors too, and leave the list of what runs as
  OmO ends them. A helper that ended is called by what it was asked to do, not by a number such as `st_01a292d3`.
  ([#8914](https://github.com/ovis-sh/ovis/pull/8914))
- The `/` menu has the skills of an OmO, omp or Pi whose folder was moved, and of an omp with a profile. The pane in
  which a plugin draws OmO's graph no longer counts as a second one.
  ([#8914](https://github.com/ovis-sh/ovis/pull/8914))
- An omp that draws with plain signs (ASCII) takes messages from the chat in each shape of its message box. With these
  signs, or those of a Nerd Font, it also takes them while it runs a model whose context size it does not know.
  ([#8914](https://github.com/ovis-sh/ovis/pull/8914))
- With OmO agents in projects that have hundreds of earlier sessions, the PC no longer looks through all of them several
  times a second to tell which one a pane shows: terminals and chats beside them wait less.
  ([#8607](https://github.com/ovis-sh/ovis/pull/8607))
- After Ovis has started with many OmO agents, terminals and chats wait less: their conversations are read a piece at a
  time with a rest between, and very long lines in them, as pictures make, take a fraction of the work.
  ([#8605](https://github.com/ovis-sh/ovis/pull/8605))
- A message from the SDK or another agent now reaches OmO while OmO runs its turns with Claude Code. herdr refused it
  as "No agent is in front of this pane now"; Ovis now types it itself, after checking that the same OmO still holds the
  session and that its input box is empty.
  ([#7472](https://github.com/ovis-sh/ovis/pull/7472))
- After Ovis has started, the PC reads the conversations of OmO agents with a fraction of the work: a line of ordinary
  length took six times as long as it does now.
  ([#8598](https://github.com/ovis-sh/ovis/pull/8598))
- The chat of omp 19 no longer turns into the terminal's text, which took no messages, after a few shell commands. A
  Hermes with a folder or a profile of its own shows its conversation again, not an empty chat.
  ([#8881](https://github.com/ovis-sh/ovis/pull/8881))
- The list of earlier conversations has those of an omp, OmO or Pi whose folder was moved, and those that Hermes began
  in Telegram and the like. Opening it leaves no files beside the agents' databases any more.
  ([#8881](https://github.com/ovis-sh/ovis/pull/8881))
- omp's chat names the model right after `/model` and the thinking level in long conversations, and offers what omp
  proposes to say next. Several tools that Hermes uses in one call are a row each.
  ([#8881](https://github.com/ovis-sh/ovis/pull/8881))
- A message from the chat can no longer approve a tool that omp asks about. That could happen in a
  narrow or low pane, or with a long text or the list of commands under the question, where Ovis did
  not see that omp was asking. The message is not sent there now.
  ([#8951](https://github.com/ovis-sh/ovis/pull/8951))
- Where omp asks whether to start several helpers and names only the first, the card shows all of
  them, or has no Approve where Ovis does not know the others.
  ([#8951](https://github.com/ovis-sh/ovis/pull/8951))
- Where omp 19 says in its status that a form waits, Ovis types no message beside it, also while
  that form is hidden or out of sight.
  ([#8951](https://github.com/ovis-sh/ovis/pull/8951))
- A question that Codex asks right after `/new`, `/clear` or `/resume`, while it goes on reporting
  work, is no longer notified a second time once Ovis learns of the new conversation.
  ([#7530](https://github.com/ovis-sh/ovis/pull/7530))
- In the new screens, a message that two windows of one device show in the box goes to the agent once,
  also when Send is pressed in both at the same moment.
  ([#8461](https://github.com/ovis-sh/ovis/pull/8461))
- In the new screens, words that were begun before the terminals of a PC were started anew no longer
  stand twice under "Recover unsent text" where two tabs were open, and no tab takes what was written since.
  ([#8568](https://github.com/ovis-sh/ovis/pull/8568))
- After an update, a page that was still open says that the app was updated when a dialog such as **New workspace**
  cannot open, and offers **Reload app**. It used to tell you to check your connection.
  ([#7662](https://github.com/ovis-sh/ovis/pull/7662))
- The line that asks you to reload after an update also comes when you went back to an older version and updated again.
  ([#7662](https://github.com/ovis-sh/ovis/pull/7662))
- OpenCode 2: Chat offers its skills again when you type `@`, and a message that names one attaches it,
  also several in one message and in the first message of a new agent. A skill that OpenCode's own list
  does not have goes along as plain words. Where a question comes up meanwhile, the message is not sent
  and Chat says so.
  ([#8959](https://github.com/ovis-sh/ovis/pull/8959))
- A command that OpenCode does not have stays in its input line. Before, OpenCode could run another one in
  its place, such as `/clear` for `/clean`.
  ([#8947](https://github.com/ovis-sh/ovis/pull/8947))
- Connecting your own Aside names the button that its store has, “Add to Aside”, and says what to do where an ad for Chrome
  covers it.
  ([#8913](https://github.com/ovis-sh/ovis/pull/8913))
- In a theme of your own, the main buttons no longer take the color of a colored text, and what you sent
  in Chat can be read on its bubble: a theme with a mid-grey background or pale text could fall short.
  ([#7631](https://github.com/ovis-sh/ovis/pull/7631))
- A page left open finds its PC again within about a second of the PC being back, whichever relay the
  PC comes back on. When the regional relay went away it could take five minutes, and after a PC had
  been offline or Ovis had restarted, up to half a minute, while a reload worked at once.
  ([#7568](https://github.com/ovis-sh/ovis/pull/7568))
- A page beside a chat, a site you work on or an HTML file, no longer takes the keyboard while you type: the rest of your
  words went into that page. It did so in every browser once you had pressed in a site, and in Firefox at any time.
  ([#8711](https://github.com/ovis-sh/ovis/pull/8711))
- A PC your account lists but that is not in your account itself now says so when you open it, and what to do:
  add it on the PC, or scan its QR code. It used to say "Update needed" and to update Ovis on the PC, even on
  the newest version.
  ([#7427](https://github.com/ovis-sh/ovis/pull/7427))
- When a PC and the app do not fit together, the screen names the side that is old. It asks you to update the PC
  only when the PC runs an older Ovis than the app, and it offers a page that is out of date a reload.
  ([#7427](https://github.com/ovis-sh/ovis/pull/7427))
- An open page uses less of the processor while nothing happens: the panes are drawn again only when
  something in them changes.
  ([#7672](https://github.com/ovis-sh/ovis/pull/7672))
- A short desktop window (500 px high or less) keeps the gaps, corners and frames of its panes, and so
  does a short tablet window at least 980 px wide. Only a narrow window, or a short one on a smaller
  touch screen such as a phone on its side, draws them edge to edge.
  ([#7615](https://github.com/ovis-sh/ovis/pull/7615))
- A phone no longer hears that it was removed, and no longer deletes its key, when the PC cannot read
  its list of devices or could not save a removal. The phone stays out until the PC is repaired, and
  then can connect again without a new QR code.
  ([#7556](https://github.com/ovis-sh/ovis/pull/7556))
- When a device was disconnected from the account while the PC could not read its list of devices, the PC
  wrote an empty list over the damaged file. It now leaves the file for you to repair.
  ([#7556](https://github.com/ovis-sh/ovis/pull/7556))
- A **Revoke all** that was cut off half way keeps every device out also while the PC cannot read its list
  of devices. A device of the account could still get in.
  ([#7556](https://github.com/ovis-sh/ovis/pull/7556))
- When a removal could not be saved, the PC could drop every other device of the account the next time it read
  the account. It now reads the account again only once the removal is saved.
  ([#7556](https://github.com/ovis-sh/ovis/pull/7556))
- A PC you moved to another account and then added back to its first one stays there. If Ovis had not reached the
  account service to leave the first account yet, it did so later and took the PC out of the account you had just added
  it to.
  ([#7528](https://github.com/ovis-sh/ovis/pull/7528))
- Pressing Cancel just as a PC's move to another account finishes now shows that the PC moved. Ovis used to call the
  move cancelled and suggest removing the PC from the account it was now in, and could bring that note back each time
  you opened the page.
  ([#7528](https://github.com/ovis-sh/ovis/pull/7528))
- A PC whose move to another account is given up at the last step keeps the relay pass of the account it stays in.
  ([#7528](https://github.com/ovis-sh/ovis/pull/7528))
- A PC that was renamed gets its new name in your account when you open Manage account in Ovis on that PC.
  ([#8838](https://github.com/ovis-sh/ovis/pull/8838))
- `ovis status` and Settings say when your account does not list this PC, and how to add it again.
  ([#8837](https://github.com/ovis-sh/ovis/pull/8837))
- A connected PC that runs another version of Ovis no longer reconnects over and over when it sends
  a plan count or a context fill this version cannot read, or a tab without a name. The PC stays,
  without that count, and the tab goes by its number.
  ([#7625](https://github.com/ovis-sh/ovis/pull/7625))
- In the sidebar, a screen reader now gets a pause between a PC's state and the reason and next step
  under it. Only the reason of a PC that is off had one. Nothing changes on screen.
  ([#7453](https://github.com/ovis-sh/ovis/pull/7453))
- In the phone app, alerts now belong to the PC they come from. With two or more PCs in the app, opening one after the
  other used to give a PC a second alert address, so one question could ring twice, and turning alerts off or tapping
  an alert could reach the wrong PC.
  ([#7654](https://github.com/ovis-sh/ovis/pull/7654))
- The phone app now takes back an alert once it is answered or its pane is open, as browsers do.
  ([#7654](https://github.com/ovis-sh/ovis/pull/7654))
- An alert that reaches an Android phone late now shows when it was sent, not when it arrived.
  ([#7654](https://github.com/ovis-sh/ovis/pull/7654))
- A PC that sent no alert for 60 days no longer goes silent on a phone you open it on: the phone app renews the PC's
  alert address when you open the PC there and the address is over 30 days old. A PC you do not open in the phone app
  for 60 days, and that sends nothing, can still lose it.
  ([#7654](https://github.com/ovis-sh/ovis/pull/7654))
- When Google gives an Android phone a new push address, the app now says so and asks you to open your PCs once. The
  alerts used to stop without a word.
  ([#7654](https://github.com/ovis-sh/ovis/pull/7654))
- When a phone comes back to Ovis after its screen was off and its connection has died, Ovis connects again about 2
  seconds after the page shows, not 6. A tab that kept running in the background is asked as patiently as before.
  (by @dudedagger42)
  ([#7481](https://github.com/ovis-sh/ovis/pull/7481))
- On a phone, the first screen has its own colour up to the top and the bottom of the screen, and the list has no thin
  line at its right edge.
  ([#8980](https://github.com/ovis-sh/ovis/pull/8980))
- On a phone, a finger drawn along the empty message box takes what the agent suggests to say next.
  ([#8890](https://github.com/ovis-sh/ovis/pull/8890))
- Shift+Enter makes a new line again while a Korean syllable is still open, and Ctrl+Backspace deletes a
  word in a Windows PC's PowerShell.
  ([#8890](https://github.com/ovis-sh/ovis/pull/8890))
- The page ends above the keyboard where Safari zooms it, fills the screen when an iPhone app comes back,
  and no longer flashes with each key on an iPad. The Android app fits a terminal to half of the screen.
  ([#8890](https://github.com/ovis-sh/ovis/pull/8890))
- An iPad leaves no gap under the keys of split terminals, and a low phone no row for a single tab.
  ([#8890](https://github.com/ovis-sh/ovis/pull/8890))
- On a phone, Korean in the terminal has its full size from the first visit on. Where its font came
  after the text, it stayed a little smaller until the text changed.
  ([#7980](https://github.com/ovis-sh/ovis/pull/7980))
- On a phone the list no longer takes the whole screen, with no way to close it, after you delete the worktree or
  close the workspace you were in. It stays a drawer over what you looked at before.
  ([#8950](https://github.com/ovis-sh/ovis/pull/8950))
- A task given to a new Pi is sent by itself. Before, the new tab opened and the task waited until
  somebody wrote a first message there. `sessions.list` also gives such a Pi a `target`, so an SDK
  send can be its first message. Pi needs Ovis's current pi extension for this.
  ([#7673](https://github.com/ovis-sh/ovis/pull/7673))
- A model or thinking level picked for Pi while Pi moves to another session is now refused with the
  reason: the agent in this pane changed. Before, it could say that Pi does not offer the model or
  the level. This needs Pi's Ovis extension installed again
  (`bun scripts/install-pi-integration.ts`); with the old one it works as before.
  ([#7635](https://github.com/ovis-sh/ovis/pull/7635))
- On Herdr, a Pi that asks before a shell command now shows as waiting for you, with its alert. Herdr calls such
  a Pi done, so Ovis said it had finished, and a task given to it ended while its question was still open. The
  task now says `waiting` until somebody answers.
  ([#7673](https://github.com/ovis-sh/ovis/pull/7673))
- The plan list above the message box no longer closes by itself a few seconds after you open it, for Claude Code on
  herdr-core. Reading the list made its chip lose the plan until the next refresh. (by @AI-dmvanloenen)
  ([#8857](https://github.com/ovis-sh/ovis/pull/8857))
- On a phone the number of a pull request in the list is whole in the new screens, also with four or
  five digits: a long name of a workspace gets shorter before it.
  ([#8477](https://github.com/ovis-sh/ovis/pull/8477))
- On a PC that number is whole or not there: where the row was too small for it by less than a pixel,
  it broke into two lines and half of both was seen.
  ([#8477](https://github.com/ovis-sh/ovis/pull/8477))
- A device that may only watch is no longer shown the pull requests that a PC finds with its own
  GitHub sign-in, neither in the list of agents nor in the overview of them.
  ([#8987](https://github.com/ovis-sh/ovis/pull/8987))
- An alert that a push service could not take (no network, a busy or broken service) is tried again
  for about 13 minutes instead of being lost, as long as the agent still waits and the device may
  still be told.
  ([#7560](https://github.com/ovis-sh/ovis/pull/7560))
- The phone app rings once for one question, also when it opened this PC by several addresses or
  another PC in between. Turning alerts off at any of them turns them all off, except those another
  pairing of the same phone set up.
  ([#7560](https://github.com/ovis-sh/ovis/pull/7560))
- With several PCs in the phone app, an alert from one PC no longer takes another PC's open question
  off the phone.
  ([#7560](https://github.com/ovis-sh/ovis/pull/7560))
- A terminal with a very long title no longer goes without alerts: the title is cut.
  ([#7560](https://github.com/ovis-sh/ovis/pull/7560))
- When a browser renews a device's push subscription while Ovis is closed, the device keeps its own
  alert choices and language instead of going back to the defaults, and a renewal the PC could not
  take no longer removes the old subscription.
  ([#7420](https://github.com/ovis-sh/ovis/pull/7420))
- An alert for an agent's question is no longer lost when Ovis restarts or updates, when the connection to another PC
  drops, or when herdr's events are interrupted. A question that still waits afterwards is told once on each device,
  and not again if you were told before.
  ([#7580](https://github.com/ovis-sh/ovis/pull/7580))
- The alert for a question on another PC is now called off when its terminal closes before the alert goes out, and it
  names the right terminal after a move.
  ([#7580](https://github.com/ovis-sh/ovis/pull/7580))
- A question of omp that is longer than its dialog is on the card whole, with all of its answers. What you
  type means the answer of that name before it means a place in the list, so "2" is the 2 of 2, 4 and 8,
  and nothing is chosen where your words fit more than one answer.
  ([#8957](https://github.com/ovis-sh/ovis/pull/8957))
- Pi's questions by pi-ask have cards again where Ovis's extension of pi is installed. Those by
  rpiv-ask-user-question say which of several they are and lead back to the one before, and they say so where
  a low terminal leaves something out. A question that OmO goes on without shows in the list.
  ([#8957](https://github.com/ovis-sh/ovis/pull/8957))
- OpenCode's cards show what a tool is given before you allow it, and say so where another conversation asks.
  "Always allow" shows first what it allows, and is given in the terminal where OpenCode leaves out a part of
  that. A No to one of OpenCode's helpers goes through at once.
  ([#8957](https://github.com/ovis-sh/ovis/pull/8957))
- Code in a question is shown as code and not drawn as a diagram, Ovis's own words on a card are in your
  language, and after an answer by mouse or key you can type on in the message box.
  ([#8957](https://github.com/ovis-sh/ovis/pull/8957))
- On a phone the steps of a question with several parts are as tall as the other buttons.
  ([#7670](https://github.com/ovis-sh/ovis/pull/7670))
- A follow-up to Pi or OmO waits for the end of the turn on Windows and in WSL too, and by a key of your
  own on a PC that runs Ovis.
  ([#8927](https://github.com/ovis-sh/ovis/pull/8927))
- OpenCode runs `/review` and `/init` again, and the commands that you, a project or a plugin have added.
  ([#8927](https://github.com/ovis-sh/ovis/pull/8927))
- **Stop** presses Escape a second time in OpenCode and Devin only while they still work.
  ([#8927](https://github.com/ovis-sh/ovis/pull/8927))
- A draft in the agent's input line stays there when the message that was to replace it cannot be sent.
  ([#8927](https://github.com/ovis-sh/ovis/pull/8927))
- When the PC cannot keep an attached file, the chat says why, for example that its disk is full.
  ([#8927](https://github.com/ovis-sh/ovis/pull/8927))
- A folder of your own for attached files (`OVIS_PASTE_DIR`) leaves nothing of its path in a tab's name.
  ([#8927](https://github.com/ovis-sh/ovis/pull/8927))
- On herdr-core, **Send now** into a Claude Code that is working, and a message queued inside Pi, omp or
  OpenCode, go in at once instead of 3 seconds later, and no longer send a text somebody changed in the terminal during
  those seconds.
  ([#7463](https://github.com/ovis-sh/ovis/pull/7463))
- A message queued inside Pi, omp or OpenCode is no longer sent together with something typed into the agent's
  input box after it: it stays in the box, and Ovis says so.
  ([#7463](https://github.com/ovis-sh/ovis/pull/7463))
- A queued message no longer goes into a turn that has only just begun. When Ovis heard late that the turn before had
  ended, it could take that for the end of the new turn and send the next message at once. Ovis now asks Herdr again
  before the next message goes out.
  ([#7650](https://github.com/ovis-sh/ovis/pull/7650))
- On Herdr 1, a message queued while Claude Code or Codex shows a menu is refused every time, with
  the note to answer the menu first. About a second after the menu opened it was taken instead, and
  sent once the menu closed.
  ([#7431](https://github.com/ovis-sh/ovis/pull/7431))
- A queued message now reports how its turn ended even if you leave the pane just as the message goes out.
  ([#7397](https://github.com/ovis-sh/ovis/pull/7397))
- In the new screens, a quote of a reply or a comment on it no longer takes along the time that stands
  under it when the mark goes on past its end, and neither does a copy.
  ([#8532](https://github.com/ovis-sh/ovis/pull/8532))
- Another choice under Settings, Chat, "Panes open in" holds at once for every pane, also for those that
  somebody has looked at since the page was opened.
  ([#8532](https://github.com/ovis-sh/ovis/pull/8532))
- A long Claude conversation is no longer read whole once more when its agent writes a line in the very moment in which the
  lines before it are read.
  ([#8684](https://github.com/ovis-sh/ovis/pull/8684))
- A phone app up to 0.5.17 that adds itself to a PC without a QR code no longer says that the PC needs an update.
  It says that the PC cannot take the device now, and to show a new QR code or link on the PC.
  ([#7427](https://github.com/ovis-sh/ovis/pull/7427))
- An open page keeps its terminals when the PC changes from its regional relay to the global one, or
  when the PC's network is gone for a few seconds. The PC used to end every open session then.
  ([#7577](https://github.com/ovis-sh/ovis/pull/7577))
- A PC that left its regional relay goes back to it once that relay was well for a minute. It used to
  stay on the farther one until Ovis was started again.
  ([#7577](https://github.com/ovis-sh/ovis/pull/7577))
- A phone that connects through the relay just as its PC's network changed no longer waits 15 seconds
  for a connection the PC has already given up: it starts again as soon as the PC is back.
  ([#7527](https://github.com/ovis-sh/ovis/pull/7527))
- A download over the relay keeps moving even when two side-by-side terminals print continuously.
  ([#8445](https://github.com/ovis-sh/ovis/pull/8445))
- When the file with this PC's relay identity is a link that leads nowhere, for example to a disk that is not
  mounted, Settings now says that the identity cannot be read instead of "Could not start the relay."
  ([#7565](https://github.com/ovis-sh/ovis/pull/7565))
- The list and terminal wait for the same connection to a PC. A late failure from an earlier try can no longer replace a working one.
  ([#8446](https://github.com/ovis-sh/ovis/pull/8446))
- A page looking at an offline PC retries at a steady interval while the PC comes back.
  ([#8446](https://github.com/ovis-sh/ovis/pull/8446))
- An open page reconnects when a network silently stops carrying data. Check again also tests a connection that still looks open.
  ([#8434](https://github.com/ovis-sh/ovis/pull/8434))
- Over the relay, terminal input and the PC list on the new screens get their turn ahead of file transfers, including on a PC reached through another PC.
  ([#8436](https://github.com/ovis-sh/ovis/pull/8436))
- A new session on another PC reached through herdr-core starts in a folder written as `~/…`, as Browse
  fills it in. The `~` was sent to that PC as it stood, so the session failed with "That item no longer
  exists on the PC", though the folder was there. (by @jlapenna)
  ([#8853](https://github.com/ovis-sh/ovis/pull/8853))
- Remote snapshots redact hidden token values even when JSON escapes the
  `tokens` property name.
  ([#8779](https://github.com/ovis-sh/ovis/pull/8779))
- A device that a PC had removed is let in again once it signs in to that PC's account, and has the PC in its
  list. Only a new QR code brought it back.
  ([#8885](https://github.com/ovis-sh/ovis/pull/8885))
- Right after a sign-in, a page goes on trying a PC that has not heard of it yet, and says so meanwhile.
  ([#8885](https://github.com/ovis-sh/ovis/pull/8885))
- **Your PCs** and the list of your account's devices show within a minute what came or went elsewhere.
  ([#8885](https://github.com/ovis-sh/ovis/pull/8885))
- A PC over SSH whose Ovis was started by hand is connected again soon after that restarts.
  ([#8885](https://github.com/ovis-sh/ovis/pull/8885))
- **Resume** pressed twice begins an earlier conversation once.
  ([#8885](https://github.com/ovis-sh/ovis/pull/8885))
- Settings → PCs & devices say which saved list of PCs was damaged, and a PC's log when a page had lost it.
  ([#8885](https://github.com/ovis-sh/ovis/pull/8885))
- A worker's report of its task counts again after Ovis restarted, or after its tab moved to another
  tab or workspace on Herdr. Only the conversation that got the task can report it, as before, and a
  report that is refused now says why and what the worker does with its result.
  ([#7587](https://github.com/ovis-sh/ovis/pull/7587))
- `sessions.self` finds the pane of an agent whose tab was moved on Herdr.
  ([#7587](https://github.com/ovis-sh/ovis/pull/7587))
- "Submit answers" and "Cancel" of Claude Code's review of your answers are in your language on the card.
  ([#7670](https://github.com/ovis-sh/ovis/pull/7670))
- The next and previous workspace keys now reach a background workspace as soon as an agent in it waits for you, also
  while its PC is folded in the sidebar. They used to pass over it until something else in the list changed.
  ([#7632](https://github.com/ovis-sh/ovis/pull/7632))
- A new tab on another PC of your account now shows its real name and state within a moment when that PC's own update
  does not come. It used to wait for that PC's next update, and the PC that serves the page was asked in its place.
  ([#7632](https://github.com/ovis-sh/ovis/pull/7632))
- Two tabs made one right after the other no longer make the page read the whole list early.
  ([#7632](https://github.com/ovis-sh/ovis/pull/7632))
- An agent's finished turn that you read just before the page locked now counts as read in your other browsers once
  you unlock it. It used to stay Done there when the first try to tell them had failed.
  ([#7632](https://github.com/ovis-sh/ovis/pull/7632))
- Where a half of a split view cannot be drawn, its bar now follows the pane's title.
  ([#7632](https://github.com/ovis-sh/ovis/pull/7632))
- Moving or switching from herdr to herdr-core in **Settings → Runtime** now puts the `ovis` command
  into `~/.local/bin`, as the installer does, where Ovis was installed as a herdr plugin. An `ovis` of
  your own stays as it is. (by @mdobro)
  ([#8978](https://github.com/ovis-sh/ovis/pull/8978))
- In Safari on a Mac, Korean that a terminal drew before its font had come takes that font once it is here.
  It stayed in the Mac's own.
  ([#8093](https://github.com/ovis-sh/ovis/pull/8093))
- **Two quick spaces in a terminal, in Safari on a Mac**: the second one was lost, for macOS makes a full
  stop of the two in a text field. Both arrive now, as in other terminals on a Mac.
  ([#8018](https://github.com/ovis-sh/ovis/pull/8018))
- In Safari, the rows of a terminal are as high as in other browsers. They were lower, in the new screens by
  a fifth, so that the tops of Korean letters touched the row above or were cut.
  ([#8092](https://github.com/ovis-sh/ovis/pull/8092))
- A file that Codex links as `sandbox:/…` opens like any other file on the PC, from the chat and from the terminal. (by @jlapenna)
  ([#8853](https://github.com/ovis-sh/ovis/pull/8853))
- On Android, you can open a saved Tailscale address when another VPN routes traffic to the PC,
  even if the phone shows no Tailscale network interface.
  (by @Feiyuyu0503)
  ([#7541](https://github.com/ovis-sh/ovis/pull/7541))
- A PC that is reached but takes no connection now says what to do. The page and the sidebar tell apart an account
  service that did not answer the PC, which passes by itself, and a PC that has to be added to your account again.
  ([#7581](https://github.com/ovis-sh/ovis/pull/7581))
- A PC that turns a device away because all its connections are open says so and asks you to close one, instead of
  asking you to wait a minute.
  ([#7581](https://github.com/ovis-sh/ovis/pull/7581))
- When two PCs use one relay identity, for example after a disk was copied, they keep pushing each other off the relay.
  The relay settings of the one that was just pushed off now say why, until it connects again.
  ([#7581](https://github.com/ovis-sh/ovis/pull/7581))
- When you signed in again in another tab, Check again on a PC's page kept saying to check your network. It now uses
  the new sign-in, or shows the sign-in screen when you are signed out.
  ([#7562](https://github.com/ovis-sh/ovis/pull/7562))
- The app no longer says that no PC is online when it could not check. It says so only once every PC it asked is
  known to be off.
  ([#7562](https://github.com/ovis-sh/ovis/pull/7562))
- Opening a PC, or the app, no longer stays on "Connecting…" when the account service does not answer. After 8 seconds
  the page says so, and it goes on by itself once the answer comes.
  ([#7562](https://github.com/ovis-sh/ovis/pull/7562))
- A PC's page that failed because this device had no network tries again by itself when the network is back.
  ([#7562](https://github.com/ovis-sh/ovis/pull/7562))
- The sidebar no longer says that this device was removed from a PC that has only not added it yet.
  ([#7562](https://github.com/ovis-sh/ovis/pull/7562))
- A PC opened from the sidebar through another relay no longer closes and opens again once.
  ([#7562](https://github.com/ovis-sh/ovis/pull/7562))
- A PC with too many connections waiting is no longer shown as off.
  ([#7562](https://github.com/ovis-sh/ovis/pull/7562))
- A phone signed in to your account is no longer offered a pairing code by a PC that would refuse to make one.
  ([#7562](https://github.com/ovis-sh/ovis/pull/7562))
- `ovis sdk call`, `ovis sdk follow` and `ovis mcp` in an agent's sandbox without network, such as Codex's default one,
  say at once that nothing was sent and that the command needs approval to run outside the sandbox. They waited 30
  seconds or more for a restart of Ovis that was not happening. `ovis status` says `unknown` there, not `down`.
  ([#7666](https://github.com/ovis-sh/ovis/pull/7666))
- `ovis sdk` and `ovis mcp` work in a terminal of an Ovis that has `OVIS_TOKEN` in its settings file: they sign in
  with that token where the terminal holds no credential, so an agent there can send a question card.
  ([#8849](https://github.com/ovis-sh/ovis/pull/8849))
- `ovis sdk call`, `ovis mcp` and the SDK, while they wait for an Ovis that restarts, no longer send its
  token to another program that took the port meanwhile: they first ask, without it, whether an Ovis answers.
  ([#7660](https://github.com/ovis-sh/ovis/pull/7660))
- `ovis sdk call`, `ovis mcp` and the SDK no longer fail when Ovis restarts under them, as it does with every update. A
  read, and a write Ovis takes only once (`tasks.start`, `tasks.assign`, `tasks.report`, `jobs.start`),
  now waits up to 30 seconds for the same Ovis and is asked again. Agents used to lose a hand-over or a report to it.
  `--restart-wait 0` gives the error at once.
  ([#7614](https://github.com/ovis-sh/ovis/pull/7614))
- A write that Ovis may have taken as it went away is not sent twice. Its error now says that the outcome is not known and
  which read shows it, or that the write was not sent at all.
  ([#7614](https://github.com/ovis-sh/ovis/pull/7614))
- **Search conversation** works in a chat on a PC you added to another PC's Ovis. It said that PC
  had to be updated first, however new it was.
  ([#7460](https://github.com/ovis-sh/ovis/pull/7460))
- The terminal's find field draws one focus ring instead of a ring with a second line inside it.
  ([#7543](https://github.com/ovis-sh/ovis/pull/7543))
- With high contrast colors, the line under the search field of the command palette and of the model
  picker shows again when the field has the focus.
  ([#7543](https://github.com/ovis-sh/ovis/pull/7543))
- On a Mac, the first Korean syllable typed after Cmd+A in a terminal no longer goes missing when
  another one was typed just before it.
  ([#7919](https://github.com/ovis-sh/ovis/pull/7919))
- Pressing Send while a file uploads now sends the message once the upload finishes. A long text pasted
  and sent at once used to stay in the box until Send was pressed again. The message stays in the box when
  you edit it or press Cancel or Escape, and when the upload fails, the connection drops, or the agent asks a
  question or starts another conversation meanwhile. (by @Yoonwoo-Ha)
  ([#7629](https://github.com/ovis-sh/ovis/pull/7629))
- On a busy PC, a message no longer fails to send because the checks before it took over 5 seconds
  and herdr had closed the idle connection by then.
  ([#8848](https://github.com/ovis-sh/ovis/pull/8848))
- Sending a chat message to Codex no longer flashes "A screen is still open in the terminal", and in a
  narrow window that notice no longer stays and refuses every message. Codex 0.175 and later changes
  the hint under its message box while it writes an answer and where there is little room, and Ovis
  took that for an open screen. A menu left open in the terminal still holds the message.
  (by @dudedagger42)
  ([#7610](https://github.com/ovis-sh/ovis/pull/7610))
- A message sent while Codex writes its answer goes into Codex's own queue instead of waiting in Ovis
  for the turn to end.
  ([#7610](https://github.com/ovis-sh/ovis/pull/7610))
- A setting that you change right before you reload or close the page is no longer lost without a word
  when it was still on its way to the PC.
  ([#8893](https://github.com/ovis-sh/ovis/pull/8893))
- In the new screens, a setting that somebody has just chosen no longer goes back by itself in a browser that
  stores nothing.
  ([#8568](https://github.com/ovis-sh/ovis/pull/8568))
- On a phone the setup guide keeps its height as the list of agents arrives. Its Close button moved up or
  down at that moment, and a press on it could go beside it.
  ([#8196](https://github.com/ovis-sh/ovis/pull/8196))
- The setup guide opened on a phone speaks of this device and of the other device's camera, not of "this
  computer" and of scanning a code on its own screen, and its store badges open the store.
  ([#7670](https://github.com/ovis-sh/ovis/pull/7670))
- Opening the setup guide again over a terminal leaves the terminal as it is behind the guide. It no
  longer goes blank and connects again when the guide closes.
  ([#7626](https://github.com/ovis-sh/ovis/pull/7626))
- When you add an account, the code or the address you paste leaves its field as soon as it is sent,
  also when sending it fails.
  ([#8312](https://github.com/ovis-sh/ovis/pull/8312))
- A skill or command you add shows in the slash menu sooner, also one inside a category folder. Ovis
  could keep a list without it for up to 15 seconds; now it does so only where reading the skill
  folders is slow.
  ([#7445](https://github.com/ovis-sh/ovis/pull/7445))
- Asked for a review or other work from Codex, Claude, agy or Pi, a coding agent turns to Ovis's tabs more
  often instead of running that agent's command out of sight: the `ovis-workspace` skill says again when to
  use it, and names those agents.
  ([#8830](https://github.com/ovis-sh/ovis/pull/8830))
- On a phone, "No command matches" in the command list no longer runs under the close button.
  ([#7412](https://github.com/ovis-sh/ovis/pull/7412))
- In the command list, a long name is cut short instead of pushing its description or source out of
  the row, the close button no longer covers a source while the list scrolls, and high contrast mode
  shows which row is chosen.
  ([#7412](https://github.com/ovis-sh/ovis/pull/7412))
- A screen reader now pauses between a command's name, description and source.
  ([#7412](https://github.com/ovis-sh/ovis/pull/7412))
- When herdr-core answers too late at a slow start and herdr is not installed, Ovis asks it again and
  starts on it once it answers. `ovis status` says when Ovis runs without either.
  ([#8836](https://github.com/ovis-sh/ovis/pull/8836))
- Right after Ovis starts, pages no longer wait seconds at a time while it reads the records of the open Claude Code,
  Codex and OmO sessions. It reads them a piece at a time and answers in between.
  ([#8158](https://github.com/ovis-sh/ovis/pull/8158))
- Ovis no longer moves to a new state folder after a restart because of copies it made itself in the
  old one. The PC keeps its settings, its relay identity and its place in your account.
  ([#8824](https://github.com/ovis-sh/ovis/pull/8824))
- An agent that finishes, starts working or asks something just as another pane opens or closes no longer goes
  unnoticed when its own pane comes to the front in the same moment. Codex was hit most: its finish was told
  only when the next pane opened.
  ([#7433](https://github.com/ovis-sh/ovis/pull/7433))
- On herdr-core, one short request that runs out while Ovis is still connecting no longer ends the connection
  for everything else that waits on it.
  ([#7433](https://github.com/ovis-sh/ovis/pull/7433))
- An agent that you stopped with Ctrl+Z while it asked something is not called working any more for
  the first three seconds after Ovis starts.
  ([#8970](https://github.com/ovis-sh/ovis/pull/8970))
- A swipe with two fingers leads to the next file or picture by how far the fingers went, also while
  the page is too busy to draw it.
  ([#8965](https://github.com/ovis-sh/ovis/pull/8965))
- Two fingers that go to the side over a file or an enlarged picture no longer make the browser go
  back a page.
  ([#8831](https://github.com/ovis-sh/ovis/pull/8831))
- After a swipe with two fingers from one file or picture to the next, the one beside it no longer
  flashes over it as it comes to rest.
  ([#8955](https://github.com/ovis-sh/ovis/pull/8955))
- A number and its unit ("120 ms") stay on one line in a table of a chat on a narrow screen.
  ([#7670](https://github.com/ovis-sh/ovis/pull/7670))
- A task for a new Codex on Herdr no longer says that it still waits for your first message while Codex
  already works on it. The same holds for any new agent that works after you answered its question.
  ([#7418](https://github.com/ovis-sh/ovis/pull/7418))
- A task for a new Codex on Herdr no longer ends because of the Codex version. Only herdr-core needs one
  of the supported versions.
  ([#7418](https://github.com/ovis-sh/ovis/pull/7418))
- Ctrl+/ in a terminal reaches the program in it, for example as undo in Emacs and at a shell prompt.
  ([#8168](https://github.com/ovis-sh/ovis/pull/8168))
- In a terminal on herdr-core, a link whose words hide its address, such as `[the page](https://…)`
  in a Claude Code answer, opens again after the terminal was closed, resized or reopened.
  ([#8922](https://github.com/ovis-sh/ovis/pull/8922))
- A file path in a terminal is a link also where a Korean particle stands right behind it, and keeps
  its line number there.
  ([#8922](https://github.com/ovis-sh/ovis/pull/8922))
- The terminal reconnects as soon as you return to the page if its connection is already closing. (by @demrom)
  ([#8853](https://github.com/ovis-sh/ovis/pull/8853))
- Text that is put into a terminal without a key, as from an emoji panel or by dictation, right behind a syllable is typed
  behind it and once. It went in before the syllable, and once more after it.
  ([#8484](https://github.com/ovis-sh/ovis/pull/8484))
- A syllable is not lost any more where a terminal is left, or something is pasted, in the moment it ends.
  ([#8484](https://github.com/ovis-sh/ovis/pull/8484))
- A terminal shows when its input is still waiting for the PC or for your confirmation, even when the PC list is connected.
  ([#8438](https://github.com/ovis-sh/ovis/pull/8438))
- On a phone and a tablet, what a terminal has to say of its connection stands in the head of its pane, with its buttons, and
  no longer covers the first lines.
  ([#8438](https://github.com/ovis-sh/ovis/pull/8438))
- "Send test" reaches only the device that asks for it. A signed-in device that knew the push address
  of another one could have a test alert sent there.
  ([#8325](https://github.com/ovis-sh/ovis/pull/8325))
- On herdr-core a terminal keeps its width while nobody looks at it. A table that an agent printed meanwhile was drawn
  200 columns wide, and stood there broken, and once more below, for whoever came back.
  ([#8793](https://github.com/ovis-sh/ovis/pull/8793))
- On a Windows PC with Herdr 1, **Send now** into a Claude Code that is working sends the message at once. It
  used to add a line break and leave the message in Claude's input box. Ctrl+Enter in Terminal does the same.
  ([#7488](https://github.com/ovis-sh/ovis/pull/7488))
- On Windows, a message sent to Codex while its external editor (Ctrl+G) is open is no longer typed into the editor.
  Ovis now sends to Codex there only while Codex's own input box is on the screen, and otherwise says that one of
  Codex's screens is open.
  ([#7474](https://github.com/ovis-sh/ovis/pull/7474))
- On Windows with herdr-core, Chat and the SDK now send to a Codex that was started as the terminal's own program,
  with no shell above it. They refused it as "No agent is in front of this pane now".
  ([#7474](https://github.com/ovis-sh/ovis/pull/7474))
- In the new screens, what is written in the message box in one window is in another one too that is just
  being opened, also where the device takes long to give back what it keeps.
  ([#8543](https://github.com/ovis-sh/ovis/pull/8543))
- In the new screens, words in the message box are there again when the page is loaded anew or left right
  after they came there, also where the device had not finished keeping them.
  ([#8515](https://github.com/ovis-sh/ovis/pull/8515))
- A task given to another agent ends when that agent's process is gone from its open tab (killed, crashed
  or quit), with the reason `task_worker_gone`. It read `working` for up to two hours, and on Herdr a
  killed Claude Code read as a turn that had finished. An agent the person starts again in the same
  conversation within 30 seconds keeps its task.
  ([#7548](https://github.com/ovis-sh/ovis/pull/7548))
- New worktree says in your language that git cannot use a branch name, instead of showing git's own lines.
  ([#7670](https://github.com/ovis-sh/ovis/pull/7670))
- Reopening the New worktree form shows the branch as you left it. A branch named after your first message
  showed a random name until the PC had listed its agents, and could come back with another ending.
  ([#8811](https://github.com/ovis-sh/ovis/pull/8811))
- Agents that delete a worktree through the SDK, and Ovis 0.5 on another device, no longer delete its folder under an agent that was moved to another workspace. They are told who is in it.
  ([#8683](https://github.com/ovis-sh/ovis/pull/8683))

## [0.5.19] - 2026-12-22

### Added
- The `ovis-workspace` skill explains how one agent coordinates several workers: a worktree and pull request per code
  task, a brief and report file, watching them together, and cleanup. Read it with `ovis sdk guide worktrees`.
  ([#7334](https://github.com/ovis-sh/ovis/pull/7334))
- Off unless you turn it on: with Settings → Chat → **Open files** set to **In a split**, the folder
  button at the top right opens the pane's files as a list beside its terminal or Chat, instead of over it. Folders open in
  place, the filter finds a file in folders you have not opened, and the list can show documents
  only, show hidden files and make a folder. Changed files have a dot. Changes has a button of its
  own beside the folder button there.
  ([#7372](https://github.com/ovis-sh/ovis/pull/7372))
- Tell an agent to run its workers without you ("do it yourself", "don't ask me") and it answers their ordinary
  prompts itself, one at a time, including a push or pull request you asked for, of a worker's own branch. Sign-ins,
  secrets, payments, deploys, releases, merges, other publishing, deletions and raised permissions still come to you,
  and only your own message can start such a run. Whether to trust a folder comes to you too, unless you also say
  "trust the folders you create": then it answers for its own new worktrees, and never for a pull request, a fork or
  another person's branch.
  ([#7352](https://github.com/ovis-sh/ovis/pull/7352))
- When the model picker directs you to the agent, open the same terminal from the picker. Ovis
  leaves the command and its timing to you.
  ([#7319](https://github.com/ovis-sh/ovis/pull/7319))
- On phones, use Read a copy in herdr reading mode to search and select recent text without
  scrolling other screens. On herdr-core, search and navigate each viewer’s own loaded history,
  including matches beyond the first 1,024.
  ([#7318](https://github.com/ovis-sh/ovis/pull/7318))
- The SDK can wait for up to eight existing herdr-core jobs together with `jobs.waitAll`.
  Reconnecting or ending a wait leaves the programs running.
  ([#7320](https://github.com/ovis-sh/ovis/pull/7320))

### Changed
- Tapping a Mermaid chart in Chat opens it large enough to read, at the spot you tapped. On a phone it
  used to open as small as it was in the reply. **Fit to screen** still shows all of it.
  ([#7357](https://github.com/ovis-sh/ovis/pull/7357))
- A picture of boxes up to 60 lines tall is shown whole in Chat instead of being cut at 20 lines.
  ([#7357](https://github.com/ovis-sh/ovis/pull/7357))
- A conversation that is still loading shows its shape instead of an empty screen, and one that
  cannot be loaded says so in the middle, with Try again and Open Terminal beside each other.
  ([#7376](https://github.com/ovis-sh/ovis/pull/7376))
- Several delegated tasks above the message box take one line that counts what works and what
  finished, and names the worker that needs you. Open it for a short scrolling list: each row carries
  the worker's own name, opens its pane, and keeps Cancel in its menu.
  ([#7340](https://github.com/ovis-sh/ovis/pull/7340))
- With **Open files** set to **In a split**, every file you open joins as a tab. A file pressed in
  the pane no longer takes the place of the last one. A panel holds eight tabs: one more takes out
  the tab you looked at longest ago, never one with unsaved text.
  ([#7372](https://github.com/ovis-sh/ovis/pull/7372))
- Agents started by another agent or a script (`ovis sdk`, `ovis mcp`) use the permission you saved for them in
  Settings → Permissions, so workers no longer ask again about what you already settled. A call that sets permissions
  or tools itself is kept as written.
  ([#7352](https://github.com/ovis-sh/ovis/pull/7352))
- The `ovis-workspace` skill is shorter. An agent that coordinates workers opens, follows up, recovers and closes its own
  tabs without asking, and puts what is left for you in one message.
  ([#7352](https://github.com/ovis-sh/ovis/pull/7352))
- `tasks.assign` can hand work to an agent in another workspace of the same PC, such as one worktree per worker.
  ([#7335](https://github.com/ovis-sh/ovis/pull/7335))
- An opened step in Chat is one card: the command or file at its head, what came back under a thin
  line. The step no longer repeats its command, file and tool name around boxes inside boxes.
  ([#7375](https://github.com/ovis-sh/ovis/pull/7375))
- Search panes and actions is easier to read: each pane takes one line with its workspace beside the
  name, only agents with something to tell show their state in words, filters for states no pane is in
  stay away, and the first letter of the search is no longer cut.
  ([#7374](https://github.com/ovis-sh/ovis/pull/7374))
- The workspace and agent lists in the left sidebar now use a thin scrollbar that hides at rest and
  appears on mouse hover, active drag, or keyboard focus inside the list, with a stable gutter so
  rows never shift or narrow when a list overflows. Forced-colors and high-contrast modes keep an
  always-visible scrollbar; macOS overlay scrollbars and phones are unchanged.
  ([#7408](https://github.com/ovis-sh/ovis/pull/7408))
- Anonymous active counts name Copilot, Kimi, Kiro, Muse, Gemini, Command Code and DeepSeek Harness panes instead of grouping them under
  `other`.
  ([#7381](https://github.com/ovis-sh/ovis/pull/7381))

### Removed
- Chat no longer reads Letta Code or Prime Agent, which few people use. Their terminals, names,
  icons, status and alerts work as before, and Letta Code still starts from **New workspace**, **New
  tab with agent…** and **New worktree**. Where Chat opens for such a pane, it says so and offers its
  terminal.
  ([#7393](https://github.com/ovis-sh/ovis/pull/7393))
- Removed the optional background thread driver and its `agents.*` tools. Use `tasks.start` to open a visible terminal or `tasks.assign` to reuse a conversation. Existing native task reports remain available.
  ([#7330](https://github.com/ovis-sh/ovis/pull/7330))

### Fixed
- Updating a source install no longer fails on a PC with Bun 1.4: Ovis installs, builds and runs there,
  and only its development needs Bun 1.5. PCs still on 0.5.17 update too.
  ([#7396](https://github.com/ovis-sh/ovis/pull/7396))
- When a release does need a newer Bun than the PC has, the app now says so in one sentence, with the
  command to run, before anything is downloaded. The update goes on once Bun is updated.
  ([#7396](https://github.com/ovis-sh/ovis/pull/7396))
- When an updated Ovis does not start because the PC's herdr-core is too old, the app now says so instead of
  "The new bridge failed its startup health check", and the version before serves again.
  ([#7402](https://github.com/ovis-sh/ovis/pull/7402))
- An update that needs a newer herdr-core than the PC has now stops before it replaces the running Ovis, and
  names the command to run. PCs still on 0.5.17 see it too.
  ([#7402](https://github.com/ovis-sh/ovis/pull/7402))
- A failed update no longer shows the PC's file paths, user name or other servers in the app. The app names the
  step that failed and points to Ovis's console or log on the PC, which keeps the full text.
  ([#7402](https://github.com/ovis-sh/ovis/pull/7402))
- A screenshot or picture an agent shows in Chat as `![alt](B:\folder\shot.png)` or `![alt](B:/folder/shot.png)`
  on a Windows PC now loads. Ovis read the drive letter as a web address scheme and refused the path, so Chat
  showed only the alt text. Network shares and other files outside what the file viewer already allows are
  still refused. (by @dudedagger42)
  ([#7399](https://github.com/ovis-sh/ovis/pull/7399))
- An agent's question you had already answered no longer brings its alert back when you answer two in quick succession.
  ([#7386](https://github.com/ovis-sh/ovis/pull/7386))
- A text box an agent drew with Korean, Japanese or Chinese in it closes in a straight line in Chat, also
  when the agent miscounted the spaces. Copying it still gives the agent's own text.
  ([#7357](https://github.com/ovis-sh/ovis/pull/7357))
- A Mermaid chart that cannot be drawn now says so above its source.
  ([#7357](https://github.com/ovis-sh/ovis/pull/7357))
- A task for a new Codex tab that Ovis can never confirm no longer waits half an hour without a word. It says what is
  missing: the `OVIS_CODEX_SHELL=1` setting, a supported Codex version, or a first message on Herdr.
  ([#7365](https://github.com/ovis-sh/ovis/pull/7365))
- Switching the model of a new Claude Code tab on herdr-core no longer reports a failure after the switch worked.
  ([#7334](https://github.com/ovis-sh/ovis/pull/7334))
- A model or effort change that the agent did not confirm in time or did not answer now answers `outcome_unknown` instead of
  `model_change_failed`, so a script does not take it for a refusal. A slow pi can still answer `applied: false`.
  ([#7334](https://github.com/ovis-sh/ovis/pull/7334))
- `ovis sdk list` and `ovis sdk describe` accept `--url` like `ovis sdk call`.
  ([#7334](https://github.com/ovis-sh/ovis/pull/7334))
- A model change is typed only when the agent's box is still empty with no question open at that moment, and only into an
  identified conversation. Claude Code's "model not changed" is reported as a refusal at once.
  ([#7334](https://github.com/ovis-sh/ovis/pull/7334))
- A delegated worker that is still working no longer reads "Ended · check its reply" because its
  start could not be confirmed, or because it was only resting on its own background work, as long as
  its pane holds the conversation Ovis saw the task go to. A task Ovis cannot match to its busy pane,
  as after a reload, reads "Not confirmed" and stays listed. Other finished tasks leave the list
  after the coordinator's next turn.
  ([#7340](https://github.com/ovis-sh/ovis/pull/7340))
- Using an item in an open file's More menu, or closing that menu with the phone's Back, leaves the
  keyboard on the More button. It left the file, so Tab and Escape no longer started from there.
  ([#7373](https://github.com/ovis-sh/ovis/pull/7373))
- With **Open files** set to **In a split**, a file opened while the tab is zoomed on one pane shows
  in a popup. It used to open out of sight.
  ([#7372](https://github.com/ovis-sh/ovis/pull/7372))
- Files lists the first 500 files of a longer folder by name. It used to pick any 500, in the order
  the disk gave them.
  ([#7372](https://github.com/ovis-sh/ovis/pull/7372))
- With **Open files** set to **In a split**, a note you are writing on a change stays with it when its
  pane moves to another workspace, or closes and the change moves beside another pane. There you can
  still read and copy the note, but it is never sent to the other pane's agent.
  ([#7372](https://github.com/ovis-sh/ovis/pull/7372))
- CLI answers and errors now finish writing before Ovis exits, so long SDK and JSON responses are
  complete through slow pipes and early-closed readers end quietly.
  ([#7339](https://github.com/ovis-sh/ovis/pull/7339))
- A task given to a new agent on Herdr 1 now waits until that agent is ready and then sends its prompt, instead of
  ending as failed two or three seconds after the tab opened.
  ([#7362](https://github.com/ovis-sh/ovis/pull/7362))
- A first message that could not be queued from a Git URL or pull request stays in the new tab's
  composer. Open the new terminal to check an unconfirmed start or resume without launching twice.
  ([#7316](https://github.com/ovis-sh/ovis/pull/7316))
- The words in a Mermaid chart can be read in every theme, dark and light: Gantt bars, Kanban titles, C4
  relations, tree views, packets, event models, Cynefin, Venn, railroad and Wardley charts, pies and treemaps.
  ([#7364](https://github.com/ovis-sh/ovis/pull/7364))
- A Gantt chart in Chat no longer shrinks its words when the window is wider than the conversation.
  ([#7364](https://github.com/ovis-sh/ovis/pull/7364))
- A very tall Mermaid chart opened from Chat can be zoomed to its own size and past it.
  ([#7364](https://github.com/ovis-sh/ovis/pull/7364))
- A task whose new tab first asks for folder trust or a sign-in now tells its caller at once and sends itself
  after you answer in that tab, instead of ending before its prompt was sent.
  ([#7335](https://github.com/ovis-sh/ovis/pull/7335))
- A worker that finishes without a report is now told apart from one still working and from a task whose delivery
  is unknown. A Claude Code turn that rests on its own background work stays `working`.
  ([#7335](https://github.com/ovis-sh/ovis/pull/7335))
- After you sign in from Add a connection, the keyboard focus stays on the window's title instead of
  sometimes jumping to the whole window a moment later.
  ([#7353](https://github.com/ovis-sh/ovis/pull/7353))
- Agents without a known state now appear separately from ready agents. On both runtimes a live
  Codex or Claude question can trigger a waiting notification even before the agent reports it.
  ([#7317](https://github.com/ovis-sh/ovis/pull/7317))
- Moving to herdr-core now waits for a separate confirmation after installation, checks that the
  conversation and terminal still match, and flags recovery attempts it could not verify.
  ([#7315](https://github.com/ovis-sh/ovis/pull/7315))
- Escape closes Settings when a row's description opened by itself under a mouse that did not move, as
  after closing the command palette over it. The first Escape closed only the description.
  ([#7395](https://github.com/ovis-sh/ovis/pull/7395))
- With a device waiting for approval on the screen, Tab goes from its buttons back to the setup
  guide. It stayed on the request, and the guide could not be reached with the keyboard.
  ([#7370](https://github.com/ovis-sh/ovis/pull/7370))
- On Windows, the chat's model menu switches Claude Code's model again instead of asking to pick it in the
  terminal. (by @dudedagger42)
  ([#7410](https://github.com/ovis-sh/ovis/pull/7410))
- Adding a Windows PC over SSH from a Mac no longer sends one oversized command to check the PC
  and read its bridges. If the bridge check fails, Ovis shows that error instead of a sometimes
  garbled message about a missing `sh`. (by @junyeong-nero)
  ([#7398](https://github.com/ovis-sh/ovis/pull/7398))
- Codex receives delegated prompts containing paths and command examples as text in the selected
  conversation. A targeted send to a busy Codex now explains when to try again.
  ([#7332](https://github.com/ovis-sh/ovis/pull/7332))
- Chat keeps Codex image paths in the terminal and uses the connected PC's rules for text paths.
  ([#7332](https://github.com/ovis-sh/ovis/pull/7332))
- Agy recognizes the empty editor's mode hint across color schemes. It can submit a folded first
  prompt and reports a draft if someone types before the paste.
  ([#7332](https://github.com/ovis-sh/ovis/pull/7332))
- Claude Code on herdr-core can submit its first prompt when the launch command wraps above the
  input box.
  ([#7332](https://github.com/ovis-sh/ovis/pull/7332))

### Maintenance
- The usage report now groups prompt answers, alerts and observed changes by runtime. Optional
  local diagnostic counts can help compare launches, sends and moves without uploading new data.
  ([#7321](https://github.com/ovis-sh/ovis/pull/7321))

## [0.5.18] - 2026-12-21

### Added
- An agent in an Ovis pane can hand a task to the agent in another open pane, then follow its state
  (accepted, working, waiting for approval, done, failed), read the result, cancel it and take it
  back (`sessions.delegate`, `sessions.delegations`, `sessions.cancel_delegation`, and the
  ovis-workspace skill). The host pins the target's conversation and sends each task once per key,
  with the asker's own access. A cancel never touches the target: a task not typed yet is stopped,
  one already typed is released (its delegator stops waiting). Chat shows each task as a small card
  on both panes, with a link to the other pane and Cancel. Ovis refuses a task back to its
  delegator, and a delegated task restricts no other input to either pane. Codex, Claude Code and Pi
  take tasks; any other pane, or one with no confirmed conversation, takes none: use its Terminal.
  ([#7002](https://github.com/ovis-sh/ovis/pull/7002))
- Ovis installs its agent skills (ovis-workspace and ovis-setup) where coding agents read them,
  `~/.agents/skills` and, where Claude Code is set up, its skills folder, and keeps them current with
  the running version on every start and after an update, each copy stamped with that version. A copy
  you edited, linked or put there yourself is left as it is, and an older Ovis on the same PC leaves a
  newer copy alone. Settings → Agents shows each skill's installed version beside this Ovis's, with
  Install or Update and Remove, and `ovis skill status|install|remove` does the same in a terminal. A
  removal holds for every Ovis on the PC until you install them again.
  ([#6996](https://github.com/ovis-sh/ovis/pull/6996))
- `sessions.list` exposes `displayStatus` alongside the original status so scripts can distinguish
  background waits and failed turns.
  ([#7192](https://github.com/ovis-sh/ovis/pull/7192))
- The composer's model pill now switches an Antigravity running in a terminal: Ovis types
  Antigravity's own `/model` or `/effort` while it waits at an empty prompt, and shows the change
  once Antigravity's status row names it. Like its own picker, Antigravity saves the pick as its
  default for new sessions. On a Linux or macOS PC whose terminals run on herdr-core.
  ([#6927](https://github.com/ovis-sh/ovis/pull/6927))
- `/model` and `/effort` sent on their own in an Antigravity chat open the model pill's lists
  there, in place of Antigravity's own panel in its terminal.
  ([#6927](https://github.com/ovis-sh/ovis/pull/6927))
- Antigravity usage shows the account's email, as the CLI's own `agy login --status` gives it (CLI
  1.6.1 or later). (by @hump-back)
  ([#7266](https://github.com/ovis-sh/ovis/pull/7266))
- An agent in a pane can drive a page shown as a browser panel: open it, read its text and
  elements, click, type, press keys, scroll and take screenshots, with `ovis sdk call browser.*`
  or `client.browser.control()` in the SDK, and the ovis-workspace skill tells agents how. No one
  is asked first. The page runs in the agent browser, a headless Chrome, Chromium, Edge or Brave
  installed on this PC that Ovis runs with a profile of its own, never your browser's cookies or
  sign-ins. That profile is kept in Ovis's state folder, so what an agent signs in to stays
  signed in for its next control; an agent can ask for an empty profile instead, gone when its
  control ends. On Linux that profile's cookies are locked with Chrome's own key, not your
  desktop keyring, so a locked keyring cannot hold the agent's pages; the folder is readable by
  your user alone. The browser runs only while an agent drives a page in it. The agent drives that
  one page only. While the agent drives it, the panel shows its page and what it last did.
  Clicking, scrolling or typing in the panel takes the page over at once: the agent's actions stop
  until you press **Let the agent continue** or leave the page alone for 10 seconds. The control
  ends with the agent's pane or with the panel.
  The same holds for a PC another Ovis added through the relay or by its address: an agent there
  drives its page in that PC's own agent browser, and the Ovis it was added to shows that panel
  beside the agent's pane with its frames and control row, and passes your takeover on to that PC.
  Closing it there lets its tab go of it on that PC, which closes the page once no tab holds it.
  Its frames cross only while a window shows the panel.
  ([#6969](https://github.com/ovis-sh/ovis/pull/6969))
- An agent that drives a page can also connect Playwright to it (`chromium.connectOverCDP`), or
  another tool that speaks the Chrome DevTools Protocol: `browser.control` answers a `cdp`
  address on this PC's loopback, which takes the control's key in a header and which no other
  device reaches, the relay included. The tool sees that one page alone, beside the panel's own
  view of it: its cookie reads are refused and the cookies requests carry are left out of what
  it hears (a script it runs in the page still sees what the page's own scripts see), it sends
  no file, opens no other page and keeps the page's size, and while you hold the page its
  clicks, keys, navigations and scripts are refused. The connection closes with the control.
  ([#6969](https://github.com/ovis-sh/ovis/pull/6969))
- An agent can open any web page in a browser panel, not only a localhost page: a site opens on
  this PC and the panel shows the agent browser's view of it while the agent drives it, also for
  a site that does not let itself be embedded. `browser.open` puts the page beside the agent's
  pane, beside a new pane split off it (`"place":"split"`), in a new tab of its workspace
  (`"place":"tab"`), or beside a pane or tab it names, and answers with the panel, tab and pane.
  An agent's page stands in that pane's own panel whatever **Open files** is set to, and every
  window shows it at once, without a reload. A panel of a site no agent drives says so, with a
  link to open the site in a browser tab.
  ([#6978](https://github.com/ovis-sh/ovis/pull/6978))
- With **Open files** set to **In a split**, a localhost page that opens beside the pane now stands
  in the tab of the pane it was opened from, as a tab of that pane's own panel next to its files
  and changes, instead of taking the panel beside the whole pane column. It stays with its tab
  while another tab is in front: coming back to one of the four tabs shown last finds the page as
  it was left, and a file opened there no longer closes it. Closing its tab ends the page for the
  pane's tab, as closing the page did. A page placed this way that is opened or closed in one
  window shows or leaves in the other windows of the same browser at once. A window on another
  device learns of it when it reconnects or reloads: a page closed elsewhere then leaves that
  window too, and is not opened again from there.
  ([#6974](https://github.com/ovis-sh/ovis/pull/6974))
- A page a PC serves on its own localhost, such as a dev server, opened beside the pane is now the
  browser panel of that pane's tab. The server keeps it: the same page shows again after a reload
  or a dropped connection, and in another wide window in front of that tab. It leaves the window
  when another tab comes in front and is back with its own tab. **About this page**, in the
  page's header, says which PC serves it, that it is shown in this window with this browser's own
  cookies and sign-ins, which tab holds it and what closing it ends. No browser is started for it.
  One PC keeps up to 8 such pages.
  ([#6945](https://github.com/ovis-sh/ovis/pull/6945))
- With **Web links** set to open beside the pane, a `localhost` link in a pane of a PC connected
  over SSH opens as that PC's page, through a port Ovis forwards to it, in a window on the PC that
  runs Ovis. The port closes once no page is shown through it any more. In a window anywhere else,
  and through the relay, the panel says why the page is not shown.
  ([#6945](https://github.com/ovis-sh/ovis/pull/6945))
- SDK: `client.browser` lists, opens, shows and closes a PC's browser panels (`list`, `open`,
  `get`, `display`, `close`). A page of another computer, a closed panel, a profile that is not
  shared and a PC that cannot show pages are each refused with a code of their own.
  ([#6945](https://github.com/ovis-sh/ovis/pull/6945))
- Chat shows current recaps from Codex, Claude Code, Qwen Code, Muse Code, Oh My Pi, and Grok Build
  above the message box while they are visible in Terminal. Codex recaps also show a next step when
  Codex provides one.
  ([#7231](https://github.com/ovis-sh/ovis/pull/7231))
- In Settings → Chat, choose **Commands & updates** under **Collapse work** to fold messages
  the agent marks as progress with the commands they describe. Expand the row to read them again.
  ([#7233](https://github.com/ovis-sh/ovis/pull/7233))
- If Chat pastes a message into Claude Code but holds back Enter, use **Send it** or **Take it back**
  while the full message is still visible. For a folded paste, check Terminal.
  ([#7024](https://github.com/ovis-sh/ovis/pull/7024))
- In a Codex pane on Ovis's own Codex server (`OVIS_CODEX_APP_SERVER=1`), Chat finishes `$skill`,
  `/review`, `/rename <name>`, `/goal`, `/status`, `/usage`, `/mcp` and `/skills` without the
  terminal: each goes to Codex as its own request, and what Codex answered shows under the message.
  A command Codex does not take that way is typed as before.
  ([#6915](https://github.com/ovis-sh/ovis/pull/6915))
- A queued Codex question takes an answer of several lines from Chat: Shift+Enter or a paste keeps
  a line break, Enter alone sends, and Ovis presses Enter only after Codex's field shows every line
  as written. An answer Codex's field cannot show as written (a line wider than the field, a line
  ending in spaces, a later line that reads like one of the options, or a control character) is
  refused before anything is typed, with a note to change it or answer in the terminal.
  ([#7254](https://github.com/ovis-sh/ovis/pull/7254))
- When the connection drops before the PC answers a message, Chat asks the PC what became of it as soon
  as it reconnects, and clears the draft if the PC took it instead of leaving it to be sent again. A retry
  of the same message is not sent twice while it waits in the queue or its turn still runs.
  ([#6916](https://github.com/ovis-sh/ovis/pull/6916))
- For a Codex on its own server, the PC records which turn a message started and how that turn ended.
  When it cannot confirm an outcome, it says so instead of guessing.
  ([#6916](https://github.com/ovis-sh/ovis/pull/6916))
- In an empty message box, → now takes the agent's suggested prompt, as Tab does and as → does in
  Claude Code's terminal. With text in the box or a modifier held, → still moves the caret. (by @bonecool999)
  ([#7027](https://github.com/ovis-sh/ovis/pull/7027))
- The macOS desktop app now integrates its window controls into the top header bar (dropping the
  inset in full screen), remembers window size, position and maximized state across restarts, and
  shows waiting-agent counts on the Dock/app badge and tray menu.
  ([#7025](https://github.com/ovis-sh/ovis/pull/7025))
- Settings → Chat → Open files has a third choice, **In a split**: a text or code file opens as
  a panel inside the pane's own tab, beside the pane, instead of over the app or beside the whole
  pane column. A file opened from the chat or the terminal takes the place of the last one opened
  that way; a file opened from Files, and a change opened from its Changes list, get a tab of their
  own in the same panel. Drag the divider to give the panel more or less room. This browser keeps
  the panel for its pane across a reload or a reconnect, and closing it ends nothing: the pane's
  terminal and its agent keep running. A file that was moved or deleted, or that the PC may no
  longer read, says so in its tab, with Try again. On a phone or a narrow window, and for pictures,
  PDFs and folders, a file still opens in a popup.
  ([#6920](https://github.com/ovis-sh/ovis/pull/6920))
- The SDK accepts an explicit FAP backend for background tasks, and the CLI and MCP expose
  `tasks.background` and `tasks.interrupt`.
  ([#7100](https://github.com/ovis-sh/ovis/pull/7100))
- Check or install the optional public FAP host from a checkout. The workspace skill includes parallel review examples for Claude Code, Codex and Antigravity.
  ([#7100](https://github.com/ovis-sh/ovis/pull/7100))
- Added an opt-in local host view-broker route for live worker browser and shared-window previews
  (off unless the host is given a private view socket; the FAP web panel surface was removed in
  [#7310](https://github.com/ovis-sh/ovis/pull/7310)).
  ([#7127](https://github.com/ovis-sh/ovis/pull/7127))
- Settings → Terminal → Ghostty config imports the Ghostty config on the PC, with its `config-file`
  includes and its theme: the terminal font and size, scrollback, and the colors as an imported
  theme. It lists what it applied and every key it skipped, with why.
  ([#7005](https://github.com/ovis-sh/ovis/pull/7005))
- Settings has a GitHub page with a Show pull requests switch, shared by every device. Turning it
  off hides the sidebar's PR badges, the header's Pull requests button and the Pull request tab in
  Files, and Ovis stops asking each PC's gh for pull requests.
  ([#7052](https://github.com/ovis-sh/ovis/pull/7052))
- Settings → GitHub lists each connected PC with the GitHub account its gh is signed in to, or
  says that gh is missing or signed in to no account. **Sign in** opens a terminal tab on that PC
  that runs `gh auth login`, where you finish GitHub's own sign-in. Ovis keeps no GitHub token.
  ([#7076](https://github.com/ovis-sh/ovis/pull/7076))
- Key-bar Paste and double-tap paste in Direct typing mode now upload clipboard images and paste
  their quoted paths, matching the input line.
  ([#7251](https://github.com/ovis-sh/ovis/pull/7251))
- Blocked OSC 52 copies from a pane now offer a one-tap Copy banner so mobile browsers can complete
  the copy inside a user gesture.
  ([#7251](https://github.com/ovis-sh/ovis/pull/7251))
- Copying a terminal selection briefly pulses the copied cell boxes as visual confirmation.
  ([#7251](https://github.com/ovis-sh/ovis/pull/7251))
- Single Korean 2-set jamo typed under sticky Ctrl or Alt modifiers on a phone keyboard now send
  their corresponding QWERTY chords (such as `Ctrl+C` from the 2-set C-key jamo).
  ([#7251](https://github.com/ovis-sh/ovis/pull/7251))
- Start a long command in its own herdr-core terminal and reconnect by job ID with the SDK or `jobs.*` tools. Short waits leave the process running. The host keeps its final output tail and exit status after a successful read.
  ([#7073](https://github.com/ovis-sh/ovis/pull/7073))
- Open a native worker on a selected PC with `sessions.spawn`. The prompt goes through the caller's authenticated session connection after the target PC verifies the new conversation.
  ([#7073](https://github.com/ovis-sh/ovis/pull/7073))
- Read worker reports from local Chat cards, include small files in a report and retrieve a published file with `tasks.artifact`. The CLI includes six offline guides under `ovis sdk guide`.
  ([#7073](https://github.com/ovis-sh/ovis/pull/7073))
- Agents can find their own pane with `sessions.self`, start a visible worker with `tasks.start`, wait for a report, and recover recent reports and artifact paths after reconnecting. A host restart leaves unfinished tasks marked unknown.
  ([#7065](https://github.com/ovis-sh/ovis/pull/7065))
- The SDK can delegate to a verified Antigravity conversation. Ovis installs its skills in the Antigravity skills folder when the configuration exists.
  ([#7065](https://github.com/ovis-sh/ovis/pull/7065))
- `machines.exec` runs a short program on a selected herdr-core PC. MCP clients must name the tool explicitly.
  ([#7065](https://github.com/ovis-sh/ovis/pull/7065))
- An agent skill, `skills/ovis-workspace/SKILL.md`: a coding agent running in an Ovis terminal finds its
  own pane, lists the workspaces, tabs and panes that are open, opens a tab (with a shell or an agent)
  and splits a pane through `ovis sdk call`. It closes only what it opened, and leaves the tabs you
  opened and your other PCs alone unless you say otherwise.
  ([#6913](https://github.com/ovis-sh/ovis/pull/6913))
- Settings → PCs & devices → More settings → Relay data shows what each PC sent and received through
  the Ovis relay: since Ovis started there, today, and over the last 7 days. Each PC counts its own
  relay traffic and keeps it for seven days; a direct connection on the same Wi-Fi or over Tailscale
  is not counted, and a PC that passed nothing through the relay is not listed.
  ([#7001](https://github.com/ovis-sh/ovis/pull/7001))
- Each PC now keeps a log of what other devices, other PCs and MCP or SDK clients do on it: new terminals, tabs
  and splits, typing and sends to agents, approvals, file reads and writes, browser control and agent link calls,
  with who, the target and the outcome. It never holds the text typed or sent, file contents or tokens. It stays
  on the PC, readable by you alone, and is rotated to stay under 3 MiB. `ovis audit` shows where it is and its
  last lines (`--tail <n>`), and Settings → PCs & devices → Devices and access shows its path.
  ([#6997](https://github.com/ovis-sh/ovis/pull/6997))
- After a reboot or a restart of herdr or herdr-core, Ovis lists the agents the restart stopped with
  Restore all, Choose… and a Restore over each such pane. Each agent starts again, new, in its own
  pane and folder, and Earlier sessions… beside it reopens the conversation you pick. Nothing starts
  until you press Restore.
  ([#6999](https://github.com/ovis-sh/ovis/pull/6999))
- Use `tasks.assign` to give a tracked task to a selected idle agent in the same workspace. The existing tab keeps its conversation and permissions. Ovis identifies Antigravity's folder trust prompt when it prevents a new task from starting.
  ([#7083](https://github.com/ovis-sh/ovis/pull/7083))
- `sessions.list()` now gives SDK clients a send target for verified Claude Code conversations
  and Pi branches. A switch the host sees invalidates the previous target, even after a return
  to the same conversation.
  ([#6906](https://github.com/ovis-sh/ovis/pull/6906))
- A tab's menu has **Pin tab**: a pinned tab stays first in its row and draws its icon and status
  alone, on every browser and phone of the server. Its name stays its tooltip and its
  screen-reader name, it moves only among the pinned tabs, it stays pinned when it moves to
  another workspace, and closing it asks first.
  ([#7003](https://github.com/ovis-sh/ovis/pull/7003))
- A tab's menu and the command palette have **Close other tabs** and **Close tabs to the right**.
  They ask first, with how many tabs close and how many of them hold an agent, close only the
  tabs that were there when the menu opened, and leave pinned tabs and tabs holding a locked
  agent open.
  ([#7003](https://github.com/ovis-sh/ovis/pull/7003))
- Shared `UiFrame`, `UiBadge`, `UiMeter`, `UiSegmentedControl`, and `UiKbd` primitives built on
  Base UI and Ovis's native theme tokens, along with 22-palette-safe `--surface-well` and
  `--surface-frame-panel` tokens for clean two-tier card depth across all dark and light themes.
  ([#7188](https://github.com/ovis-sh/ovis/pull/7188))
- Subscription usage now defaults to an All PCs view that merges plan limits across connected PCs,
  deduplicates shared accounts using the newest reading, and tags remote-only accounts with their
  origin PC.
  ([#7128](https://github.com/ovis-sh/ovis/pull/7128))
- The subscription usage popover includes a compact PC source switcher, a quick Used/Remaining
  toggle, and collapsible per-model limits, while the composer also shows plan usage on remote
  panes matching the active usage source.
  ([#7128](https://github.com/ovis-sh/ovis/pull/7128))
- Settings → Usage → Read usage from lets any PC display another connected PC's subscription plan
  limits instead of its own, keeping usage meters consistent across devices including providers
  without cross-PC account IDs (such as Antigravity) and hub accounts. Falls back to this PC's own
  usage while the chosen PC is offline, has plan limits turned off, or runs an older Ovis, and
  switches back automatically once it reconnects.
  ([#7036](https://github.com/ovis-sh/ovis/pull/7036))
- Use `createWorkerPlan` in the SDK to coordinate background agents on selected PCs. Give each step an ordered list of allowed methods, wait for successful prerequisites and choose which summaries to share. The live handoff runner also supports one caller and worker at a time.
  ([#7106](https://github.com/ovis-sh/ovis/pull/7106))

### Changed
- On a PC’s web page, expand another PC in the sidebar to use it with your signed-in browser’s permissions. Ovis closes unused connections two minutes after you fold them.
  ([#7054](https://github.com/ovis-sh/ovis/pull/7054))
- Settings → Chat → **Web links** now says that the page is one the pane's own PC serves, that it
  is kept for its pane's tab until you close it, and that the port Ovis forwards for a page of a
  PC connected over SSH closes once no tab keeps a page on it.
  ([#6974](https://github.com/ovis-sh/ovis/pull/6974))
- Chat draws a picture an agent made of box-drawing or block characters in a plain code block on
  the terminal's grid: box lines join, Hangul and other wide letters take their two cells so the
  columns line up, and a bar chart's █ bars are drawn as bars. A copy still gives the characters
  the agent wrote, and file paths in a tree still open.
  ([#7050](https://github.com/ovis-sh/ovis/pull/7050))
- Mermaid diagrams in Chat take the app's theme: its surfaces, borders, text and font for the
  shapes, and its accent and syntax colors for pie slices, chart series and git branches, in place
  of Mermaid's own lilac and grey themes. On a phone a flowchart drawn left to right is drawn top
  down, so its words stay readable.
  ([#7051](https://github.com/ovis-sh/ovis/pull/7051))
- Chat shows Codex progress updates between groups of commands. You can fold the commands and still read the updates.
  ([#7038](https://github.com/ovis-sh/ovis/pull/7038))
- `@ovis/sdk` session events can now carry `task-receipt` frames. Code that switches over every session
  frame type needs a branch for it; the SDK does not ask for receipts by itself.
  ([#6916](https://github.com/ovis-sh/ovis/pull/6916))
- Desktop installers drop the unused standalone `bun` binary (~100 MB uncompressed) already embedded
  in `ovis-server`, keeping `BUN_LICENSE`.
  ([#7185](https://github.com/ovis-sh/ovis/pull/7185))
- Desktop cold launches cache `installCore` verification via a size/mtime/inode stamp instead of
  re-hashing bundled binaries on every start, replace synchronous preload `sendSync` IPC with
  `additionalArguments`, and enable `Canvas2DReclaimUnusedResources` on macOS.
  ([#7185](https://github.com/ovis-sh/ovis/pull/7185))
- `install.sh` configures Linux user services with `CPUWeight=10000` / `IOWeight=10000` and sets
  `ProcessType=Interactive` on the macOS server LaunchAgent.
  ([#7185](https://github.com/ovis-sh/ovis/pull/7185))
- When the desktop app cannot start, it now says why in one plain sentence (port in use, herdr-core
  missing or not starting, data folder not writable, disk full, another Ovis already running, files
  missing after an update, server crash) with one button that fixes or follows up on it: Try again,
  Use the other Ovis, Reinstall herdr-core, Open logs, Download Ovis or Report the problem. A busy
  port is fixed by Try again, which starts on another port; quitting the program that holds it is
  offered beside it and asked about first. The raw error stays behind Details and in the log. The
  whole start screen is in the app's language and follows the system's light theme.
  ([#6998](https://github.com/ovis-sh/ovis/pull/6998))
- New public FAP host installations require Bun 1.5.0 and include fixes for closing links, saving sessions and handing a listener to the next turn. Existing installations stay in place.
  ([#7108](https://github.com/ovis-sh/ovis/pull/7108))
- The optional public FAP installer now includes interactive terminals for Antigravity, Claude Code and Codex. Select this method to review prompts in Terminal and open a verified worker pane from its thread.
  ([#7103](https://github.com/ovis-sh/ovis/pull/7103))
- New workspaces, tabs and worktrees offer the same model list as **Settings → Models**.
  You can still enter a model ID by hand. Picking a model limits the effort choices to the
  levels it reports and the agent can launch with.
  ([#7198](https://github.com/ovis-sh/ovis/pull/7198))
- The same model picker now opens in Chat, Settings and new sessions. Search by name,
  provider or ID, filter by provider and star favorites for each PC and agent. The picker
  shows full IDs when names match and keeps reasoning levels beside the list on wide screens.
  ([#7198](https://github.com/ovis-sh/ovis/pull/7198))
- Reasoning levels keep the agent's original spelling, such as `high` and `xhigh`, in every language.
  ([#7198](https://github.com/ovis-sh/ovis/pull/7198))
- Gemini models and the Google filter use the Antigravity icon. Gemini CLI keeps its own icon in the agent list.
  ([#7198](https://github.com/ovis-sh/ovis/pull/7198))
- Ovis now requires herdr-core 0.1.23 or newer for local and remote terminals on that runtime.
  If a previous core is still running, Ovis leaves it and its terminals alone. Update herdr-core
  and restart it when you can interrupt the work there, then reconnect.
  ([#7165](https://github.com/ovis-sh/ovis/pull/7165))
- Ovis now requires herdr 0.9.3 or newer for the herdr plugin and SSH connections to herdr.
  If you use an older version, update herdr and restart it before connecting. PCs running
  herdr-core can keep using it.
  ([#7154](https://github.com/ovis-sh/ovis/pull/7154))
- When you connect a hub, you can show plan usage in the same step or connect only. A connected
  hub also offers to turn on usage without entering its key again.
  ([#7219](https://github.com/ovis-sh/ovis/pull/7219))
- Mobile and narrow-screen terminals now default to a 13 px font size, 1.0× line height, and 8 px
  horizontal padding while desktop keeps 14 px and 1.1×, unless you choose a custom size or line
  height in Settings or by pinching.
  ([#7261](https://github.com/ovis-sh/ovis/pull/7261))
- Splitting or closing a pane now moves the neighboring panes smoothly into place. With reduced
  motion on, the layout changes immediately.
  ([#7309](https://github.com/ovis-sh/ovis/pull/7309))
- Cloudflare (`relay.ovis.sh`) and Bun (`relay-ap.ovis.sh` / self-hosted) relays now share the same
  `RELAY_PASS` policy. The hosted app uses `https://app.ovis.sh`. PCs that automatically select a
  regional relay keep a global connection open for v0.5.17 clients and switch to it if the region
  stays unreachable.
  ([#7140](https://github.com/ovis-sh/ovis/pull/7140))
- Unified multi-PC relay connections across browsers, mobile apps, and the Electron desktop app to
  connect client-direct over `RelayTransport` / `OtherPcs`, and streamlined CLI onboarding to
  `ovis login` and `ovis pair [--relay]`.
  ([#7140](https://github.com/ovis-sh/ovis/pull/7140))
- `sessions.list()` now says why a pane has no send target. A local Codex pane on Windows, whose
  conversation Ovis cannot confirm there, has a `targetRefusal` with the code
  `platform_unsupported` beside `target: null`.
  ([#6976](https://github.com/ovis-sh/ovis/pull/6976))
- The Ovis workspace skill explains how to keep Antigravity's launch permissions across repeated assignments. The live handoff check can now verify that callers use the selected Antigravity tab.
  ([#7116](https://github.com/ovis-sh/ovis/pull/7116))
- Terminals now use 14 px text and 1.1× line spacing by default. Adjust the spacing in Settings
  under Appearance. Hangul uses the same Pretendard font as Chat.
  ([#7183](https://github.com/ovis-sh/ovis/pull/7183))
- Terminal search floats above the grid so opening it keeps the running program at the same size.
  Terminal colours, cursor shapes and box drawing are easier to see in dark and light themes.
  ([#7183](https://github.com/ovis-sh/ovis/pull/7183))
- The terminal displays large batches of inline Kitty and iTerm2 images faster, so text after
  the images appears sooner.
  ([#7256](https://github.com/ovis-sh/ovis/pull/7256))
- Desktop terminal panes have a one-pixel gap and a single focus border. Text sits closer to the
  sides, and the space left after fitting whole rows is shared above and below the grid.
  ([#7218](https://github.com/ovis-sh/ovis/pull/7218))
- Desktop terminal panes now use the same 8 px vertical padding as their horizontal padding,
  fitting more rows while keeping any remaining space balanced above and below the grid.
  ([#7234](https://github.com/ovis-sh/ovis/pull/7234))
- Reduce Ghostty WASM multi-pane linear memory growth by ~35% across tab churn using an exact-size coalescing whole-page heap (`wasm_page_heap`), cap Kitty image/placement metadata at 4,096 entries on WASM, and pre-reserve single-chunk direct Kitty payloads.
  ([#7265](https://github.com/ovis-sh/ovis/pull/7265))
- Pre-warm unseen wide CJK/Hangul glyphs during browser idle slices with a 32-bit ASCII fast-skip scanner so initial scrollback reveals avoid font-fallback layout stalls.
  ([#7265](https://github.com/ovis-sh/ovis/pull/7265))
- Trim trailing spaces/tabs and trailing blank lines from copied terminal selections while preserving leading indentation and internal blank lines.
  ([#7265](https://github.com/ovis-sh/ovis/pull/7265))
- Extend DECSET 2026 synchronized output holds with an RTT-aware quiet window as redraw chunks arrive over slow links, capped at 20 seconds so abandoned blocks still paint.
  ([#7265](https://github.com/ovis-sh/ovis/pull/7265))
- Client `pty-ack` frames and host `hc` `FRAME_CREDIT` updates are coalesced by byte threshold and
  quiet timer, reducing upstream flow-control messages under heavy output.
  ([#7186](https://github.com/ovis-sh/ovis/pull/7186))
- Encrypted relay records, `outboundWireByteLength`, and uncompressed `pty-data` serialization avoid
  redundant buffer copies and double `JSON.stringify` passes.
  ([#7186](https://github.com/ovis-sh/ovis/pull/7186))
- Default E2EE session resume grace window is raised from 60 s to 300 s, host relay wake handling
  probes open control sockets for 3 s before redialing, and Bun WebSocket servers explicitly pin
  `perMessageDeflate: false`.
  ([#7186](https://github.com/ovis-sh/ovis/pull/7186))
- Refined the app shell header, split dividers, tabs, and status bar by removing resting shadows
  and borders from utility icon buttons, unifying status badges, and restoring crisp resting split
  seams without dimming inactive panes.
  ([#7188](https://github.com/ovis-sh/ovis/pull/7188))
- Upgraded the subscription usage popover, Settings → Usage, Composer usage indicators, and PC load
  meters with scaled typography, grooved tracks, unified warning thresholds, middle-truncated
  account emails, aligned reset columns, and a live freshness footer.
  ([#7188](https://github.com/ovis-sh/ovis/pull/7188))
- Reduced border soup and nested frames across chat work blocks, prompt approval cards, delegation
  cards, composer trays, terminal banners, sidebar sections, pull request dialogs, PC/device lists,
  settings pages, command palette, onboarding flows, file viewers, diffs, and markdown.
  ([#7188](https://github.com/ovis-sh/ovis/pull/7188))
- Unified passive and urgent notice banners onto neutral, notice-tint warning, and danger tiers
  while keeping device-paired notices strictly neutral in words.
  ([#7188](https://github.com/ovis-sh/ovis/pull/7188))
- Elevated Ovis's surface depth, borders, and tactile feedback across every built-in theme: Base UI
  controls, dialogs, menus, popovers, tooltips, tabs, and the chat composer now share layered
  shadows, top-edge specular highlights, recessed input tracks, and subtle press feedback.
  ([#6942](https://github.com/ovis-sh/ovis/pull/6942))
- Refined the Command Palette with a leading search icon, elevated spotlight framing, and crisper
  keycaps; softened sidebar tree connectors, added split-divider hover feedback, and sharpened
  chat code blocks, diff/command cards, and prompt approval cards.
  ([#6942](https://github.com/ovis-sh/ovis/pull/6942))
- Consolidated client usage polling into a single shared store routed by global server ID,
  eliminating duplicate polling loops, stale source flashes on PC switch, and repeated multi-account
  provider headers across the sidebar chips, usage popover, and Settings → Usage.
  ([#7128](https://github.com/ovis-sh/ovis/pull/7128))
- Initial web bundle size is reduced by lazy-loading dialogs, `UpdateControls` Markdown, and
  terminal voice/side-question surfaces, and by fixing terminal WASM and post-load monospace font
  preloading on default-terminal launches.
  ([#7187](https://github.com/ovis-sh/ovis/pull/7187))
- Source and diff viewing switches `@pierre/diffs` inside `DiffWorkerPool` to the WASM `highlights`
  engine and `@pierre/patches` diff library.
  ([#7187](https://github.com/ovis-sh/ovis/pull/7187))
- Hot sidebar, tab, and pane components migrate to narrow `useSettingsSelector` subscriptions,
  replace scroll/MutationObserver/ResizeObserver edge checks with `IntersectionObserver` sentinels,
  batch `StatusMark` animation phase sync, and pause background intervals while hidden.
  ([#7187](https://github.com/ovis-sh/ovis/pull/7187))
- WebGL2 terminal panes short-circuit GPU encoding and buffer uploads while hidden or covered by
  Chat, defer mirror DOM text sync into a page-wide 8 ms/rAF budget with `clip-path: inset(50%)`,
  and cache `measureLetterSpacing()` across resizes.
  ([#7184](https://github.com/ovis-sh/ovis/pull/7184))
- WebGL2 `GlyphAtlas` starts at 4 MiB height and grows dynamically on demand with a high-water-mark
  scratch canvas, recovers WebGL2 after >1 s context loss, and shrinks the backdrop buffer while
  hidden or idle.
  ([#7184](https://github.com/ovis-sh/ovis/pull/7184))
- A 904 B Powerline font subset loads ahead of the 1.2 MB Nerd Font.
  ([#7184](https://github.com/ovis-sh/ovis/pull/7184))

### Removed
- Removed typed pairing codes (`/v1/pair`), codeless numeric-comparison pairing (`pair-sas`),
  regional app mirroring (`app-ap.ovis.sh`), Bun-only monthly byte metering (`4430` /
  `?channel=control`), Electron host-proxied window tunnels (`windowPcTunnels` / `desktopPcs`),
  host-stored relay PC proxies, signed `suite_record` / downgrade history, and pre-0.5.17 relay
  compatibility shims.
  ([#7140](https://github.com/ovis-sh/ovis/pull/7140))
- Removed the FAP panel surface from the web UI.
  ([#7310](https://github.com/ovis-sh/ovis/pull/7310))

### Fixed
- When two state folders belong to the same PC, Ovis now checks both folders' device numbers
  before merging them. If either folder's counter is missing or out of date, Ovis preserves the
  device records so you can restore the account state.
  ([#7150](https://github.com/ovis-sh/ovis/pull/7150))
- An agent that pauses between steps no longer flips between Working and Ready in the Agents list,
  or jumps to another place in it: its row stays Working, where it stood, for 15 seconds after the
  pause begins. Done, Needs you and a failed turn still show at once.
  ([#6994](https://github.com/ovis-sh/ovis/pull/6994))
- Agent status stays in sync across panes, tabs, workspaces and remote PC lists. Switching
  conversations clears the previous turn's state, and a late refresh cannot bring back a closed pane.
  ([#7192](https://github.com/ovis-sh/ovis/pull/7192))
- A failure reported by an agent no longer clears other panes' read markers. The composer announces
  failed and unknown states to screen readers.
  ([#7192](https://github.com/ovis-sh/ovis/pull/7192))
- A new question or an unrecognized status keeps queued input on hold until the agent is ready.
  ([#7192](https://github.com/ovis-sh/ovis/pull/7192))
- Chat checks OpenCode's live input box for a draft even when the visible terminal has scrolled
  or the rest of the screen is changing.
  ([#7192](https://github.com/ovis-sh/ovis/pull/7192))
- Moving a tracked pane no longer produces a false exit. An error hidden by a question can
  alert once the question closes, provided the turn has not been replaced.
  ([#7192](https://github.com/ovis-sh/ovis/pull/7192))
- A remote PC's newly failed turn now follows its error alert settings. Opening a roster
  that already contains a failure stays silent.
  ([#7192](https://github.com/ovis-sh/ovis/pull/7192))
- The sidebar drops the previous conversation's working indicator and elapsed time on a
  switch. A new question no longer inherits the previous question's wording during a refresh.
  ([#7192](https://github.com/ovis-sh/ovis/pull/7192))
- A delayed FAP result no longer ends a newer turn. Blocking requests show **Needs you**.
  ([#7192](https://github.com/ovis-sh/ovis/pull/7192))
- Ovis can finish sending a first task to Antigravity CLI 1.6 when it hides the shortcuts hint after a paste. Ovis checks the pasted text and the original terminal before pressing Enter.
  ([#7111](https://github.com/ovis-sh/ovis/pull/7111))
- Chat sends to Antigravity (agy) on Linux. Its package starts `agy` as a process named `antigravity`, which Ovis
  recognized only on macOS, so every send said "the pane's terminal or agent session changed" and Chat showed no
  conversation.
  ([#7084](https://github.com/ovis-sh/ovis/pull/7084))
- On macOS, Chat no longer blocks messages to Antigravity when the process has an unnamed
  network policy descriptor.
  ([#7098](https://github.com/ovis-sh/ovis/pull/7098))
- Agy Chat no longer jumps back to the day a scheduled task was created, hiding every turn since:
  Agy writes that task's original record again when the schedule fires, and a record repeated byte
  for byte now replaces nothing. (by @rxho)
  ([#6931](https://github.com/ovis-sh/ovis/pull/6931))
- Send now to a working Antigravity CLI no longer leaves a "Not confirmed as sent now" copy under
  the message once Antigravity CLI records it after its running tool finishes, as it does with
  `"queuedMessages": "send-immediately"`.
  ([#7297](https://github.com/ovis-sh/ovis/pull/7297))
- On Android, Direct typing sends the first letter once when the keyboard reports it as both a
  key press and part of a word.
  ([#6900](https://github.com/ovis-sh/ovis/pull/6900))
- A PC running NixOS can be reached over SSH again: its bridge no longer refuses to start with a
  wrong "home folder can be changed by other accounts" error. When a PC lacks a command Ovis needs
  to check its folders, Ovis now names that command instead.
  ([#7284](https://github.com/ovis-sh/ovis/pull/7284))
- A terminal write waiting on a revoked typing lease now re-checks active fences before proceeding,
  so it can no longer slip past a fence installed while the revocation was in flight.
  ([#7119](https://github.com/ovis-sh/ovis/pull/7119))
- On phones, a sheet stays open when the browser cancels a downward swipe.
  ([#6901](https://github.com/ovis-sh/ovis/pull/6901))
- When Chat shows terminal history, a rejected read no longer makes later lines on the same PC
  wrap at the terminal's width.
  ([#7171](https://github.com/ovis-sh/ovis/pull/7171))
- Chat keeps the newer reply visible when a delayed piece of an earlier reply arrives.
  ([#7024](https://github.com/ovis-sh/ovis/pull/7024))
- Chat no longer shows "Couldn't load the conversation" with advice to restart Ovis the moment the PC answers that it
  could not read a conversation consistently and asks to try again (503 `conversation_read_pending`, any agent). It
  waits as it does for a slow read, keeping the turns shown, reads again soon (a second apart, and once more as 2
  seconds pass if pushes stop), and shows a generic "try again in a moment" only after three such answers in a row over
  at least 2 seconds.
  ([#6921](https://github.com/ovis-sh/ovis/pull/6921))
- Chat now recognizes Claude Code's wrapped input and trailing spaces even as its spinner updates.
  ([#7024](https://github.com/ovis-sh/ovis/pull/7024))
- Chat keeps an existing OpenCode draft separate from a new message.
  ([#7024](https://github.com/ovis-sh/ovis/pull/7024))
- Chat now offers a "Show the question" card when a waiting Claude Code question or approval is
  scrolled out of view in the terminal, so the user can jump back to the dialog from Chat.
  ([#7093](https://github.com/ovis-sh/ovis/pull/7093))
- Chat now offers Claude Code's suggested prompt in a session that has a name: Claude writes the
  name into the line above its input box, and Ovis only read the suggestion under a plain line.
  ([#7094](https://github.com/ovis-sh/ovis/pull/7094))
- A message sent to a new Claude Code session is no longer refused because the input box
  "already holds" `Try "…"`: Claude Code 2.1.350 draws its tip and suggestions in a grey color
  instead of dim.
  ([#7024](https://github.com/ovis-sh/ovis/pull/7024))
- Claude usage requests refused with HTTP 403 for an unexpired sign-in now report a read failure
  instead of marking the sign-in as expired, cap retry waiting at the token's expiry, and keep
  offering the status-line fallback.
  ([#7152](https://github.com/ovis-sh/ovis/pull/7152))
- Chat no longer holds back Enter on a long Claude Code message in Korean, Chinese or Japanese when
  a wide character wraps one column before Claude's right margin.
  ([#7087](https://github.com/ovis-sh/ovis/pull/7087))
- `ovis sdk` and `ovis mcp` in a terminal of the desktop app now reach that app, on whatever port it
  picked, instead of port 7317; elsewhere they ask the address `ovis status` reports. `OVIS_URL`
  and `--url` still win.
  ([#6924](https://github.com/ovis-sh/ovis/pull/6924))
- `ovis sdk` and `ovis mcp` without `--url` or `OVIS_URL` now send `OVIS_TOKEN` or
  `OVIS_DEVICE_TOKEN` to the port they found only after it answers as an Ovis, straight to it and
  never through a proxy. Another program found on that port (a shell's `PORT=3000`) is sent no
  token: the request fails with `host_unverified` (an `agents.*` call with `device_unavailable`).
  `ovis mcp` still starts while Ovis is down.
  ([#6954](https://github.com/ovis-sh/ovis/pull/6954))
- After a `/review` in a Codex pane on Ovis's own Codex server, Chat can still send to that pane and
  answer its approvals. The review made Chat lose track of the pane's conversation.
  ([#6915](https://github.com/ovis-sh/ovis/pull/6915))
- You can switch to Chat without a Codex thread ID. When Ovis cannot identify the
  saved conversation, Chat shows recent questions and replies from the terminal.
  It switches back to the saved history automatically when Ovis finds it.
  ([#6941](https://github.com/ovis-sh/ovis/pull/6941))
- On Linux and macOS, the first local Codex launch or resume through Ovis adds
  `thread-id` to the built-in status line. This also shows the ID outside Ovis.
  You can remove it with `/statusline` or skip setup with `OVIS_CODEX_THREAD_ID=0`.
  ([#6941](https://github.com/ovis-sh/ovis/pull/6941))
- Chat keeps showing the Codex conversation while you type or open keyboard shortcuts when the
  status line still shows the full thread ID after the model and reasoning effort. (by @LimePencil)
  ([#6935](https://github.com/ovis-sh/ovis/pull/6935))
- Chat keeps showing a Codex conversation read from its status line while Codex writes to it,
  instead of dropping the page on every read until Codex pauses. A conversation file that was
  replaced, cut or rewritten, or a pane that switched threads meanwhile, is still not shown.
  ([#7253](https://github.com/ovis-sh/ovis/pull/7253))
- On Linux, Chat keeps showing a named Codex conversation when the shared daemon releases its
  database lock while idle and the status line still shows the full thread ID.
  ([#7024](https://github.com/ovis-sh/ovis/pull/7024))
- Chat shows all lines of a wrapped Codex question. When Codex splits a question into pages,
  Chat offers choices only if it can match the page and choices to the full question on the
  pane's own Codex server. Other paged questions stay in Terminal.
  ([#7024](https://github.com/ovis-sh/ovis/pull/7024))
- Answering a Codex queued question from Chat no longer fails with "The question on screen changed" just
  because Codex is still working: the clocks Codex redraws as it goes (its status row and the queue's age)
  and the bookkeeping it appends to its rollout no longer count as a change. A new or answered question
  (any of them), another conversation, a rollout written over, an edited answer or a moved cursor still
  refuse the answer.
  ([#7092](https://github.com/ovis-sh/ovis/pull/7092))
- When an answer to a Codex queued question is refused after Ovis already typed its text into Codex, Chat
  now says the answer could not be confirmed as sent, and the pane shows a notice above the message box
  that a draft may be left in Codex's input, until you dismiss it. A refusal before anything was typed keeps
  the usual "the question changed" message. Nothing is cleared, sent again or pressed for you.
  ([#7090](https://github.com/ovis-sh/ovis/pull/7090))
- The answer field of a queued Codex question keeps its first line level with the Send button.
  ([#7254](https://github.com/ovis-sh/ovis/pull/7254))
- An answer to a queued Codex question is no longer refused as "the question changed" when Codex
  writes its own progress into the conversation while Ovis checks the question; a reply or a new
  question arriving meanwhile still stops it.
  ([#7252](https://github.com/ovis-sh/ovis/pull/7252))
- A `/review` that Codex refuses now shows as not sent, with Codex's reason, instead of asking you
  to check the terminal as if its answer were lost.
  ([#6971](https://github.com/ovis-sh/ovis/pull/6971))
- Codex's queued questions show their choices in Chat when Codex draws rules around its composer,
  instead of a card with only Enter and Esc.
  ([#6922](https://github.com/ovis-sh/ovis/pull/6922))
- An answer typed on a Codex question card is sent once Codex shows all of it, so a slow redraw no
  longer refuses it or turns its Enter into a line break.
  ([#6922](https://github.com/ovis-sh/ovis/pull/6922))
- Chat holds a message if the running Codex session changes or withdraws its recovery report
  while the message waits to be sent. You can still type directly in Terminal.
  ([#7024](https://github.com/ovis-sh/ovis/pull/7024))
- With `OVIS_CODEX_APP_SERVER=1`, Chat can again send messages and answer approvals on Codex 0.178.0 and 0.179.0. When Codex asks to retry a command outside the sandbox, Chat shows a separate approval.
  ([#7024](https://github.com/ovis-sh/ovis/pull/7024))
- On Linux, Chat can show the active Codex conversation when several terminals share a daemon,
  including after a named conversation goes idle. (by @LimePencil)
  ([#6933](https://github.com/ovis-sh/ovis/pull/6933))
- A Codex started while its account is low on a limit shows its empty chat again, not "Ovis can't confirm which
  conversation Codex has open": the warning Codex adds under its header ("Heads up, you have less than 25% of your
  weekly limit left") and the limit notice above its composer no longer count as something said. Only those notices,
  whole, as Codex words them (any limit, share and reset time, wrapped at any width, also right on a boxed composer's
  rule); any other warning still does. The same notices are now recognized above a finished answer in every form Codex
  draws them.
  ([#6932](https://github.com/ovis-sh/ovis/pull/6932))
- A Codex screen that shows a /status card alone, its conversation scrolled away above it, is no longer taken for a new
  session's start screen and given an empty chat. (by @Yoonwoo-Ha)
  ([#6932](https://github.com/ovis-sh/ovis/pull/6932))
- Codex 0.177.4's folder trust prompt now appears as a permission card when its footer also shows the Ctrl+C quit shortcut.
  ([#7085](https://github.com/ovis-sh/ovis/pull/7085))
- Chat keeps following a Codex conversation by its `thread-id` status item while a `/goal` runs, is
  paused or has just been achieved. (by @Noobear)
  ([#6936](https://github.com/ovis-sh/ovis/pull/6936))
- Mouse wheels and trackpads now scroll the fullscreen Codex transcript smoothly between rows.
  The prompt stays in place and the terminal respects reduced motion.
  ([#7205](https://github.com/ovis-sh/ovis/pull/7205))
- On Windows, Chat finds the conversation of each Codex pane when several run in one folder,
  including a Codex installed with npm. Panes that share Codex's app-server daemon need `thread-id`
  enabled in Codex's `/statusline`, which Chat now reads on Windows too. (by @Noobear)
  ([#6937](https://github.com/ovis-sh/ovis/pull/6937))
- While Codex writes a progress note in Chat, "Working…" stays below the words still arriving instead of
  standing above them and then jumping below once Codex records them. A finished answer, a turn waiting on
  you and other agents' turns are drawn as before.
  ([#7091](https://github.com/ovis-sh/ovis/pull/7091))
- Holding Enter to pick a skill or slash command in Chat no longer sends it when the key repeats.
  ([#7241](https://github.com/ovis-sh/ovis/pull/7241))
- Chat keeps the next word intact and lets you send it when the previous message is confirmed
  while your keyboard is still composing.
  ([#7270](https://github.com/ovis-sh/ovis/pull/7270))
- Picking a skill while the keyboard is still composing its name no longer leaves Chat asking you to
  finish the word when you tap Send.
  ([#7243](https://github.com/ovis-sh/ovis/pull/7243))
- Inline code in Editorial chat replies is easier to read with the Tokyo Night Day theme.
  ([#7201](https://github.com/ovis-sh/ovis/pull/7201))
- Switching PCs or sessions clears the previous model controls. A late reply can no longer
  change the model shown for the next session.
  ([#7198](https://github.com/ovis-sh/ovis/pull/7198))
- Terminal rendering no longer corrupts memory or traps in `ghostty-vt.wasm` when a cursor move
  carries an active OSC 8 hyperlink across a full page.
  ([#7178](https://github.com/ovis-sh/ovis/pull/7178))
- Native terminal control on Windows now works with herdr 0.9.3 and newer, including preview builds
  and upcoming releases instead of only 0.9.3 and 0.9.5.
  ([#7178](https://github.com/ovis-sh/ovis/pull/7178))
- Ovis TUI now updates its light or dark theme when the outer terminal's colour scheme changes at
  runtime, and keeps the last known grid size across transient zero-sized resize events.
  ([#7178](https://github.com/ovis-sh/ovis/pull/7178))
- Remote Windows PCs running herdr-core 0.1.23 or newer can now detect foreground programs and
  start agents, and blocked child status records show as blocked even before a root status report.
  ([#7178](https://github.com/ovis-sh/ovis/pull/7178))
- Unreachable herdr-core network members (`blocked`, `inbound_only`, or pre-connect `net:` keys) no
  longer appear as failed PCs in the sidebar or fail state folder creation on Windows.
  ([#7178](https://github.com/ovis-sh/ovis/pull/7178))
- Remote POSIX SSH scripts now run intact through Windows OpenSSH into WSL and under `tcsh` login
  shells, Copilot question cards recognize wrapped footers on narrow panes, OpenCode reads
  `OPENCODE_CONFIG_DIR/cli.json` before `XDG_CONFIG_HOME`, Hermes matches newer installer
  launchers, and herdr's generic OSC 7501 `"agent"` label no longer hides detected agent names.
  ([#7178](https://github.com/ovis-sh/ovis/pull/7178))
- Let Chat send to the installed Hermes launcher and compare the same visible input in plain text
  and ANSI when checking for a terminal draft.
  ([#7268](https://github.com/ovis-sh/ovis/pull/7268))
- Hermes Chat shows a pending reply while a sent message becomes a recorded turn.
  ([#7269](https://github.com/ovis-sh/ovis/pull/7269))
- On Linux, a local Codex session appears in the agent list and its launch succeeds while Codex is still waiting for folder trust, even when herdr-core has not reported its foreground process or status.
  ([#7085](https://github.com/ovis-sh/ovis/pull/7085))
- Chat and Markdown Preview now link full web addresses with Korean text or emoji in their paths.
  Surrounding brackets and common Korean particles stay outside the link.
  ([#6934](https://github.com/ovis-sh/ovis/pull/6934))
- Touch-selection drags no longer stall when streaming terminal output detaches the row node that
  received `touchstart`.
  ([#7251](https://github.com/ovis-sh/ovis/pull/7251))
- Mobile terminals now default to 13px text (matching the previous release), legacy 13px/14px defaults migrate cleanly (including against stale older tabs), and explicit font choices propagate across already-open tabs.
  ([#7276](https://github.com/ovis-sh/ovis/pull/7276))
- Touch swipes and flings in fullscreen Codex terminals now target the transcript band derived from the live screen below Codex's top bar and pinned prompt header and above its composer, instead of hardcoding row 2.
  ([#7276](https://github.com/ovis-sh/ovis/pull/7276))
- Terminals using the native SDK no longer wait 100 ms between small updates, so typing and
  agent progress stay responsive even when many updates arrive together.
  ([#7202](https://github.com/ovis-sh/ovis/pull/7202))
- On Windows, Chat sends a message to an idle OmO pane again instead of refusing it with "The pane
  now runs Pi".
  ([#7286](https://github.com/ovis-sh/ovis/pull/7286))
- When Chat cannot identify an OpenCode session, explain how to check its TUI integration.
  ([#7244](https://github.com/ovis-sh/ovis/pull/7244))
- Chat no longer uses a Pi questionnaire from the end of the session file when an older bridge
  cannot identify the selected branch. A reply added while Chat prepares a queued send no longer
  makes the send look like it went to a different branch.
  ([#6907](https://github.com/ovis-sh/ovis/pull/6907))
- A Chat message to a Pi that runs without the web UI's pi extension (not installed, or Pi started
  before it was) no longer gets only "Pi's session could not be confirmed": the note now says the
  extension does not answer for that Pi, and to install it and restart Pi.
  ([#7275](https://github.com/ovis-sh/ovis/pull/7275))
- The first Chat message to a Pi that has only just started is no longer refused with "Pi's session could not be confirmed". Pi's extension now says when its session is new and empty, and Ovis sends to that one session (bound to that Pi process); a new session, a resumed one, a restart or an unreadable state is still refused.
  ([#7088](https://github.com/ovis-sh/ovis/pull/7088))
- A Chat message sent to Pi while it is working now queues on Windows and WSL too. Ovis pressed Alt+Enter, which Pi uses for follow-ups only elsewhere (it uses Ctrl+Q there), so the text sat unsent in Pi's input box. Ovis now uses the key Pi binds, including one set in Pi's `keybindings.json`.
  ([#7089](https://github.com/ovis-sh/ovis/pull/7089))
- When Chat refuses a message to a Pi whose session Ovis cannot confirm yet, the refusal is now named in the host log (`pi-session-unpinned`) instead of showing as "untagged".
  ([#7088](https://github.com/ovis-sh/ovis/pull/7088))
- A message for Pi is held instead of typed when herdr stops reporting Pi's session while the
  message is on its way, even if the Ovis extension still names the same branch. A saved copy sent
  again from the held list goes only to the Pi session and branch it was held for.
  ([#6952](https://github.com/ovis-sh/ovis/pull/6952))
- **Add to this PC** now works when the other PC's only eligible device signed in through the
  account. The sidebar names the host and shows connection errors below the other PC's name.
  ([#7048](https://github.com/ovis-sh/ovis/pull/7048))
- Relay connections retry after a stalled control socket. A dropped connection, a timeout or a
  busy pairing queue no longer counts as a declined request.
  ([#7048](https://github.com/ovis-sh/ovis/pull/7048))
- Over the relay, a pane you open or leave while the connection is coming back is attached or let
  go on the PC once it is back. The terminal no longer stays on "Waiting for terminal input…" until
  you switch tabs, and Chat no longer warns `not_attached` for that pane.
  ([#7282](https://github.com/ovis-sh/ovis/pull/7282))
- When two copies of the same PC keep replacing each other's relay connection, they space out
  retries. A normal network interruption still gets a fast retry after a successful connection.
  ([#7213](https://github.com/ovis-sh/ovis/pull/7213))
- Switching apps or browser tabs for less than 15 seconds keeps healthy relay connections to
  the other PCs open in the sidebar.
  ([#7213](https://github.com/ovis-sh/ovis/pull/7213))
- The connection map now shows which PCs you opened from the sidebar on this device, the route
  to each PC and the latest measured round trip. The host counts incoming connections separately.
  ([#7217](https://github.com/ovis-sh/ovis/pull/7217))
- An iPhone home-screen app brought back from the background no longer stays squeezed into the
  top of the screen at the keyboard's height with no keyboard on screen.
  ([#7086](https://github.com/ovis-sh/ovis/pull/7086))
- An update installed from Settings → Updates is no longer dropped when Ovis is slow to start, as on
  a busy PC while herdr restores many panes: that start runs the version installed before any update,
  and the next start tries the update again. On macOS and Linux, stopping Ovis while it starts no
  longer drops the update either.
  ([#7273](https://github.com/ovis-sh/ovis/pull/7273))
- The server log now says which check refused a Chat send ("Not sent: the pane's terminal or agent
  session changed" and the other refusals): one `submit.refused` line with the code, the check's name,
  the agent and the delivery, never the message.
  ([#7024](https://github.com/ovis-sh/ovis/pull/7024))
- In Chat, a long `/btw` side-question answer can be scrolled to its end inside its card after Show
  more. It was cut off above the follow-up box, and the wheel did nothing.
  ([#7277](https://github.com/ovis-sh/ovis/pull/7277))
- Account PCs keep their place and fold state when a connection retries. Browsers signed in with a device code can now request approval and open a PC in the same tab. Use the key beside a view-only PC to request access for this browser.
  ([#7069](https://github.com/ovis-sh/ovis/pull/7069))
- On a tablet or another wide touch screen, each button of the collapsed sidebar's icon rail takes
  a tap over 44 px both ways, in either density. They took 34 px (32 px in Compact), 4 px apart.
  ([#6911](https://github.com/ovis-sh/ovis/pull/6911))
- A working pane stays visible in the workspace row when a sibling finishes.
  ([#7242](https://github.com/ovis-sh/ovis/pull/7242))
- Ovis now refreshes its own installed agent skills when their contents change within the same app version. Edited skills and copies from a newer release stay in place.
  ([#7105](https://github.com/ovis-sh/ovis/pull/7105))
- Terminals on a PC connected over SSH use the account's own umask when Ovis started herdr there,
  instead of 077, which made every new file and folder readable by the owner alone. A herdr started
  before this update keeps 077 until it restarts.
  ([#7271](https://github.com/ovis-sh/ovis/pull/7271))
- Renaming a tab in its tab row now saves when a phone keyboard submits the name with its own action key, or sends
  Enter in a form some keyboards use, instead of closing the field unsaved. The keyboard is asked for Done, nothing is
  saved while an input method is still composing, and Enter, Escape and leaving the field work as before.
  (by @Yoonwoo-Ha)
  ([#7272](https://github.com/ovis-sh/ovis/pull/7272))
- If the connection drops as you resume an idle terminal, Ovis keeps your typing in order for
  review. Swipes while disconnected no longer scroll the terminal when it reconnects.
  ([#6930](https://github.com/ovis-sh/ovis/pull/6930))
- Dropping a file on an ended terminal no longer starts an upload when its last output arrives.
  ([#6930](https://github.com/ovis-sh/ovis/pull/6930))
- The terminal view no longer jumps to the top while a program redraws its screen: with a soft
  keyboard open, or a pane another device shares, Antigravity's redraws moved the view away from
  the input row, so what you typed or selected was out of sight. The view now follows the cursor
  once the redraw settles, and a program that never shows its cursor is followed after a short wait.
  ([#7096](https://github.com/ovis-sh/ovis/pull/7096))
- Korean text in the terminal leaves less space between characters. Hangul stays centered in two
  columns while you type and after the text appears in the terminal.
  ([#7222](https://github.com/ovis-sh/ovis/pull/7222))
- In the terminal, a Korean syllable no longer changes look when it is committed (on Space or the
  next syllable): it is drawn in the terminal's own text and colours while it is composed, instead
  of white on a black box.
  ([#7037](https://github.com/ovis-sh/ovis/pull/7037))
- Terminal progress updates stay smooth on high refresh rate displays. If a program leaves a
  synchronized update open, the terminal shows its output after a second (or up to the 20-second
  cap on slow links while redraw chunks continue arriving).
  ([#7200](https://github.com/ovis-sh/ovis/pull/7200))
- Korean text appears faster when opening a terminal. In WebGL2, the text available to screen
  readers in other splits keeps updating during continuous output.
  ([#7200](https://github.com/ovis-sh/ovis/pull/7200))
- Fixed dark-mode segmented thumb inversion on four palettes, light-mode settings card surface
  collapse, invisible `ProgressBar` tracks on matching panel backgrounds, and double-border rings
  on floating overlays that paired `border` with `--shadow-pop`.
  ([#7188](https://github.com/ovis-sh/ovis/pull/7188))
- Fixed mobile touch targets shrinking below 44px on account management, usage popover controls,
  terminal selection actions, and alert close buttons.
  ([#7188](https://github.com/ovis-sh/ovis/pull/7188))
- Fixed undefined Tailwind classes in delegation cards, raw palette colors in PR badges, amber
  accent usage on primary submit buttons and active browser control indicators, unstyled Settings →
  About icons, `CodexHistoryDialog` header alignment, active-vs-removed usage account contrast,
  and non-compositor SVG spin and `left` progress animations.
  ([#7188](https://github.com/ovis-sh/ovis/pull/7188))
- Plan limits list a Claude Code or Codex account whose `~/.claude-*` or `~/.codex-*` config folder
  is your own link to a folder of yours, such as a second account's folder that links back to
  `~/.claude`. Such an account was left out.
  ([#7097](https://github.com/ovis-sh/ovis/pull/7097))
- `useRosterPane` no longer resubscribes on every render, hidden cached panes stop watching roster
  ticks, and `RosterActivity` ignores volatile title/progress updates from background panes.
  ([#7187](https://github.com/ovis-sh/ovis/pull/7187))
- `<html translate="no">` prevents browser auto-translation from mutating React terminal text nodes.
  ([#7187](https://github.com/ovis-sh/ovis/pull/7187))
- On the GPU (WebGL2) terminal renderer, text is as sharp and as heavy as with page text (DOM): Hangul
  and other wide characters, Nerd Font icons and Powerline separators are drawn at the size they are
  shown instead of stretched blocky, and on macOS dark text on a light theme is no longer bolder and
  smudged.
  ([#7032](https://github.com/ovis-sh/ovis/pull/7032))
- On the GPU (WebGL2) terminal renderer, italic letters are no longer cut at their cell's edge: the
  ascender of an italic d leans over the next cell as it does with page text (DOM), so it no longer
  reads as an a.
  ([#7032](https://github.com/ovis-sh/ovis/pull/7032))
- WebGL2 terminals keep the browser's subpixel text smoothing on supported displays. Text also
  stays sharp at fractional display scales such as 125%.
  ([#7206](https://github.com/ovis-sh/ovis/pull/7206))

### Maintenance
- The compiled server and the desktop app run on Bun 1.5.0 (including the 1.4.5 TLS, HTTP and DNS
  security fixes, lower idle server CPU usage, and faster asset and response compression). A Windows
  install from source installs or upgrades Bun to 1.5.0 when Bun is missing or older than 1.5.0.
  ([#7071](https://github.com/ovis-sh/ovis/pull/7071), [#7104](https://github.com/ovis-sh/ovis/pull/7104))
- Upgraded the toolchain to Bun 1.5.0 (`bun lint`, `bun check`, `Bun.Archive`) and TypeScript 7.1.2,
  and added formal TLA-ts verification (`formal/*.tla.ts`, `bun run verify:tla --fast`) to Fast
  checks.
  ([#7119](https://github.com/ovis-sh/ovis/pull/7119))
- The chat timeline's list library moves to @legendapp/list 3.9.4, with Ovis's scroll patch carried
  over unchanged: chat still sticks to the bottom, keeps the reading position as new rows arrive,
  and loads history as before.
  ([#6953](https://github.com/ovis-sh/ovis/pull/6953))

## [0.5.17] - 2026-12-16

### Added
- Previous agent and Next agent shortcuts step through the agents in the Agents list's order
  (working and waiting agents, plus resting ones when shown), across workspaces and PCs. They have
  no default key: pick one in Settings → Shortcuts (by @najy97).
  ([#6840](https://github.com/ovis-sh/ovis/pull/6840))
- On Linux and macOS, use **View Codex history by ID** in Chat to read a loaded local
  conversation without switching your terminal. Find its ID in Codex's `/status` session tab.
  ([#6805](https://github.com/ovis-sh/ovis/pull/6805))
- The Ovis host can follow Codex conversations started in a new local Bash or zsh terminal
  on herdr-core. Enable this with `OVIS_CODEX_SHELL=1` on the host.
  ([#6573](https://github.com/ovis-sh/ovis/pull/6573))
- On Linux and macOS, enable `thread-id` in Codex's `/statusline` to help Chat follow a local
  conversation when panes look alike or a long reply scrolls the question away. For a shorter
  marker, register the optional `ovis mcp --codex-statusline` provider.
  ([#6870](https://github.com/ovis-sh/ovis/pull/6870))
- The connection map in Settings → PCs & devices shows what each of your account's PCs has of
  its own: its SSH and address PCs and the browsers paired with it by code hang off it as small
  nodes, the same from whichever PC you look. More than three fold into "+N"; the ones that are on
  keep their places first, and none is drawn over another mark or name. A device of your account
  has a green dot while a PC that is on has it connected, and a browser paired by code that is also
  one of your account's devices is drawn once, as that device. The map's top line counts the green
  dots it draws.
  ([#5732](https://github.com/ovis-sh/ovis/pull/5732))
- The desktop app brings the work of herdr's TUI running on the same PC into the app, once: its window
  suggests it a single time, and Settings → Runtime offers "Bring in…" on the herdr TUI row. The same
  plan, wait and rollback as the move to herdr-core rebuild herdr's workspaces, tabs, splits and shells
  on the app's own herdr-core, with no runtime switch. Agents reopen on their conversations once you
  close them in herdr; herdr itself keeps running as it is. Not on Windows.
  ([#6459](https://github.com/ovis-sh/ovis/pull/6459))
- Paired watch devices can now connect to `/ws/fap` in server-enforced read-only mode, limited to
  workspace-scoped `thread_list`, `thread_read`, `harnesses`, and `subscribe`, while refusing
  mutating operations, `all_scope` expansion, and open or Portal visitors.
  ([#6453](https://github.com/ovis-sh/ovis/pull/6453))
- `GET /api/session` now serves a passive roster projection for `?passive=1` and watch-role
  callers without entering the pending-input delivery path.
  ([#6453](https://github.com/ovis-sh/ovis/pull/6453))
- Chat View now shows Gemini CLI conversations, including thinking summaries and tool output.
  Type `/` to find commands and skills from your project, your account, or installed extensions.
  (by @adhamlucas)
  ([#6786](https://github.com/ovis-sh/ovis/pull/6786))
- A PC that serves Ovis on herdr, where the move to herdr-core is offered, suggests it once: one line
  says herdr-core uses several times less CPU and keys respond faster, with Move… and Not now.
  Move… shows what moves, what stays behind and what switching back in Settings does before the
  move starts. Any answer is kept on the PC, so its other devices do not ask again, and a PC where a
  move was ever tried is not asked; Settings → Runtime keeps the move.
  ([#6391](https://github.com/ovis-sh/ovis/pull/6391))
- Use `sessions.*` in `ovis sdk` and `ovis mcp` to read a running agent's chat, send messages,
  list commands and skills, change models and resume earlier sessions on this PC or a connected PC.
  The same operations are available in `@ovis/sdk/core` without FAP. Existing `agents.*` tools
  continue to control FAP threads.
  ([#6544](https://github.com/ovis-sh/ovis/pull/6544))
- The SDK, CLI and MCP can read and answer a live agent's prompt, pin a send to the selected
  conversation and pass the displayed choices back with a model or effort change. SDK clients
  can also watch one pane for conversation, prompt and status changes.
  ([#6564](https://github.com/ovis-sh/ovis/pull/6564))
- Added `@ovis/sdk` (`packages/sdk`, plus the Bun-only `@ovis/sdk/local` subpath) providing a typed,
  browser- and Bun-compatible client over Ovis host HTTP/WebSocket APIs, local `/ws/fap` agent links
  with abortable handshakes and read-only mode negotiation, passive `/api/session/passive` roster
  reads, and declarative surface dispatch.
  ([#6481](https://github.com/ovis-sh/ovis/pull/6481))
- Added `ovis sdk` (`list`, `describe`, `call`) and `ovis mcp` (stdio and loopback-only HTTP with
  Bearer auth and Origin checks) commands in `apps/cli`, backed by `OVIS_SDK_SURFACE` with
  fail-closed `--read-only` filtering, monotonic option parsing, origin-bound credentials and
  bounded input.
  ([#6481](https://github.com/ovis-sh/ovis/pull/6481))
- Wired `apps/web/src/lib/fap/` to `@ovis/sdk` for local `/ws/fap` link creation and cancellable
  support probing.
  ([#6481](https://github.com/ovis-sh/ovis/pull/6481))
- You can paste a full pairing link on the Ovis relay tab in Connect a PC. The local confirmation
  page on Linux now refreshes the list of pending requests automatically.
  ([#6611](https://github.com/ovis-sh/ovis/pull/6611))
- **Move everything** can reopen an idle Antigravity (Agy) conversation on herdr-core. It waits for
  background tasks and leaves drafts and unverified conversations for you to handle. (by @Yoonwoo-Ha)
  ([#6772](https://github.com/ovis-sh/ovis/pull/6772))
- **Move everything** can reopen an idle OmO on its own session, even when herdr calls the pane
  `pi` or `claude`. It waits for active turns, questions and background jobs. (by @Yoonwoo-Ha)
  ([#6772](https://github.com/ovis-sh/ovis/pull/6772))
- When a move to herdr-core stops partway, its result now says of each agent whether it still runs on
  herdr-core, has ended there, or could not be checked, from the very terminal the move started it in.
  An ended agent the move had ended in herdr can be reopened in its own herdr pane with one click,
  once, and only where a launch would take it; Settings > Runtime keeps that result reachable.
  ([#6458](https://github.com/ovis-sh/ovis/pull/6458))
- Added `client.files.text()` (backed by the host's existing `GET /api/fs/text` route) to
  `@ovis/sdk` and exposed `files.stat`, `files.read`, and `files.text` on `OVIS_SDK_SURFACE`
  (`ovis sdk` and `ovis mcp`) as drive-only read tools (`readOnly: false`), matching the host's
  `/api/fs/*` watch refusal rules and using strict UTF-8 / base64 encoding for `files.read`.
  ([#6522](https://github.com/ovis-sh/ovis/pull/6522))
- Predictive echo (experimental), off by default: when turned on in Settings > Terminal (Auto draws only on a slow
  link, Always draws on any), the letters you type at a shell prompt show at once, before the PC sends them back,
  with a faint underline until it does. It works only while the shell's line editor reads a line (bash 5.1 or
  later, zsh and fish, which turn on bracketed paste then) and this page seems to be the only one typing; never at
  a password prompt outside the line editor, and not in shells without bracketed paste. Settings says why it is
  paused when it is.
  ([#6340](https://github.com/ovis-sh/ovis/pull/6340))
- Lazy-loaded FAP agent link thread surface (`FapThreadView`), thread directory and stream hooks
  (`useFapThreads` and `useFapThread`), and URL-driven activation (`?fap=1` / `?fap_thread=...`)
  that keep ordinary terminal and chat views free of eager agent-link loading and sockets.
  ([#6482](https://github.com/ovis-sh/ovis/pull/6482))
- V2 event timeline rendering (messages, streaming chunks, tool calls, plans, usage, subagent
  cancellation, and interactive approval cards), model and reasoning pickers, composer with
  optimistic interrupt, and read-only watch mode presentation.
  ([#6482](https://github.com/ovis-sh/ovis/pull/6482))

### Changed
- Chat can now show Codex replies before the conversation file updates. It uses
  the running Codex server when available and can preview visible terminal text
  when the server can't supply the reply. The saved answer replaces the preview.
  ([#6887](https://github.com/ovis-sh/ovis/pull/6887))
- Chat now sends ordinary follow-ups to the working agent's own queue when supported.
  If the agent cannot take the message yet, Ovis keeps it in order. Turn off
  **Send queued messages automatically** to keep follow-ups for **Send now**.
  ([#6841](https://github.com/ovis-sh/ovis/pull/6841))
- A pi, OmO or omp pane that Ovis started reports its context, and OmO its runs, straight to Ovis:
  the agent no longer starts a separate Ovis process for each report after a turn or a model switch.
  ([#5988](https://github.com/ovis-sh/ovis/pull/5988))
- Switching from Terminal to Chat starts reading a known conversation while Chat loads.
  As the last reply grows, the chat list can keep earlier messages in place with less CPU work.
  ([#6810](https://github.com/ovis-sh/ovis/pull/6810))
- Add PC and Earlier sessions now load when you open them, reducing the initial download.
  ([#6810](https://github.com/ovis-sh/ovis/pull/6810))
- New Codex panes on herdr-core now use Codex's usual server by default, so you can use
  Codex's own remote control. For direct Chat turns and approvals through a private server,
  set `OVIS_CODEX_APP_SERVER=1` on the Ovis host and restart it.
  ([#6805](https://github.com/ovis-sh/ovis/pull/6805))
- One PC has one word everywhere: an SSH, address or relay entry of a PC that is also one of your
  account's PCs says what the account says of that PC in the sidebar, the list, Manage account and
  the map. A route that fails, or a saved pairing that PC refused, shows as a detail of that route
  ("SSH: could not connect"), so a PC that is on through another route reads On.
  ([#5732](https://github.com/ovis-sh/ovis/pull/5732))
- On a phone, a map with more PCs and devices than fit keeps this device first, then the ones that
  are on, and folds the ones that are off or failed first.
  ([#5732](https://github.com/ovis-sh/ovis/pull/5732))
- Every device of your account shows the same "Last used" date for another device, in Manage
  account and on the map, taken from whichever of your PCs or the account knows it; only the device
  you are using reads "In use now".
  ([#5732](https://github.com/ovis-sh/ovis/pull/5732))
- A new desktop app install runs on herdr-core's shared session, so the terminals the hc command and
  the Herdr app open show in Ovis too. An existing install stays on its own session and can switch
  from Settings → Runtime → Shared terminals; its terminals there keep running, and Settings offers
  the way back. Where another Ovis already serves the shared session, nothing changes and Settings
  says which. On the shared session the app never updates, restarts or stops the core, writes
  nothing into hc's settings by itself, and removing the app leaves the core running.
  ([#6466](https://github.com/ovis-sh/ovis/pull/6466))
- On a Linux or macOS PC with no herdr and no earlier Ovis plugin, the one-line installer now runs Ovis
  on herdr-core instead of installing herdr: the herdr-core already there (the Herdr app's included),
  or herdr-core 0.1.23 installed into `~/.local/bin`, pinned and checked against its SHA-256. The Herdr
  app with no answering herdr-core keeps herdr and never makes it download one. On supported releases
  the installer's own first start, before any service, has the server save herdr-core as Settings >
  Runtime's choice, which Settings changes, so it no longer locks the runtime with `OVIS_RUNTIME`; one
  an earlier install wrote is left as it is. A PC set up this way stays on herdr-core when herdr shows
  up later: herdr's traces are the fresh-install rule. `--no-service` now also holds on
  herdr-core: Ovis starts once and no service is set up.
  ([#6390](https://github.com/ovis-sh/ovis/pull/6390))
- A PC where Ovis ran as a herdr plugin now keeps herdr, with the installer and when Ovis picks the
  runtime by itself, even where a herdr-core answers; Settings > Runtime switches to herdr-core. A PC
  that already has herdr keeps it, and Windows is unchanged.
  ([#6390](https://github.com/ovis-sh/ovis/pull/6390))
- Ovis started on a PC with no herdr and no earlier plugin now picks herdr-core by itself when one
  answers, as Settings > Runtime's default says.
  ([#6390](https://github.com/ovis-sh/ovis/pull/6390))
- On a Linux or Mac PC that runs herdr-core, Ovis now has herdr-core keep 10 MB of history for each
  terminal (herdr-core's own default is 5 MB) when your herdr-core settings file names no
  `history_mb`; a value you set stays. It applies to terminals started afterwards.
  ([#5939](https://github.com/ovis-sh/ovis/pull/5939))
- When several clients refresh the same session together, Ovis can answer them with one read.
  Opening a tab in a Git workspace on herdr-core also skips a separate lookup for each pane.
  ([#6795](https://github.com/ovis-sh/ovis/pull/6795))
- Opening a terminal downloads less JavaScript. When you switch to Chat, the conversation view
  and timeline load together. Long conversations use less CPU as replies stream in.
  ([#6790](https://github.com/ovis-sh/ovis/pull/6790))
- On a phone, hold a word in Terminal to copy, paste or adjust the selection. The default Lean
  key bar now puts Input line beside Esc. Open the arrow pad to read output without typing.
  ([#6830](https://github.com/ovis-sh/ovis/pull/6830))
- Terminal asks before pasting line breaks that could run commands while typing directly on a
  touch screen. The preview marks each line break, including one at the end.
  ([#6830](https://github.com/ovis-sh/ovis/pull/6830))
- The SDK's `machinePath(machineId, path)` now takes the machine ID first, matching the protocol
  helper. Use `"local"` for this PC. A relative `machines/...` route follows the selected PC.
  ([#6564](https://github.com/ovis-sh/ovis/pull/6564))
- No Ovis server restarts the herdr-core it reaches to clear an agent's `NO_COLOR` any more: no
  process of Ovis starts a core as its own child, so none can prove which core a restart would
  reach. Settings > Runtime says instead that terminals pick up the login environment the next time
  the engine starts; Ovis still turns colour back on in the terminals it opens.
  ([#6350](https://github.com/ovis-sh/ovis/pull/6350))
- When an older Ovis helper is still running on a PC, the note on that PC's row now also says that
  an Ovis on another computer may be out of date and should be updated.
  ([#6484](https://github.com/ovis-sh/ovis/pull/6484))
- Predictive echo (experimental, still off by default) now asks the PC for the pane's typing lease where the PC and
  every PC in between offer it, and draws typing early only while it holds it. While it does, other Ovis writers wait
  until the early typing is erased. A PC that does not offer the lease keeps the earlier checks.
  ([#6514](https://github.com/ovis-sh/ovis/pull/6514))
- Chat can now send queued follow-ups after your phone locks or your browser disconnects.
  Ovis checks your access and the original agent session before sending. Messages you put
  on hold still wait for **Send now**.
  ([#6781](https://github.com/ovis-sh/ovis/pull/6781))
- Settings from before Ovis took its name are moved for you: the first start through the plugin or
  the `ovis` command after this update renames each `HERDR_WEB_*` setting to its `OVIS_*` name in the
  plugin's `env` and `.env` files (the old file stays beside it as `.bak`), and one set in a shell or
  a service unit is used for that start and written to the plugin's `env` file, so an install whose
  access token had the old name keeps it. A server started directly reads an old name it is started
  with but writes nothing. Besides that, only the installers and the Windows app still read an old
  name, for an install that has not started since the update.
  ([#5748](https://github.com/ovis-sh/ovis/pull/5748))
- A command that needs an argument, sent without one (such as Claude's `/fast`), opens the
  agent's own picker in the pane: its chip now says it runs in the terminal and offers
  **Open Terminal**.
  ([#5766](https://github.com/ovis-sh/ovis/pull/5766))
- An older app (0.5.16 or earlier, including the Android 1.0.13 app) that sends a bare `/resume`
  is answered with "use the terminal" instead: the PC no longer types it into the agent, where its
  session picker would take the next message.
  ([#5766](https://github.com/ovis-sh/ovis/pull/5766))
- A phone keeps its PC list up to date with far less traffic while agents work: a change that only moves a
  context meter, a status clock or a title's spinner reaches it at most every 30 seconds, and any other change
  at once.
  ([#6673](https://github.com/ovis-sh/ovis/pull/6673))
- On a PC serving herdr TUI where the move to herdr-core is offered, Settings > Runtime's herdr-core
  row now opens the move (or the herdr-core install before it) instead of a plain switch that left
  the work behind in herdr. Switching the view without moving stays one step away, inside the move.
  ([#6276](https://github.com/ovis-sh/ovis/pull/6276))
- The desktop app's Settings > Runtime says herdr TUI's terminals keep running on this PC while
  herdr runs there, and that Ovis in the browser (the herdr plugin) shows them; with herdr installed
  but stopped, it says so and how to see its terminals.
  ([#6276](https://github.com/ovis-sh/ovis/pull/6276))
- The terminal uses less CPU as output scrolls past. WebGL2 also skips empty parts of the screen
  when you type or switch tabs.
  ([#6770](https://github.com/ovis-sh/ovis/pull/6770))
- The terminal draws on the GPU (WebGL2) on a desktop computer with a real graphics chip, so many panes
  of output stay smooth at lower CPU. Phones, tablets and software GPUs keep drawing with the page's
  own text, and so does a tab whose GPU keeps failing. Switch back in Settings > Terminal > Terminal
  drawing.
  ([#6480](https://github.com/ovis-sh/ovis/pull/6480))
- The terminal now sends ordinary compressed text and colors to the renderer as bytes, avoiding
  extra conversions during long bursts of output.
  ([#6585](https://github.com/ovis-sh/ovis/pull/6585))
- A terminal pane on herdr-core now keeps its history by size, 10 MB by default (as Ghostty does),
  not its last 2,000 lines: about 9,000 rows of 120 columns, more in a narrow pane. Settings >
  Terminal > Scrollback picks 2 to 50 MB on each device, for terminals opened after the change. The
  Ovis TUI keeps 10 MB too.
  ([#5953](https://github.com/ovis-sh/ovis/pull/5953))
- Terminal links open faster on slower connections. Ovis waits to download the chat timeline
  until you switch to Chat. WebGL2 also uses less CPU as text scrolls through multiple panes.
  ([#6782](https://github.com/ovis-sh/ovis/pull/6782))
- Sped up opening, removing, and switching Git worktrees and creating, closing, and switching sessions across both host and web UI: atomic rename-and-background-delete worktree removal, cached Git/PR/diff/log/favicon and command lookups, parallel inventory and summary queries, optimistic create/close UI updates, settled font and dialog caches, and reduced render and layout work during sidebar switching.
  ([#6824](https://github.com/ovis-sh/ovis/pull/6824))

### Removed
- Unused `alt-runtime` runtime stub (`OVIS_RUNTIME` now accepts `herdr` or `herdr-core`).
  ([#5748](https://github.com/ovis-sh/ovis/pull/5748))
- The built-in browser (desktop app browser tabs, PC-hosted browser and phone/web view, own-browser
  driving, `ovis browser` / `ovis_browser_*` agent tools, the per-agent browser MCP setting, and the
  Settings → Browser page). Web link settings moved back to Settings → Chat → Files, and any saved
  choice to open links in the built-in browser falls back to the system default.
  What it left on disk stays until you delete it: the desktop app's browser profile (its cookies and
  sign-ins, the `ovis-browser-mine` partition in the app's data folder), and in Ovis's state folder the
  `browser` folder (the browser Ovis downloaded, its profile, and what agents saved from pages),
  `browser tools` and `browser-tokens`. The `/api/browser/*` routes, the `browser-control` and
  `browser-input` messages and the `ovis_browser_*` calls are gone on purpose, an exception to the API
  only growing: an older app's or agent's call to a removed route or tool is refused cleanly, and a
  removed message is ignored (refused with `browser_refused` when it would reach another PC).
  ([#5744](https://github.com/ovis-sh/ovis/pull/5744))
- The superseded `ovis-join:1:` PC invite CLI (`ovis join`), installer flags (`--join`,
  `--join-file`, `OVIS_JOIN`), and test vectors; add PCs with `ovis login` (`ovis add`).
  ([#5759](https://github.com/ovis-sh/ovis/pull/5759))
- Pre-rename `herdr-web-ui` browser storage, cookie, and state-directory migration shims.
  ([#5759](https://github.com/ovis-sh/ovis/pull/5759))
- A browser signed in or paired before the herdr-web-ui rename (old cookie) is signed out, and
  signs in or pairs again.
  ([#5759](https://github.com/ovis-sh/ovis/pull/5759))
- The old agent-to-agent calling feature, including the `ovis agent` command, the tools an agent
  got at launch, the ACP keeper and **Settings → Agent calls**. The new `/ws/fap` interface
  supports background threads through the SDK and the `agents.*` tools. Agents you
  start yourself keep their chat, live replies, cards, model picker and Stop as before. A called agent
  an earlier version left running in its own pane is ended when Ovis next starts, and Ovis removes the
  `acp` and `agent-tools` folders it kept in its state folder. `/api/fap`, `/api/agent-tools/always`,
  `/api/pane/turn/cancel`, `/api/pane/turn/release`, `/api/pane/turn/cancel-children` and the
  `fap-events` message are gone on purpose, an exception to the API only growing: an older app sees
  the feature missing and uses the Stop key as before, and an older PC's agent asking this PC is told
  it does not take agent calls.
  ([#5758](https://github.com/ovis-sh/ovis/pull/5758))
- Retired the legacy Ovis for Mac app (`app/mac`) and Ovis for Windows setup app (`app/windows`) and
  their release workflows in favor of the desktop app. Installed copies keep working and their server
  keeps updating; `/Ovis.exe` now downloads the desktop installer, and `/Ovis.dmg` opens the home page,
  whose download button picks the build for the Mac's CPU.
  ([#5760](https://github.com/ovis-sh/ovis/pull/5760))
- Removed the legacy `herdrweb.dev` root redirect stubs from `site/` while keeping `site/demo/`.
  ([#5760](https://github.com/ovis-sh/ovis/pull/5760))
- Ovis Memory (the on-PC memory store under `server/memory`, the `/api/memory` routes, the
  Settings → Memory page, its Experimental toggle, and the demo `/api/memory` handler). Any notes
  already stored under `<stateDir>/memory` stay on disk until you delete them. The `/api/memory`
  routes are removed on purpose, an exception to the API only growing.
  ([#5763](https://github.com/ovis-sh/ovis/pull/5763))
- Terminal-only slash commands and the **Terminal commands** group are no longer listed in the
  Chat `/` menu; disk-discovered skills, Chat-usable built-ins, dialog-backed commands, and
  `/resume` (for agents with Earlier sessions) remain available, and hand-typed slash commands
  still send as text. Copilot and Letta have no Earlier sessions, so `/resume` is gone from their
  Chat menus.
  ([#5766](https://github.com/ovis-sh/ovis/pull/5766))
- Sending a slash command from Chat no longer opens the terminal over the chat.
  ([#5766](https://github.com/ovis-sh/ovis/pull/5766))

### Fixed
- With **Direct typing** in Terminal, Enter now sends a short word to Codex even when
  the keyboard finishes composing it at the same time. Shift+Enter inserts a line break.
  ([#6889](https://github.com/ovis-sh/ovis/pull/6889))
- Chat can follow the Codex `thread-id` status item or the Ovis Chat MCP marker even
  when more than 32 conversations are loaded.
  ([#6885](https://github.com/ovis-sh/ovis/pull/6885))
- The herdr plugin now checks the Ovis state folder before changing its saved port. If the folder
  is a link, belongs to another user or is held by another Ovis serving herdr-core, the plugin
  leaves the saved port alone and explains why it cannot start.
  ([#6872](https://github.com/ovis-sh/ovis/pull/6872))
- A PC connected through **Add to this PC** loses access when you remove the receiving PC
  from the account, even if you rolled that PC back to Ovis 0.5.16 first.
  ([#6877](https://github.com/ovis-sh/ovis/pull/6877))
- When you remove the Linux desktop app's `.deb` package, the uninstaller checks the connected
  herdr-core server before asking it to stop. If another session takes over the socket, its
  terminals keep running. Without Python 3, the uninstaller gives you manual steps instead.
  ([#6875](https://github.com/ovis-sh/ovis/pull/6875))
- On macOS, Ovis now checks the folders and links leading to the herdr-core lock, including
  their access lists. It refuses to start if another account could redirect the lock and let
  two Ovis servers manage the same core.
  ([#6876](https://github.com/ovis-sh/ovis/pull/6876))
- If the state folder moves while Ovis starts, Ovis refuses to start in the replacement folder.
  ([#6880](https://github.com/ovis-sh/ovis/pull/6880))
- Chat keeps an OpenCode follow-up on hold if it can no longer confirm which conversation is open.
  The warning about the last session stays visible until Chat loads the new conversation.
  ([#6879](https://github.com/ovis-sh/ovis/pull/6879))
- On herdr-core, Terminal now warns when the connection disappears before the core confirms
  typing or named keys. Check the terminal before entering the text again.
  ([#6878](https://github.com/ovis-sh/ovis/pull/6878))
- When you move a PC to another account, Ovis now limits the delay requested by the account
  service to 60 seconds. A large `Retry-After` value could stall the move for hours or cause
  immediate retries. (by @lostxiaoq)
  ([#6836](https://github.com/ovis-sh/ovis/pull/6836))
- **Add to this PC** for another PC of your account now finishes. That PC lets this one in on the
  account's admission with nothing to approve, as it lets in a device of the account. Before, it
  waited 90 seconds for an approval no app could give and then said nobody approved it.
  ([#6410](https://github.com/ovis-sh/ovis/pull/6410))
- After you add this PC, Ovis closes its pairing window even if you reopened the dialog or two
  requests to refresh the window overlapped. A separate pairing link stays open.
  ([#6721](https://github.com/ovis-sh/ovis/pull/6721))
- A pi or OmO reply no longer starts with leftover text from the previous message when Ovis
  restarts while the agent is writing: after reconnecting, the agent's live text resumes with
  only the message still being written.
  ([#5971](https://github.com/ovis-sh/ovis/pull/5971))
- An Agy back at its prompt while a background command it started still runs no longer shows as working: its
  screen's status row is read while herdr-core reports it working, and `? for shortcuts` ends its turn there (by @Yoonwoo-Ha).
  ([#6828](https://github.com/ovis-sh/ovis/pull/6828))
- An Agy chat whose turn Agy ended on an error (a model request answered 404 or 503) no longer stays working:
  Agy keeps that end only in its conversation database, as it does a stopped reply.
  ([#6713](https://github.com/ovis-sh/ovis/pull/6713))
- An Agy turn the person stopped (Esc, shown as
  `Interrupted · What should Antigravity CLI do instead?` above its prompt) no longer stays working
  in Chat when nothing else records the stop, such as a stop before any reply or right after a
  tool, on herdr and on herdr-core.
  (by @Yoonwoo-Ha)
  ([#6739](https://github.com/ovis-sh/ovis/pull/6739))
- Agy's **Send now** no longer leaves a message looking unsent when its native conversation already
  accepted it while a background timer keeps the terminal marked working.
  (by @Kinetic27)
  ([#6661](https://github.com/ovis-sh/ovis/pull/6661))
- Antigravity Chat now requires the pane's process to hold the conversation's exclusive lock.
  When ownership cannot be verified, including on Windows, use the terminal instead.
  ([#6577](https://github.com/ovis-sh/ovis/pull/6577))
- An Agy chat shows "The conversation could not be read" less often while Agy writes during a read: a ledger
  that changed while its read prefix was checked is checked again, and a database copy that met an in-place
  write is taken again, a few times each. (by @Yoonwoo-Ha)
  ([#6813](https://github.com/ovis-sh/ovis/pull/6813))
- An Agy background command, timer or subagent that Agy's restart stopped no longer stays running in the background
  tasks list when it started within a minute of the restarted process: Agy's own restart notice ends it as lost. (by @Yoonwoo-Ha)
  ([#6826](https://github.com/ovis-sh/ovis/pull/6826))
- An Agy in a kept herdr-core terminal can come back on the conversation it showed when herdr-core brings the
  lost terminal back, for example after a reboot, as Claude Code and Codex can, instead of as a bare shell. Ovis
  reports `agy --conversation <id>` with the options it ran with that mean the same again (such as `--sandbox`,
  `--mode`, `--model`). A one-shot run (`-p`, `--print`, `--prompt`), or an Agy whose options cannot be carried as
  they ran (a remote agent, permissions skipped, inline settings, a settings file gone since, a relative path, an
  option Ovis does not know), comes back as a shell.
  (by @Yoonwoo-Ha)
  ([#6738](https://github.com/ovis-sh/ovis/pull/6738))
- On herdr-core, Chat for an Agy started in a terminal shows its empty start, as it does for Claude Code, instead
  of saying it has not recorded a conversation yet. (by @Yoonwoo-Ha)
  ([#6812](https://github.com/ovis-sh/ovis/pull/6812))
- An Agy background command past its notification timeout ("Background command is still running after …") no longer
  shows as completed in the background tasks list while it runs, and a command the model killed ("was canceled")
  shows as cancelled, not completed. (by @Yoonwoo-Ha)
  ([#6827](https://github.com/ovis-sh/ovis/pull/6827))
- On Android, opening the soft keyboard no longer double-counts the keyboard inset or leaves a
  keyboard-tall blank band under the terminal, and fractional-density phones keep keyboard
  detection active while typing so the terminal grid stays held and the cursor row remains visible
  above the key bar and keyboard.
  ([#6625](https://github.com/ovis-sh/ovis/pull/6625))
- On a PC's page, a PC you just added to your account no longer sits on Checking… with Check again in
  the sidebar, the PC switch, Settings and its My PCs list once its first check has answered: those rows
  now say On (or Off) at the same moment the connection map does.
  ([#5743](https://github.com/ovis-sh/ovis/pull/5743))
- Arrow keys and other named keys move the cursor at once again on herdr. Since session resume
  arrived, about half of them could take a tenth of a second longer to show.
  ([#6378](https://github.com/ovis-sh/ovis/pull/6378))
- A malformed message from another PC you added, or from any connected app, no longer stops Ovis on
  this PC. That connection alone ends: the other PC shows as lost and reconnects.
  ([#6392](https://github.com/ovis-sh/ovis/pull/6392))
- Chat Markdown shows the heading text in `## Release ##` and recognizes indented and empty headings.
  ([#6678](https://github.com/ovis-sh/ovis/pull/6678))
- Chat now counts edits far apart in a large file correctly. Changing the first and last lines
  used to make the whole file appear deleted and added again.
  ([#6773](https://github.com/ovis-sh/ovis/pull/6773))
- A chat that follows the newest output keeps following it while the window's height changes,
  instead of showing Jump to latest on its own.
  ([#6431](https://github.com/ovis-sh/ovis/pull/6431))
- Chat keeps the unchanged lines around a small edit to a large file as context in the diff and
  counts only the lines that changed.
  ([#6686](https://github.com/ovis-sh/ovis/pull/6686))
- Chat search finds literal text inside fenced code blocks, including shell comments, backticks and
  exponentiation operators.
  ([#6688](https://github.com/ovis-sh/ovis/pull/6688))
- A literal pipe in a Markdown table stays in its cell in Chat, including in code such as a shell
  pipeline. The cells after it stay under their own headings.
  ([#6687](https://github.com/ovis-sh/ovis/pull/6687))
- Releasing a scrollbar drag in chat keeps the place you dragged to when the agent starts working.
  ([#5821](https://github.com/ovis-sh/ovis/pull/5821))
- A finger on the chat stops it following new output at once, even while a scroll to the newest
  message is under way, and lifting it no longer pulls a reader who scrolled up back to the end.
  ([#6022](https://github.com/ovis-sh/ovis/pull/6022))
- Claude Code 2.1.340's questions show their options on the card again, with their tabs and the review
  of the answers, instead of a "Waiting for input" card that offers only ↑, ↓, Enter and Esc.
  (by @todor-a and @Noobear)
  ([#6724](https://github.com/ovis-sh/ovis/pull/6724))
- Chat now previews Claude Code replies as they appear in the terminal, even with a
  follow-up queued. The saved reply replaces the preview in place.
  ([#6869](https://github.com/ovis-sh/ovis/pull/6869))
- Claude Code approvals, sends, and **Send now** recovery now re-verify the exact displayed
  command panel, foreground process group, and live input draft before each write, refuse stale
  permission hooks that arrive out of order, and keep held invisible-character drafts whole when
  they contain horizontal divider lines.
  ([#6850](https://github.com/ovis-sh/ovis/pull/6850))
- Claude Code Chat follows the foreground conversation after `/resume` and `/clear`. A hook from
  a child Claude can no longer take over its approval cards.
  ([#6576](https://github.com/ovis-sh/ovis/pull/6576))
- Chat shows Claude Code conversations again when `~/.claude` is a directory root owns, such as a
  volume mounted into a container. It stayed empty, with the sent message pending and no model.
  (by @edkief)
  ([#6743](https://github.com/ovis-sh/ovis/pull/6743))
- Subscription usage names a Claude Ultra plan (formerly Max 20x) Ultra, not Max.
  ([#6689](https://github.com/ovis-sh/ovis/pull/6689))
- `ovis logout` now checks that the PC and account you confirmed still match before it
  revokes any devices. A conflicting port setting can no longer remove another PC from
  the account. Update both the CLI and the host to use this check.
  ([#6632](https://github.com/ovis-sh/ovis/pull/6632))
- When a pane closes with the keyboard in it, the pane shown in its place now takes the keyboard, whoever
  closed it: this device, another one, an agent, or a shell that exits. The pane was drawn as the current
  one while the focus stayed on the page, so typing went nowhere until the pane was clicked.
  ([#6681](https://github.com/ovis-sh/ovis/pull/6681))
- Codex Chat keeps showing the finished reply when Codex draws one of its tips above the turn
  footer.
  (by @lvuping)
  ([#6744](https://github.com/ovis-sh/ovis/pull/6744))
- On Linux, Codex Chat now recovers the pane's Codex process from `shell_pid` and its active
  terminal foreground process group when `pane.process_info` reports an empty `foreground_processes`
  list (both for direct Codex launches and shell-launched Codex sessions), failing closed when the
  foreground process cannot be unambiguously verified.
  ([#6848](https://github.com/ovis-sh/ovis/pull/6848))
- Chat can follow a local Codex session across multiple panes, late connections and
  side chats when the live screen uniquely identifies the conversation.
  ([#6805](https://github.com/ovis-sh/ovis/pull/6805))
- Ovis leaves local Codex's own terminal recovery reports intact when it cannot identify
  the conversation. Local Codex versions that send no report can return to a shell after
  a lost terminal.
  ([#6805](https://github.com/ovis-sh/ovis/pull/6805))
- In fullscreen Codex, a phone swipe keeps scrolling the conversation when your finger reaches the
  pinned prompt or input box. On herdr, it also moves one row per row swiped when Codex handles scrolling.
  ([#6803](https://github.com/ovis-sh/ovis/pull/6803))
- Ovis recognizes Codex on a remote Linux machine when herdr-core omits its foreground program.
  Ovis holds the first message for review when it cannot verify that Codex still has the terminal.
  ([#6600](https://github.com/ovis-sh/ovis/pull/6600))
- On Linux, Chat can show a resumed Codex conversation on a separately started local app server
  when the pane is its only connected client and the server holds one conversation.
  ([#6606](https://github.com/ovis-sh/ovis/pull/6606))
- Chat finds a Codex conversation resumed as `codex resume -s <sandbox> <id>` (options before the
  id), and no longer reports it unavailable while that conversation's own subagents stay loaded.
  ([#6715](https://github.com/ovis-sh/ovis/pull/6715))
- Switching Codex conversations retires the previous selection's approvals and pending
  sends. Chat keeps an unsent draft with its original conversation until you edit it.
  ([#6573](https://github.com/ovis-sh/ovis/pull/6573))
- Chat follows the selected Codex conversation again after an Ovis restart or a dropped
  connection in terminals with `OVIS_CODEX_SHELL=1`. New conversations open with an empty Chat
  before the first message.
  ([#6838](https://github.com/ovis-sh/ovis/pull/6838))
- Chat can find more Codex answers when the terminal hides link destinations or code fences,
  or keeps the question visible while the beginning of a long reply scrolls away.
  ([#6714](https://github.com/ovis-sh/ovis/pull/6714))
- A long text that reaches the message box as one typed insertion, with no paste event (as a
  phone keyboard's clipboard can put it in), now attaches as a text file like any other long paste
  instead of filling the box. (by @Yoonwoo-Ha)
  ([#6814](https://github.com/ovis-sh/ovis/pull/6814))
- An account check of a PC that could not be made (on the page of a PC that runs Ovis 0.5.15, or
  when the relay closes before the PC answers) no longer makes it read "Could not reach this
  machine". The PC reads Unknown until the page's own check starts, Checking… while it runs, and
  then On or Off as that check finds it.
  ([#5732](https://github.com/ovis-sh/ovis/pull/5732))
- A PC that answered and was then stopped reads Off on the map as soon as the list does, and the
  map's count drops with it.
  ([#5732](https://github.com/ovis-sh/ovis/pull/5732))
- On herdr-core, an arrow, Home or End key pressed right after typing no longer waits about 3 seconds once the
  terminal view has caught up after falling behind on output.
  ([#6369](https://github.com/ovis-sh/ovis/pull/6369))
- On herdr-core, a full mouse wheel step now scrolls three rows in fullscreen Codex and Claude Code
  at the default speed. Smaller trackpad movements still scroll one row at a time.
  ([#6535](https://github.com/ovis-sh/ovis/pull/6535))
- A device you disconnect in the desktop app is now let go by your other PCs at once, as on the web,
  instead of at their next account read up to five minutes later.
  ([#5736](https://github.com/ovis-sh/ovis/pull/5736))
- The desktop app closes the pairing window when you add this PC to your account or select
  **Stop waiting**. It could previously prompt you to approve new devices for up to ten more minutes.
  ([#6601](https://github.com/ovis-sh/ovis/pull/6601))
- Removing the desktop app (the .deb, or the Windows uninstaller) stops only the herdr-core server
  of the hc session the app recorded as its own at its last launch (`hc-session` in its data
  folder), and only when it can tell that server serves that session. It stops nothing for an
  install on the shared `default` session or with no record, while hc's config names a socket, when
  nothing (or only a stale socket file) is on the session, or, on Linux, when the listening process
  serves another session by its own settings. Before, it ran `hc server stop` for session `ovis`
  whatever the install used, which also reached a core a `socket` in hc's config named and could
  start a core when none ran. The removal now says why it stopped nothing, and how to stop a core by
  hand.
  ([#6343](https://github.com/ovis-sh/ovis/pull/6343))
- The diff viewer shows an untracked file as binary when Git marks it that way in .gitattributes,
  even when the file starts with printable text.
  ([#6685](https://github.com/ovis-sh/ovis/pull/6685))
- An hc-only machine proxy (`machine-entry.ts`) now refuses `/ws/fap` with `400 unsupported` before
  touching the local FAP bridge.
  ([#6453](https://github.com/ovis-sh/ovis/pull/6453))
- Cancelling a browser FAP `connect()` or `hello()` handshake immediately closes the in-progress
  WebSocket and skips the compatibility probe without caching `not_offered`.
  ([#6453](https://github.com/ovis-sh/ovis/pull/6453))
- In Firefox on macOS, a period or comma typed right after a Korean syllable reaches the terminal
  again instead of being dropped.
  ([#6627](https://github.com/ovis-sh/ovis/pull/6627))
- Shared file routes (`/api/fs/*`) and directory listing (`/api/workspace/directories`) now walk
  segments without following symlinks or reparse points, verify device, mount-table, link-count,
  file-type, protected-root, and final-path invariants directly on the opened handle across Linux,
  macOS, and Windows, and serve directly from that verified handle instead of re-opening by path.
  ([#6856](https://github.com/ovis-sh/ovis/pull/6856))
- Error answers, including legacy herdr socket connection errors forwarded between PCs, no longer
  disclose absolute host filesystem paths.
  ([#6856](https://github.com/ovis-sh/ovis/pull/6856))
- A truncated Git commit message in History ends on a complete character, including when the limit falls inside an emoji.
  ([#6680](https://github.com/ovis-sh/ovis/pull/6680))
- Chat opens Grok Build 2.0 conversations on Linux when the foreground process holds the
  matching session lease.
  ([#6602](https://github.com/ovis-sh/ovis/pull/6602))
- On herdr-core, a key bar key or Ctrl/Alt chord pressed right after typing (a custom Ctrl+C, Esc, an arrow) no
  longer waits about 3 seconds when Ovis can type it in the program's current keyboard mode. After that terminal
  view was paused, while the program asks for every key as a code (kitty's report-all-keys mode), or for a key Ovis
  does not type itself, the key still waits behind your typing as before.
  ([#6315](https://github.com/ovis-sh/ovis/pull/6315))
- If Ovis cannot find or start a saved or automatically selected herdr-core, it falls back to
  the herdr TUI for that run. Settings → Runtime explains why. Ovis can show an existing herdr
  session but does not start herdr. A state folder error or an explicit `OVIS_RUNTIME=herdr-core`
  setting still stops startup.
  ([#6272](https://github.com/ovis-sh/ovis/pull/6272))
- A herdr-core whose `hc` answers `--version` but whose core never answers at startup no longer
  keeps serving a dead herdr-core: startup now fails as a core start failure, so a found or saved
  herdr-core falls back to herdr TUI (with Settings explaining why) while `OVIS_RUNTIME=herdr-core`
  still stops. An answering core that only omits its PID continues serving herdr-core as before.
  ([#6849](https://github.com/ovis-sh/ovis/pull/6849))
- Chat can send a message while Hermes is working, even on narrow terminals or while the spinner
  redraws. Text you typed in Hermes still blocks the send.
  ([#6669](https://github.com/ovis-sh/ovis/pull/6669))
- A managed Ovis (started by the herdr plugin or as a service) no longer makes its update folder or
  its launcher's lock in a state folder the server will refuse: the launcher and the supervisor
  check the folder first and stop with the reason and what to change when the folder is a link,
  belongs to another account, is spelled with a `..`, or another Ovis serving herdr-core holds it.
  ([#6388](https://github.com/ovis-sh/ovis/pull/6388))
- Recovering an interrupted `ovis logout` no longer signs this PC out of an account it joined later.
  If you add the PC again while Ovis requests proof for logout, Ovis keeps the new listing.
  ([#6722](https://github.com/ovis-sh/ovis/pull/6722))
- Requests routed through the `/api/machines/local/...` alias no longer bypass the
  other-machine file refusal when `localFiles` is disabled, keeping file, directory, diff,
  git, PR, and pane-file endpoints off the host's local disk.
  ([#6843](https://github.com/ovis-sh/ovis/pull/6843))
- Bounded concurrent mirrored terminal `pane.read` requests with per-pane single-flight
  coalescing, adaptive backoff, and macrotask yielding, and stopped polling paused or unwatched
  mirrored panes so screen mirroring no longer starves HTTP requests or WebSocket reconnects.
  ([#6851](https://github.com/ovis-sh/ovis/pull/6851))
- Mobile terminal key bar now stays cleanly separated from the terminal viewport when the soft keyboard opens: `.pane-terminal` isolates and clips its positioned layers, `.key-bar` paints above the terminal stacking context, and the floating key bar keeps a small top gap clear of the cursor row.
  ([#6829](https://github.com/ovis-sh/ovis/pull/6829))
- Korean Cheonjiin vowel strokes stay with the consonant while composing a syllable on WebKit.
  ([#6830](https://github.com/ovis-sh/ovis/pull/6830))
- Session creation, launch and restore check that the terminal runtime still matches the one that received the request.
  ([#6563](https://github.com/ovis-sh/ovis/pull/6563))
- The model picker rejects stale choices. Claude keeps the confirmed model while its updated transcript is pending.
  ([#6563](https://github.com/ovis-sh/ovis/pull/6563))
- On macOS, Ovis finds the Codex control socket even when the file watcher misses its creation.
  ([#6563](https://github.com/ovis-sh/ovis/pull/6563))
- Chat refreshes the command list when a pane switches sessions during a move, even before
  the next roster check. A replacement terminal no longer shows the previous conversation.
  ([#6565](https://github.com/ovis-sh/ovis/pull/6565))
- The desktop app no longer updates or restarts a running herdr-core. Each hc it bundles goes whole
  (with Windows' ConPTY files) into a folder of its own in its data folder, and `hc-current` names
  the one its next start of a core runs. No folder a core or a start may run from is moved, changed
  or deleted; the copy from before (`bin/herdr-core`) is left as it is. A core that keeps running
  keeps its hc until it stops, and Settings > Runtime says when a newer engine waits for it.
  ([#6350](https://github.com/ovis-sh/ovis/pull/6350))
- The app records its session in `hc-session` only once its core has started at the address its
  removal will look at, before and after the start, so a launch that fails, reaches a core through
  `HC_SOCKET` or hc's config, or runs under another runtime folder no longer points the app's
  removal at another core. The record also names the address that core listened at, and removal
  stops a core only there: a record without one, or a core of the same name at another address, is
  left running. The uninstallers run the hc `hc-current` names.
  ([#6350](https://github.com/ovis-sh/ovis/pull/6350))
- An Ovis 0.5.15 or older app (a phone app or app.ovis.sh tab not yet updated) opening this PC
  now shows its SSH PC that waits on a Tailscale approval as reconnecting, with Tailscale's link to
  approve it, instead of "needs web access setup" and a setup button that cannot help.
  ([#5739](https://github.com/ovis-sh/ovis/pull/5739))
- An OmO background command or monitor that OmO writes no end notice for no longer stays running in the
  background tasks list, where OmO's own list of what it still runs names it: Ovis now also reads that list,
  and a job it identified there ends once a later complete list leaves it out. One whose result OmO never told
  is listed as ended, not as done, and a late notice for a reused job id no longer ends the newer job of that
  id. An OmO that writes no complete list (older engines omit its items) still leaves such a job running. (by @Yoonwoo-Ha)
  ([#6815](https://github.com/ovis-sh/ovis/pull/6815))
- Chat shows the Yes and No choices for a pi permission dialog when OmO displays both usage
  and team information below it.
  ([#6570](https://github.com/ovis-sh/ovis/pull/6570) by @lvuping)
  ([#6660](https://github.com/ovis-sh/ovis/pull/6660))
- A second Ovis server no longer serves a herdr-core another Ovis already serves (each on its own
  state folder), which sent approval cards to one of them only and every push alert twice. It
  stops at startup, before it reaches the core, and names the Ovis that serves it and where to open
  it. The first one holds the core for as long as it runs, so a server that was killed lets the
  next one start at once. Both Ovis servers on a PC need this version: an older one does not take
  the lock and still starts beside a newer one.
  ([#6347](https://github.com/ovis-sh/ovis/pull/6347))
- OpenCode file mentions show your original prompt in Earlier sessions and, on OpenCode 1.x, in Chat.
  ([#6683](https://github.com/ovis-sh/ovis/pull/6683))
- When OpenCode sessions share a title on herdr-core, Chat can show the last session the pane
  reported. A warning explains that the terminal may now show a different session.
  ([#6604](https://github.com/ovis-sh/ovis/pull/6604))
- Folder search in the command palette finds names with equivalent Unicode spellings in the directory listing, pins and recent folders.
  ([#6679](https://github.com/ovis-sh/ovis/pull/6679))
- On a slow phone, closing a diff no longer closes the next Files sheet you open: when the
  browser takes a while to step back from the closed diff, the app still recognises that step
  as its own instead of treating it as your Back.
  ([#6000](https://github.com/ovis-sh/ovis/pull/6000))
- Chat follows Pi's selected branch after `/tree`, even before another reply is written.
  Reinstall the Ovis Pi integration and restart Pi to enable live branch tracking.
  ([#6575](https://github.com/ovis-sh/ovis/pull/6575))
- Fullscreen pi and its gentle-shell launcher on herdr-core now scroll three rows per full mouse
  wheel step at the default speed. A swipe moves one row per row of finger travel.
  ([#6543](https://github.com/ovis-sh/ovis/pull/6543))
- Switching apps to check a PC's pairing request keeps the same fingerprint on your phone.
  Leaving the pairing page while it waits for approval cancels that request.
  ([#6609](https://github.com/ovis-sh/ovis/pull/6609))
- Going back before the pairing fingerprint appears on your phone now clears the approval
  request on your PC.
  ([#6720](https://github.com/ovis-sh/ovis/pull/6720))
- Add PC keeps an unfinished code when you go back to My PCs. Paste pairing link opens
  on the first tap during a code lookup. Editing a link or switching methods stops a
  delayed network check from opening the previous link or QR code.
  ([#6723](https://github.com/ovis-sh/ovis/pull/6723))
- On Linux, the pending approvals list keeps refreshing if the socket table briefly
  omits the browser connection.
  ([#6723](https://github.com/ovis-sh/ovis/pull/6723))
- With an account service that says why a sign-in ended, a desktop whose device was removed from the account now reads the account's other PCs as Removed instead of On, stops trying its account key and offers sign-in again. A PC still paired by code keeps working. This needs the account service update that reports the removal; until then the desktop says its sign-in ended, as before.
  ([#5727](https://github.com/ovis-sh/ovis/pull/5727))
- Settings → Runtime can preview another import from herdr once every terminal from the previous import has ended.
  ([#6675](https://github.com/ovis-sh/ovis/pull/6675))
- Settings > Runtime now marks as Default the runtime Ovis picks by itself on this PC (herdr TUI on
  Windows, and wherever herdr is installed) instead of always herdr-core.
  ([#6271](https://github.com/ovis-sh/ovis/pull/6271))
- Moving everything to herdr-core no longer rolls back the whole move when an agent reads transiently busy for a moment
  right before Ovis ends it: the pane gets a brief settle window (up to ~2.5 s) before aborting. When a pane still reads
  busy, or another check that names one stops the move, the move journal records which pane and which check it was.
  ([#6718](https://github.com/ovis-sh/ovis/pull/6718))
- After a move to herdr-core and a switch back to herdr, Ovis no longer offers a move that would
  build a second copy beside the terminals an earlier move left running on herdr-core, nor one while
  herdr-core cannot be checked. Settings > Runtime lists what is left and, after a confirm that names
  each one, ends the shells this PC's own moves left where only the shell is in front; anything with
  a program or agent in front, and anything another Ovis left, is only listed, for you to end on
  herdr-core.
  ([#6279](https://github.com/ovis-sh/ovis/pull/6279))
- A write the agent host may already have run is never reported as safe to send again. `@ovis/sdk`
  reports `delivery_unknown`, or an unavailable reply marked `prior_effect`, as `outcome_unknown` and
  not retryable, so `ovis sdk` and `ovis mcp` tell the caller to read the thread first. The host now
  marks a write the agent host failed after taking it, and a write whose link failed mid-call, that way.
  ([#6495](https://github.com/ovis-sh/ovis/pull/6495))
- A sibling state folder whose relay identity file cannot be read or parsed (or when this folder's
  own relay identity file cannot be read or parsed) is no longer treated as the same install: it is
  neither repaired, migrated, nor merged, and paired devices and Tailscale sign-ins stay out with
  guidance until the identity file is restored or the unrelated folder is removed.
  ([#6844](https://github.com/ovis-sh/ovis/pull/6844))
- The sidebar resize handle no longer reports a width above its maximum to screen readers when
  the window is an odd number of pixels wide.
  ([#6807](https://github.com/ovis-sh/ovis/pull/6807))
- Sidebar agent rows (both Agents and Agents under workspaces), two-line workspace subtitles, and
  sidebar filtering now sync with TabStrip's learned first-message titles (`autoTabNames`) and
  single-pane custom tab renames when an agent does not report a conversation title of its own.
  ([#6682](https://github.com/ovis-sh/ovis/pull/6682))
- Ovis now trusts a PC's bridge registration only when no other account on that PC could have changed it: not the file,
  not any folder above it, not through a link, a shared group or an access list. If anything is off, Ovis tells you
  which path to fix and connects to nothing. On Windows, an access list Ovis can't read counts as unsafe too.
  ([#6484](https://github.com/ovis-sh/ovis/pull/6484))
- Ovis no longer forgets that a PC has used the encrypted connection when two Ovis windows save at the same moment.
  ([#6484](https://github.com/ovis-sh/ovis/pull/6484))
- Connecting to a PC over SSH can no longer hand that PC's access key to another program on your
  computer that grabbed the connection's port first (most likely on Windows). Everything Ovis sends
  to the PC's bridge now travels in an encrypted connection that only that bridge can open, and Ovis
  tells you when another program answered instead. A bridge Ovis can update is updated before it
  connects; Ovis never stops a program on that PC unless it is sure it is the old bridge. A PC whose
  bridge is too old for this, and that Ovis can't update, still connects as before and shows a short
  note asking you to update Ovis there. Once a bridge on a PC has used the encrypted connection, Ovis
  won't connect to that bridge any other way.
  ([#6353](https://github.com/ovis-sh/ovis/pull/6353))
- On Linux and macOS, Ovis checks its state folder before it writes anything there at startup,
  whichever runtime it serves: a folder that is a link (however it is spelled, a trailing slash
  included), belongs to another account, or is held by another Ovis serving herdr-core now stops
  Ovis with nothing written, and so does a state path with a `.` or `..` in it, which could name
  one folder to the check and another to the files written. Before, telemetry could write its file
  through a linked folder, or into a folder another Ovis held, before the server refused it. A
  server serving herdr and one serving herdr-core no longer share a state folder, whichever starts
  first; servers serving herdr still share one.
  ([#6288](https://github.com/ovis-sh/ovis/pull/6288))
- SSH and machine bridges, the machine profile and the fleet preview no longer write into a state
  folder that is a link, belongs to another account, or another Ovis serving herdr-core holds; a
  server also leaves the install's other state folder alone when it is such a folder, and says why.
  ([#6423](https://github.com/ovis-sh/ovis/pull/6423))
- A table cell's `<br>` (also `<br/>`, `<br />`) breaks the line in Chat, as on GitHub, instead of showing
  as text; bold, links and other marks around it stay. A code span, math and an escaped `\<br>` keep it as
  written, and a file's Preview draws its tables as before. Copying the table as Markdown writes the break
  back as `<br>`; as CSV it stays a line inside the cell.
  ([#6674](https://github.com/ovis-sh/ovis/pull/6674))
- Copying a Markdown table as CSV or Markdown preserves the displayed text of local file links.
  ([#6676](https://github.com/ovis-sh/ovis/pull/6676))
- After herdr restarts, Ovis checks whether the new server supports direct terminal attachment
  before deciding how to send input.
  ([#6542](https://github.com/ovis-sh/ovis/pull/6542))
- Text after a symbol drawn from a fallback font, such as Claude Code's `⎿`, stays in its
  terminal columns in panes drawn with DOM rows; it used to slide right until the next styled
  word, leaving the space before a bold number too narrow.
  ([#6668](https://github.com/ovis-sh/ovis/pull/6668))
- Reopening a busy herdr-core terminal now restores the whole screen, including parts of a
  prompt or status bar that the program has not redrawn recently.
  ([#6567](https://github.com/ovis-sh/ovis/pull/6567))
- Korean (and other input method) text no longer changes look one syllable late in the GPU (WebGL2)
  terminal: a committed syllable waiting for its echo is drawn by the terminal's own renderer, so the
  echo replaces it without a visible change, and a TUI's own cursor no longer shows as a thin bar
  beside it.
  ([#6578](https://github.com/ovis-sh/ovis/pull/6578))
- In the terminal, the first Korean syllable typed over a dim prompt such as Codex's no longer
  appears faint and then brightens when the program echoes it.
  ([#6788](https://github.com/ovis-sh/ovis/pull/6788))
- Korean syllables no longer vanish on a slow connection: a syllable you commit in the terminal
  stays drawn until the program echoes it, for up to 2.5 seconds. Text a program never prints
  is still let go, and nothing is drawn at a password prompt. Scrolling back on a phone no longer
  leaves the syllable drawn over the history.
  ([#5964](https://github.com/ovis-sh/ovis/pull/5964))
- When a terminal holds keys while taking back an idle pane or resuming a provisional connection,
  Ovis now records `resume_held` and `resume_released` connection trace events (with wait duration,
  held key count and outcome) and shows a subtle holding status banner once keys have waited past
  250 ms instead of stalling silently.
  ([#6855](https://github.com/ovis-sh/ovis/pull/6855))
- Returning focus to the Ovis window now refreshes the idle-release timer, and an active pane is no
  longer idle-released before the server confirms read-only watch support.
  ([#6855](https://github.com/ovis-sh/ovis/pull/6855))
- Typing in the terminal with predictive echo off no longer schedules an extra empty redraw before
  the server's echo arrives, removing a one-frame (~16 ms) typing latency regression and an extra
  WebGL2 draw pass per key.
  ([#6587](https://github.com/ovis-sh/ovis/pull/6587))
- Web links in wrapped terminal output stay clickable on the right row when the start of the line
  has scrolled away or is too far back to read.
  ([#6684](https://github.com/ovis-sh/ovis/pull/6684))
- `ovis tui` no longer enters a `CSI I` / `DECSET 1004h` focus-report loop on focused Ghostty and
  foot terminals, which locked panes in `Painting` and caused high CPU/GPU usage.
  ([#6847](https://github.com/ovis-sh/ovis/pull/6847))
- In the terminal screen, the navigate mode bar shows the workspace keys from your `[keys]`
  config instead of always showing the arrow keys.
  ([#6338](https://github.com/ovis-sh/ovis/pull/6338))
- In the terminal screen, a navigate-mode key written twice in a way that arrives as one key
  (`shift+meta+'` and `alt+"`, since herdr reads `meta` as Alt) now shows a note that the
  second one is taken, as other actions already do, instead of vanishing from the key help
  without a word.
  ([#6247](https://github.com/ovis-sh/ovis/pull/6247))
- Ovis now uses the full-color navy sheep icon consistently across the README, web favicons, PWA
  and in-app marks, and Windows/Linux desktop app and window icons, while keeping system tray icons
  and the Android notification badge monochrome.
  ([#6801](https://github.com/ovis-sh/ovis/pull/6801))
- A held first message for an unverified remote Codex launch no longer offers Send now when the
  starting page leaves or the target changes. Edit and Discard remain available. (by @lvuping)
  ([#6811](https://github.com/ovis-sh/ovis/pull/6811))
- The usage popover opened while the page is still loading stays open: a terminal that finishes
  loading its font no longer takes the keyboard from a control you pressed meanwhile.
  ([#6030](https://github.com/ovis-sh/ovis/pull/6030))
- Abort mid-handshake FAP sockets immediately on unmount without probing or caching `not_offered`,
  preserve composer drafts when message sends fail, reuse `useAddressBar` for `popstate` handling,
  and keep cold replay of historical thread failures silent without browser notifications or alerts.
  ([#6482](https://github.com/ovis-sh/ovis/pull/6482))
- On Windows PCs running `herdr-core`, installing the Pi integration
  (`bun scripts/install-pi-integration.ts`) now enables native Chat transcripts, model and thinking
  level switching, extension slash commands, and `pi-ask` question cards in `pi` panes instead of
  falling back to the terminal.
  (by @kyop21)
  ([#6740](https://github.com/ovis-sh/ovis/pull/6740))
- On Windows, direct-mode SSH port forwards using Windows' own `ssh.exe` now write stderr to a private temporary file
  (with `LogLevel=ERROR` and without `-v` so the file stays bounded) instead of a Bun pipe, detect bind failures even
  when `ssh.exe` hangs without exiting, cleanly stop the lingering process, and retry up to 3 times on a fresh local
  port before failing.
  ([#6854](https://github.com/ovis-sh/ovis/pull/6854))
- On Windows, starting Ovis no longer waits on WMI: the start, its supervisor and the server read each process's
  start time straight from Windows instead of running a PowerShell query for it, which on a busy PC could take
  10 seconds each and made the start give up with "server did not answer".
  ([#6534](https://github.com/ovis-sh/ovis/pull/6534))
- The app and SDK refuse new tabs in workspaces managed by the Herdr app. A split that
  cannot save its layout reports a conflict instead of a missing pane.
  ([#6574](https://github.com/ovis-sh/ovis/pull/6574))

### Maintenance
- Removed unused dev, media-capture, trial-join, agent-matrix, and one-off QA/benchmark scripts,
  the weekly OMP 19.4 legacy-scraping workflow, orphaned app icon/splash PNGs, and dead legacy
  test fixtures.
  ([#5759](https://github.com/ovis-sh/ovis/pull/5759))
- The terminal screen's key help now settles two bindings that arrive as one key (`shift+2` and
  `@`) the same way the input matching does, and says which binding keeps the key.
  ([#6338](https://github.com/ovis-sh/ovis/pull/6338))

## [0.5.16] - 2026-12-09

### Added
- Stream live replies from ACP, the Codex app server, and OpenCode into chat as they arrive. If live updates are missed or unavailable, chat catches up from the conversation snapshot.
  ([#5464](https://github.com/ovis-sh/ovis/pull/5464))
- The Agents list picks several agents with Cmd-click (Ctrl-click off a Mac) and Shift-click, or
  Cmd/Ctrl+Enter and Shift+Enter on a focused row, and a right-click on a picked row closes them
  together after one question that says how many are still working or waiting and which workspaces
  close with them. Esc drops the pick, and with a pick the Close pane shortcut closes the picked agents.
  ([#5551](https://github.com/ovis-sh/ovis/pull/5551) by @fivetaku)
- **Ovis Nightly for Android updates itself:** when it opens, it checks the android-nightly
  prerelease, downloads a newer Nightly and offers to install it in one tap. **Settings → About →
  Get beta updates** (Nightly only, on by default) turns that check off. The store app is unchanged.
  ([#5549](https://github.com/ovis-sh/ovis/pull/5549))
- A device you already trust can approve a new device's pairing from wherever it is: pick the number
  the new device shows. It's optional; signing in to your account still needs no approval.
  ([#5689](https://github.com/ovis-sh/ovis/pull/5689))
- The number of agents waiting for you now shows in the browser tab's title, as "(2) name · Ovis", and on the
  installed app's icon where the browser supports a badge, so a tab that is not in front still says so.
  ([#5356](https://github.com/ovis-sh/ovis/pull/5356))
- Chat mode now summarizes files modified in each turn as a collapsible one-line bar with status
  badges (`M`, `A`, `D`), compact diff stats, and click-to-open file links.
  ([#5358](https://github.com/ovis-sh/ovis/pull/5358))
- Markdown messages now render GitHub and GitLab PR, issue, and commit URLs as compact chips with
  host icons (preserving raw URLs on copy), support GitHub alert callouts (`[!NOTE]` through
  `[!CAUTION]`), add a per-block line-wrap toggle and title/line-count header on code blocks, and
  offer one-click Markdown and CSV copy buttons on tables.
  ([#5358](https://github.com/ovis-sh/ovis/pull/5358))
- Chat minimap dots now show a hover/focus turn preview popover.
  ([#5358](https://github.com/ovis-sh/ovis/pull/5358))
- New chat content fades in softly as it arrives: each block of a reply while it streams, and an
  answer, background task result, notice or teammate message that lands whole on an open chat.
  Nothing moves or changes size, what you have already read never fades again, and there is no
  fade under reduced motion.
  ([#5477](https://github.com/ovis-sh/ovis/pull/5477))
- Preview images attached to a draft and switch between them in a thumbnail strip before sending.
  ([#5462](https://github.com/ovis-sh/ovis/pull/5462))
- **Attach long pastes** in **Settings → Chat → Composer** attaches long clipboard text as a file, and **Paste as text** puts the text back in the message box.
  ([#5462](https://github.com/ovis-sh/ovis/pull/5462))
- Opt-in `OVIS_FRAME_ANCESTORS` server setting to allow embedding Ovis inside trusted `https://`
  origins (such as a self-hosted dashboard on the same tailnet or LAN) while keeping
  `frame-ancestors 'none'` by default.
  ([#5403](https://github.com/ovis-sh/ovis/pull/5403))
- Settings → PCs & devices opens on a connection map, above the list: this PC at the center and its
  paired devices and other PCs around it, each PC and device in the state its row shows. A node can be dragged, and picking one marks
  its row in the list and brings it into view. Open map shows the map over the whole app.
  The map is always there and keeps its place while the devices load, so the list under it does not move.
  With no device paired
  and no other PC yet it shows this PC alone and says so in the list's own words, on a fresh
  install too, where the list says it of this device in a row of its own.
  ([#5448](https://github.com/ovis-sh/ovis/pull/5448))
- **Settings → About → Get beta updates** in beta builds of the desktop app (Mac and Linux): turn the
  beta builds on or off from the app, and it checks at once. Turning it off keeps the version you have
  until the next stable release. A stable build does not show it: install a beta build from the
  desktop-beta release to get the betas.
  ([#5537](https://github.com/ovis-sh/ovis/pull/5537))
- Copy this device's response timings from Settings → About or the app's crash details to include
  them in a bug report. The timings stay on this device unless you share them.
  ([#5371](https://github.com/ovis-sh/ovis/pull/5371))
- Hide test files in Changes and mark files as Viewed from the list or the diff viewer. Viewed marks clear when the diff changes.
  ([#5463](https://github.com/ovis-sh/ovis/pull/5463))
- Native iOS (`UIPasteboard`) and Android (`ClipboardManager`) clipboard bridge (`OvisClipboard`)
  so copying, pasting text or images, and OSC 52 writes work reliably across origins without
  WebView gesture-timeout limits.
  ([#5561](https://github.com/ovis-sh/ovis/pull/5561))
- Browser-style draggable start/end selection handles with edge auto-scroll for mobile terminal
  touch selections, plus a frozen **Select text** overlay that enables native phone browser text
  selection (OS handles, loupe, and Copy/Share callout menu).
  ([#5561](https://github.com/ovis-sh/ovis/pull/5561))
- Stream live assistant text and thinking tokens over WebSocket (`conversation-delta`) for **Pi**,
  **OmP**, and **OmO** through their launch extensions and the sealed `ApprovalHub` socket, without
  waiting for a message to finish writing to disk. Multi-step turns with tool calls hand off cleanly
  to the transcript snapshot without duplicate text, and subagent/worker sessions remain isolated
  from the main pane.
  ([#5547](https://github.com/ovis-sh/ovis/pull/5547))
- Self-hosted Bun relays now accept opt-in `--trusted-proxy` (`RELAY_TRUSTED_PROXY`) to extract real
  client IPs behind reverse proxies such as Caddy/nginx (walking `X-Forwarded-For` right-to-left
  while staying fail-closed by default) and `--public-origin` (`RELAY_PUBLIC_ORIGIN`) to reject
  mismatched `Host` headers on WebSocket endpoints with `421 Misdirected Request`.
  ([#5388](https://github.com/ovis-sh/ovis/pull/5388))
- Pairing QR offers now embed ranked direct carrier hints (Tailscale first, then private RFC 1918
  LAN, excluding link-local `169.254.*`) and can be minted while the relay is offline as long as a
  direct carrier is listening; direct carriers accept six-digit code pairing while keeping codeless
  SAS digit comparison relay-only.
  ([#5366](https://github.com/ovis-sh/ovis/pull/5366))
- PCs with direct connections enabled advertise `_ovis._tcp.local.` over LAN mDNS so other Ovis PCs
  on the same local network can rediscover a peer whose IP address changed.
  ([#5366](https://github.com/ovis-sh/ovis/pull/5366))
- Self-hosted Bun relays now enforce outbound backpressure and queued-byte budgets (`256 KiB` per
  socket, `64 MiB` total, `8 MiB` per address, closing stalled peers with `1013`) and support
  optional per-PC monthly byte metering (`--max-bytes-per-pc`, `--meter-state`, `?channel=control`
  control bucket, and close code `4430`).
  ([#5366](https://github.com/ovis-sh/ovis/pull/5366))
- Added an in-process network simulation regression suite (`relay/netsim.ts`, `relay/netsim.test.ts`)
  covering LAN, good 5G, lossy 4G, silent blackhole handoff and CGNAT relay-only profiles.
  ([#5366](https://github.com/ovis-sh/ovis/pull/5366))
- Reopen recently closed file, diff, and web panels from the command palette or the Files header.
  There is no default shortcut; you can assign one in Settings.
  ([#5461](https://github.com/ovis-sh/ovis/pull/5461))
- app.ovis.sh asks the browser to keep what Ovis saved there. When a browser clears that storage
  but keeps its cookies (an iPhone Safari tab after a week away), Connect a PC says so: your PCs and
  sessions are untouched, so sign in or pair again, instead of greeting the phone as a new device.
  ([#5367](https://github.com/ovis-sh/ovis/pull/5367))
- A sort button at the head of the Agents list opens the choices of Settings → Agents order, plus
  Name, and runs Name (A to Z or Z to A) and Activity (newest or oldest change first) either way.
  ([#5553](https://github.com/ovis-sh/ovis/pull/5553) by @fivetaku)
- Sort workspaces by name, in a PC's menu and the command palette, rewrites herdr's own workspace
  order once, so herdr's sidebar shows it too; pinned workspaces stay on top and a repository's
  worktrees stay under it.
  ([#5553](https://github.com/ovis-sh/ovis/pull/5553) by @fivetaku)
- An agent whose last turn ended in an error (an API error, a usage limit, a crash its own records
  name) now shows a red warning triangle on its sidebar row, its workspace's row and its tab, and
  reads Failed in the command palette, until it works again. It stays above the Agents list's "+N
  ready" line. Before, it looked like an agent that was simply ready. Claude Code, Codex, OmO, GJC
  and Letta report it; other agents do not record a failure and show as before.
  ([#5340](https://github.com/ovis-sh/ovis/pull/5340))
- The optional daily usage counts now support how a PC was opened: by account key, saved pairing,
  saved pairing after the key was refused, or a new pairing, with no extra identifiers.
  ([#5584](https://github.com/ovis-sh/ovis/pull/5584))
- Added per-device **Working indicator** presets under **Settings → Appearance → More → Chat**
  (`workingStyle` stored in `ovis:working-style`): **Wool** (default solid cloud-like billowing
  fleece puff), **Spark** (turning 10-ray sunburst), **Minimal** (the text alone, nothing moving),
  and **Dot** (the blinking dot of before), with a live inline preview and stepped motion that
  disables cleanly under `prefers-reduced-motion: reduce`. Every preset keeps the live counts.
  ([#5481](https://github.com/ovis-sh/ovis/pull/5481))

### Changed
- Reduce rendering work when scrolling chat, typing in the composer, and updating agent status. Hidden panes and sidebar indicators pause their animations, and common overlays start loading on hover or focus.
  ([#5458](https://github.com/ovis-sh/ovis/pull/5458))
- A device that joined through your account can do on a PC everything a device paired by QR or code
  can do there, such as reaching that PC's SSH machines.
  ([#5689](https://github.com/ovis-sh/ovis/pull/5689))
- Any device of your account can remove another one, older or newer.
  ([#5689](https://github.com/ovis-sh/ovis/pull/5689))
- Your account's key now opens your account's PCs first in the sidebar, even when this device also has a pairing with
  them; that pairing opens a PC that does not take your account's key (an older Ovis). A pairing on this device that
  never finished no longer stops your account from opening its PC. A PC's own page still opens at once by a finished
  pairing, and tries your account's key once when the PC turns that pairing down.
  ([#5583](https://github.com/ovis-sh/ovis/pull/5583))
- A device signed in to your account opens a PC new in the account right away: no 24-hour wait and no
  **Ask to join** press. The PC's own copy of the account's device list is the only check.
  ([#5689](https://github.com/ovis-sh/ovis/pull/5689))
- A PC signed in to an account asks the account service less than half as often while nothing in
  the account changes: it reads the account's device list again only when the service says it
  changed, and at least once an hour.
  ([#5473](https://github.com/ovis-sh/ovis/pull/5473))
- The Agents list's state groups and named groups now keep every row where it stands while the
  pointer or a finger is on the list, as the plain list already did: a row whose state changes
  shows its new mark at once and moves to its new place when the pointer leaves.
  ([#5363](https://github.com/ovis-sh/ovis/pull/5363))
- An agent whose turn failed counts among the agents waiting for you, in that number and in the "waiting for
  you" button, which now leads to it too.
  ([#5356](https://github.com/ovis-sh/ovis/pull/5356))
- Background task status is now unified in the composer's background tasks pill (`data-state` distinguishes `working`, `blocked`, quiet `background`, and `idle`) instead of repeating a blocking `"Waiting for background tasks…"` row above the composer. A chat with no composer under it (a pane you only watch) keeps that row, since no pill is there to say the turn goes on.
  ([#5476](https://github.com/ovis-sh/ovis/pull/5476))
- Work blocks stay folded when `Collapse work` is enabled even while waiting on user approval, since the docked approval card above the composer already surfaces the prompt.
  ([#5476](https://github.com/ovis-sh/ovis/pull/5476))
- Completed background task result sections visually recede (`is-settled`) once all tasks succeed and remain collapsed, restoring full contrast on hover, focus, or expansion.
  ([#5476](https://github.com/ovis-sh/ovis/pull/5476))
- Removed inner horizontal divider borders inside the chat composer (`.composer-status` and
  control rows) and softened chat Markdown dividers (removed editorial `##` heading underlines,
  centered subtle `<hr>` rules, and replaced four-sided table cell borders with bottom rules).
  ([#5472](https://github.com/ovis-sh/ovis/pull/5472))
- Folded chat work blocks now surface tool-returned images in an inline media strip below the
  header instead of cramped inline header thumbnails, and user/work multi-image galleries arrange
  into responsive `1` / `2` / `3` / `many` grids with bounded inline Markdown image heights.
  ([#5474](https://github.com/ovis-sh/ovis/pull/5474))
- Multi-image chat and composer lightbox views now show the bottom thumbnail filmstrip by default
  over a blurred backdrop that closes cleanly when clicking outside the image.
  ([#5474](https://github.com/ovis-sh/ovis/pull/5474))
- Show elapsed time while chat and background work are running without announcing every tick.
  ([#5467](https://github.com/ovis-sh/ovis/pull/5467))
- Pause chat and background-work animations when they are off screen or the page is hidden.
  ([#5467](https://github.com/ovis-sh/ovis/pull/5467))
- Chat mode starts live work blocks folded to one quiet, borderless line showing the active tool
  step and elapsed time (with `Collapse work` on by default), expanding into a lightweight vertical
  timeline rail with unified command/output console cards and structured diff cards on click.
  ([#5358](https://github.com/ovis-sh/ovis/pull/5358))
- Assistant turns, user bubbles, approval cards, and the composer toolbar adopt a cleaner visual
  hierarchy, and the composer's background-tasks chip now pulses while tasks are running (with the
  waiting-for-background-tasks footer line clickable to open the tasks drawer).
  ([#5358](https://github.com/ovis-sh/ovis/pull/5358))
- Restyle completed chat work as compact rows with outcome previews, command exit codes, and
  batch summaries.
  ([#5466](https://github.com/ovis-sh/ovis/pull/5466))
- A herdr-core terminal's output reaches the browser in a few large frames instead of thousands of
  small ones: output that follows within 8 ms goes out together, while typing echo still goes out
  at once. `seq 1 200000` shows its last line in about 0.2 s instead of 1.2 s on a desktop, and in
  about 0.8 s instead of 5 s or more on a slow phone through the relay, where such bursts no longer
  end the terminal with a Reconnect button.
  ([#5281](https://github.com/ovis-sh/ovis/pull/5281))
- The desktop app takes a new release in stages: a quarter of installs get it first and every install a
  day later, so a bad release can be paused before it reaches everyone. Settings → About says when a
  newer version is still on its way to this PC.
  ([#5365](https://github.com/ovis-sh/ovis/pull/5365))
- Dictation takes now run for up to 10 minutes (up from 2 minutes), stopping automatically before
  reaching the 10 MiB audio upload cap.
  ([#5400](https://github.com/ovis-sh/ovis/pull/5400))
- Direct connection is on by default again: the iPhone and Android apps connect straight to a PC
  they reach on the same Wi-Fi or over Tailscale instead of going through the relay. A PC whose
  owner turned the switch off keeps it off (Settings → PCs & devices → More settings → Devices and
  access). Only devices paired with the PC sign in there, and a new phone pairs there only with the
  one-use code of the PC's QR code, with the same end-to-end encryption as over the relay.
  ([#5509](https://github.com/ovis-sh/ovis/pull/5509))
- A device signed in to your account again (a reinstall, a beta, cleared app data) no longer piles up as
  rows of the same name on a PC's **PCs & devices** list: its older sign-ins fold under the newest row,
  and **Remove older sign-ins** removes them from your account in one press.
  ([#5519](https://github.com/ovis-sh/ovis/pull/5519))
- On the foldable iPhone, the header controls move into the status bar's band. The open display
  puts them in the side column in landscape and in the top band in portrait, where the title row
  goes because the tab row says the same. The closed cover display puts the menu at the head of the
  tab row and search, Chat and Terminal and More in its side column. The connection shows as its dot
  alone there. The top band of the open display needs an iOS app built from this release; Safari and
  a home-screen app use the side column only. No other device changes.
  ([#4271](https://github.com/ovis-sh/ovis/pull/4271) by @hrudek)
- The key bar's Paste pastes straight into the terminal when typing goes to it directly, instead of
  only asking to open the input line first, bracketed when the program asked for it. With the input
  line open it still pastes there.
  ([#5273](https://github.com/devswha/ovis/pull/5273) by @fivetaku)
  ([#5273](https://github.com/ovis-sh/ovis/pull/5273) by @fivetaku)
- The app starts with about 1 MB less JavaScript: a page fetches only the dictionary of the language
  it shows, before its first frame, and another one when the language is changed in Settings.
  ([#5308](https://github.com/ovis-sh/ovis/pull/5308))
- On Linux, closing the last desktop window quits Ovis and stops its local server. Running
  terminals and agents stay alive and are available when you reopen Ovis.
  ([#5475](https://github.com/ovis-sh/ovis/pull/5475))
- Long clipboard text now attaches as a file by default. Turn **Attach long pastes** off in **Settings → Chat → Composer** to paste long text inline; a device that already turned it off keeps it off.
  ([#5480](https://github.com/ovis-sh/ovis/pull/5480))
- Mobile terminal history scrolling now uses browser-native compositor scrolling on touch devices
  for smooth native momentum flinging while keeping long-press text selection and mid-fling
  jump-to-bottom taps responsive.
  ([#5418](https://github.com/ovis-sh/ovis/pull/5418))
- The "A new device signed in" card, and a PC's own prompt for a new account sign-in, show only on
  the desktop app and in a desktop browser. The iOS and Android apps and a phone-size browser no
  longer show them, so their one-tap "Not me" cannot be pressed by accident there. The new device
  still appears under My devices in Settings, where those apps remove it.
  ([#5296](https://github.com/ovis-sh/ovis/pull/5296))
- Settings → PCs & devices' connection map now separates Direct (Tailscale and Same Wi-Fi), Relay
  and SSH connections visually: relay links route through a shared 1-hop relay gateway hub, SSH
  links draw a double-rail tunnel, and live connections show transport-specific packet flow while
  the page is visible and reduced motion is off. Decorative orbit guide rings, the dot grid and
  edges to offline nodes are removed so only active paths stand out.
  ([#5713](https://github.com/ovis-sh/ovis/pull/5713))
- A PC in the sidebar that does not answer, with Check again under it, now also says when Ovis tries
  it again on its own ("Trying again in 40 s"), so there is no need to press it only to wait.
  ([#5368](https://github.com/ovis-sh/ovis/pull/5368))
- Chat Markdown rendering, syntax highlighting, and streaming updates are faster: completed
  Markdown blocks and short code highlights are served from bounded immutable caches, unchanged
  conversation turns preserve memoized references across polls, elapsed timers isolate their
  per-second ticks, and inline Markdown avoids subscribing to unrelated setting changes.
  ([#5322](https://github.com/ovis-sh/ovis/pull/5322))
- Initial page load is faster and lighter: heavy secondary surfaces (Settings, Diff viewer, File
  viewer/reader, Files browser, and Setup guide) now load on demand behind isolated error
  boundaries, startup health checks run in parallel, and roster updates compare structured records
  directly without JSON re-serialization.
  ([#5323](https://github.com/ovis-sh/ovis/pull/5323))
- Repository diff metadata lookups resolve the root first and parallelize branch/HEAD checks,
  file search deduplicates in-flight inventories with lazy search indexing and top-K ranking, and
  directory listings reuse a shared locale collator.
  ([#5325](https://github.com/ovis-sh/ovis/pull/5325))
- Server PTY framing, HTTP compression, and static asset serving are faster: responses of 64 KiB
  or larger compress asynchronously off the main event loop under bounded concurrency, output
  window accounting counts short chunks without JSON serialization, and frame/reply parsing
  removes quadratic re-scans and per-chunk allocations.
  ([#5324](https://github.com/ovis-sh/ovis/pull/5324))
- Terminal rendering and output processing are substantially faster: row DOM nodes recycle in place
  during full-screen and scroll-region scrolling, contrast and colour conversions use precomputed
  tables, Ghostty frames decode styles once per style ID, and unhooked CSI/plain-text streams
  fast-skip through the parser hooks and picture scanner.
  ([#5321](https://github.com/ovis-sh/ovis/pull/5321))
- A dropped connection that had been up for a while connects again at once instead of after a
  quarter second, in the browser and over the relay; one that keeps dropping still backs off.
  ([#5320](https://github.com/ovis-sh/ovis/pull/5320))
- Opening a PC now goes through the relay the PC is connected to, rather than whichever relay answers
  first, and gives up on a PC that is off after about 15 s instead of 30 s.
  ([#5572](https://github.com/ovis-sh/ovis/pull/5572))
- A terminal opened through the Ovis relay is back about 0.75 seconds sooner after its connection
  drops: the app tries again after a quarter second instead of a full second, as it already did on a
  direct connection, and only spreads its tries out further when several fail in a row.
  ([#5283](https://github.com/ovis-sh/ovis/pull/5283))
- The relay now says in its first frame whether the PC is connected to it, so checking a PC that is
  off ends within about 2 s instead of waiting 8 s on each relay. Older relays and apps work as before.
  ([#5567](https://github.com/ovis-sh/ovis/pull/5567))
- PC-to-PC relay sign-ins now race Tailscale and LAN direct carriers in parallel (two-lane, up to
  2 concurrent dials) and overlap with the relay after a 100 ms head start instead of waiting out
  blackholed LAN or direct budgets sequentially for up to 1.5 s.
  ([#5391](https://github.com/ovis-sh/ovis/pull/5391))
- A PC that is on both `relay.ovis.sh` and a regional relay (`relay-ap.ovis.sh`) is opened through
  whichever answers this device first: the app pings both at once and keeps the quicker one, before
  anything is sent to the PC, so from Korea typing echoes in about 12 ms instead of about 300 ms, and
  from far away the app stays on `relay.ovis.sh`. It races again when it reconnects, when it is shown
  or the network comes back, and moves an open connection only once nothing is under way.
  ([#5279](https://github.com/ovis-sh/ovis/pull/5279))
- Shortened the direct-carrier head start before opening the relay from 300 ms to 100 ms, and race
  direct and relay simultaneously (0 ms head start) for PCs where the relay won the previous open
  (resetting on direct win, direct probe success, `online` or OS wake).
  ([#5366](https://github.com/ovis-sh/ovis/pull/5366))
- PC relay links and relay clients now detect OS sleep/wake clock jumps and immediately drop
  half-open sockets to redial instead of waiting for keepalive timeouts or backoff delays.
  ([#5366](https://github.com/ovis-sh/ovis/pull/5366))
- Ovis now lives at [github.com/ovis-sh/ovis](https://github.com/ovis-sh/ovis). Old links still work.
  ([#5377](https://github.com/ovis-sh/ovis/pull/5377))
- The sidebar no longer links account PCs automatically. Choose **Add to this PC** on a reachable
  PC to link it. Existing links stay connected.
  ([#5581](https://github.com/ovis-sh/ovis/pull/5581))
- English names an agent's state with one word everywhere: Needs you, Working, Done, Ready and
  Background on the badges, the command palette's chips and the screen reader labels, where they read
  INPUT, RUN, DONE, READY and BG. The Agents list's Idle group is Ready, and its folded line reads
  "+N ready" instead of "+N resting". The translations already said one word each.
  ([#5341](https://github.com/ovis-sh/ovis/pull/5341))
- An agent's state is drawn with one mark everywhere: a tab now shows the sidebar's "?" for an agent
  that asks, its check for a finish you have not opened, and its breathing dot while the agent works
  (the tab turned a small ring before), and the alert at the top of the page shows the same "?" or
  check.
  ([#5336](https://github.com/ovis-sh/ovis/pull/5336))
- Korean, Japanese and Chinese now name an agent's state with one word everywhere: a working agent
  reads that language's word for "working" on its badge, its group heading, the count and in the
  chat, and a resting one reads its word for "ready" on its badge, its group heading and the folded
  "+N" line of the Agents list, where the Korean sidebar used three different words before.
  ([#5278](https://github.com/ovis-sh/ovis/pull/5278))
- A terminal keeps up with a flood of output on herdr-core: a 4 MB `cat` of Korean and emoji text is
  on screen in about a third of the time on a desktop and a little over half on a slow phone, as the
  app now draws a few frames a second while output pours in instead of every frame, and checks for a
  password prompt a few times a second instead of after every chunk. Typing still echoes at once.
  ([#5284](https://github.com/ovis-sh/ovis/pull/5284))
- Terminal output reaches the app compressed (zstd), on direct and relay connections alike, so a
  large burst arrives many times faster on a slow link. Typing echo is sent as before, and older
  apps and PCs keep working uncompressed.
  ([#5297](https://github.com/ovis-sh/ovis/pull/5297))

### Removed
- Removed new-device sign-in alerts, account device approvals, and strict mode controls from the
  app. You can still remove a device in Settings → Manage account → My devices.
  ([#5317](https://github.com/ovis-sh/ovis/pull/5317))
- PCs no longer keep requests from older apps to lift an account freeze.
  ([#5327](https://github.com/ovis-sh/ovis/pull/5327))
- A PC no longer asks for separate approval when your account lists a new device. Local pairing
  and revoking a device on the PC are still available.
  ([#5313](https://github.com/ovis-sh/ovis/pull/5313))
- The terminal commands `ovis recover` and `ovis confirm` have been removed. `ovis logout` still
  signs the PC out of its account.
  ([#5313](https://github.com/ovis-sh/ovis/pull/5313))
- Account devices no longer need a sign-in approval or an unlock on the PC. Local pairing still
  asks you to confirm the device key.
  ([#5327](https://github.com/ovis-sh/ovis/pull/5327))
- The sidebar's PC header no longer shows how many agents run on that PC.
  ([#5554](https://github.com/ovis-sh/ovis/pull/5554))
- Agent inbox mode, its sidebar and menu entries, and the phone "Start in the agent inbox on a
  phone" setting. Use the sidebar's Agents list instead.
  ([#5271](https://github.com/ovis-sh/ovis/pull/5271))

### Fixed
- Keep the newest lines in view while following a growing reply, without scrolling readers who moved away from the end.
  ([#5464](https://github.com/ovis-sh/ovis/pull/5464))
- A **Not me** no longer locks your own devices out of your PCs. A PC ignores blocks and freezes,
  ones it already holds included, so a device your account lists gets in again, a new sign-in
  included. To keep a device out, remove it in **Manage account → My devices** or revoke it on the PC.
  ([#5306](https://github.com/ovis-sh/ovis/pull/5306))
- Opening a PC through your Ovis account right after signing in on this device no longer jumps straight to pairing
  when that PC may not have read your sign-in yet: the page says so, counts down about a minute while the PC catches
  up, and tries again (on its own once per sign-in and PC).
  ([#5578](https://github.com/ovis-sh/ovis/pull/5578))
- A device your account let in is shown on every PC's **PCs & devices** list as last seen on the day
  any PC of the account last used it, instead of "last seen never" on a PC it never opened, even when
  no window on that PC is signed in to the account.
  ([#5513](https://github.com/ovis-sh/ovis/pull/5513))
- An account PC in the sidebar that does not open from your account now says why on its row (no account key on this
  sign-in, your account could not be read, not approved for this device, never checked in with your account, a PC new
  in your account). Rows kept from a failed read of your account no longer open by your account's key.
  ([#5575](https://github.com/ovis-sh/ovis/pull/5575))
- A device signed in to the account no longer asks a PC with a big list over and over for a live
  stream the PC refuses it: the PC now says to read its list instead, and the device does so at once.
  ([#5568](https://github.com/ovis-sh/ovis/pull/5568))
- A PC opened from your account in another PC's sidebar no longer stays on Connecting… on a slow
  network when it has many workspaces: when that PC stops streaming its list, the row reads the
  list every few seconds instead.
  ([#5566](https://github.com/ovis-sh/ovis/pull/5566))
- Two devices signing in to your account within a minute both get into a PC: the PC reads the account
  again for each new sign-in instead of refusing the second one.
  ([#5689](https://github.com/ovis-sh/ovis/pull/5689))
- A device listed in your account can open its PC without waiting for a new-device notice. If the
  device list is temporarily unavailable, the PC can use its saved list while its own account
  membership is confirmed.
  ([#5327](https://github.com/ovis-sh/ovis/pull/5327))
- A PC that was locked or holding a device in an older version lets that device in when its
  account lists it again. A device revoked on this PC still needs to be paired here again.
  ([#5327](https://github.com/ovis-sh/ovis/pull/5327))
- A device you just signed in on no longer dead-ends on "cannot take this device yet · Show a new
  QR code" when a PC of your account has not read its sign-in yet. The app says the PC may not have
  seen the sign-in, reads your account again and tries the account sign-in by itself for a few
  minutes. If the PC still has not added the device, the app says so, and **Try again** signs in
  with your account again, using this sign-in's key, without a QR code.
  ([#5671](https://github.com/ovis-sh/ovis/pull/5671))
- On a phone, an agent list (New workspace, a new worktree, a session's history) no longer shuts
  right after it opens when the tap that opened it also scrolled the dialog; it closes only once
  the dialog moves the picker away.
  ([#5674](https://github.com/ovis-sh/ovis/pull/5674))
- A message queued in an Agy chat while Agy works with background work running says what it waits for: Agy holds
  queued messages until it is ready, its background task is named, and Send now delivers it at once.
  ([#5657](https://github.com/ovis-sh/ovis/pull/5657))
- A Send now Agy did not show taking at once no longer reads as sent: Agy still works and drew no queued row of it,
  so the row stays, not sent again, and says that Agy sends it when it is ready if it queued it.
  ([#5657](https://github.com/ovis-sh/ovis/pull/5657))
- An Agy file creation or edit approval taller than the pane, its title pushed off the top (a phone-sized pane,
  a long diff), shows as an approval card again while the file's path still shows, and as one to answer in the
  terminal once that is cut off too. Before, Ovis showed nothing to answer.
  ([#5360](https://github.com/ovis-sh/ovis/pull/5360) by @Yoonwoo-Ha)
- An Agy approval or question asked while a background task runs shows as waiting for an answer again, and
  the chat reads the model again: Agy 1.5.24 appends `· N task(s) · /tasks` to its status row then.
  ([#5286](https://github.com/ovis-sh/ovis/pull/5286) by @Yoonwoo-Ha)
- An Agy question shows its own card from the first frame: while Agy reports the question before its dialog is
  drawn whole, Chat waits a moment for it instead of showing the generic keys card first. A question Chat cannot read
  whole still gets the generic card after that moment.
  ([#5656](https://github.com/ovis-sh/ovis/pull/5656))
- When a pane stops waiting for input, dismiss its stale browser notification and in-app droplet
  without clearing a new Done alert for the same pane. Starting another turn also clears the pane's
  previous Done notification.
  ([#5459](https://github.com/ovis-sh/ovis/pull/5459))
- A notification now says what happened in the language the app is shown in, on the phone app and in a
  browser, where it always read English ("waiting for your input", "work finished"): Korean, Japanese
  and Chinese now say "needs a reply" and "work done" in their own words. A device picks it up the next time the app opens.
  ([#5355](https://github.com/ovis-sh/ovis/pull/5355))
- Push notification translation now looks up only the table's own keys, so free-text alert bodies
  matching `Object.prototype` property names such as `constructor` or `__proto__` are kept as-is.
  ([#5402](https://github.com/ovis-sh/ovis/pull/5402))
- Changing the browser or OS language while Ovis is set to System language now updates the push
  notification language immediately without reopening the app.
  ([#5402](https://github.com/ovis-sh/ovis/pull/5402))
- Opening a new Ovis window no longer clears the installed app's icon badge set by another window
  before the new window receives its first connected roster snapshot.
  ([#5402](https://github.com/ovis-sh/ovis/pull/5402))
- A Claude approval shown in Chat as the pane opens no longer greys out its choices for a moment:
  opening the pane is no longer taken for a terminal resize.
  ([#5691](https://github.com/ovis-sh/ovis/pull/5691))
- Back from the PC the web app opened by itself now shows your PC list, instead of leaving that PC's
  page on screen at the list's address. Forward and reload show the page their address names.
  ([#5611](https://github.com/ovis-sh/ovis/pull/5611))
- Opening the web app's address again in the same tab no longer opens a PC by itself when that PC
  opens by your account; as with a PC paired on this device, only the tab's first visit does. Its row
  in the PC list still opens it.
  ([#5611](https://github.com/ovis-sh/ovis/pull/5611))
- Desktop beta builds now stamp the beta's own version into the client bundle and embedded server,
  so Settings → About, `/api/health`, the relay hello and telemetry name the beta instead of the
  stable release before it.
  ([#5404](https://github.com/ovis-sh/ovis/pull/5404))
- A built-in browser keeps its grant when its pane moves and the pane list arrives before the move event, so the
  browser no longer detaches after a layout change.
  ([#5276](https://github.com/ovis-sh/ovis/pull/5276) by @PHLIH)
- An agent's first call to your own browser no longer fails while you press Allow in it: the call tells
  the agent the browser is waiting for you, and the next call goes through once you allowed Ovis. The
  right panel and the Browser tool setting name your browser while agents use it, not the built-in one.
  ([#5270](https://github.com/ovis-sh/ovis/pull/5270))
- A chat message sent right after answering an agent's menu from its card (Copilot's approval, for
  one) goes in at once again, instead of being refused as text typed in the terminal.
  ([#5523](https://github.com/ovis-sh/ovis/pull/5523))
- On a herdr-core server, card waits now carry the prompt route's per-asking identity across
  `waitingCard`, `onPromptAnswering`, and `CardWaits`, so a periodic card read arriving after or
  overlapping an answer delivered before first sighting recognizes that exact asking as already
  answered without raising a spurious `blocked` alert, while a later asking in the exact same words
  receives a distinct identity and is never suppressed or ended by the earlier answer.
  ([#5488](https://github.com/ovis-sh/ovis/pull/5488))
- Compact GitHub and GitLab link chips now copy their full URL when selected whole (with or without
  math, in chat and Markdown previews), and turn changed-files summary buttons are preserved on
  clipboard copies that include rendered math.
  ([#5408](https://github.com/ovis-sh/ovis/pull/5408))
- The turn changed-files summary header now keeps the 44px touch target on coarse pointers, and
  `turnChangedFiles` avoids running `lineDiff` on live turns or turns without an answer.
  ([#5408](https://github.com/ovis-sh/ovis/pull/5408))
- Chat minimap ticks now expose their turn preview text as an accessible description
  (`aria-description`), and prompt option labels mixing inline code and text no longer gain an
  unintended flex gap between fragments.
  ([#5408](https://github.com/ovis-sh/ovis/pull/5408))
- `apply_patch` moves (`*** Move to:`) now list the destination path in the turn file summary,
  patch body lines starting with `+++` or `---` are counted in diff stats, code fence titles
  (`ts title="x.ts"`) now reach code block headers, and "Copy table as Markdown" escapes
  backslashes and Markdown-active characters.
  ([#5408](https://github.com/ovis-sh/ovis/pull/5408))
- On a phone, starting to scroll a chat up just as its newest message grew (a reply streaming in)
  no longer snaps the view back to the end and undoes the scroll.
  ([#5530](https://github.com/ovis-sh/ovis/pull/5530))
- Settings → PCs & devices: **Check now** sits at the end of this PC's own row again, level with its
  name, instead of alone on a line under it. A self-hosted relay's Your PCs list has it on the
  title's line the same way.
  ([#5508](https://github.com/ovis-sh/ovis/pull/5508))
- A Claude Code pane launched behind a non-dumpable sandbox supervisor (such as `nono`) no longer
  falls back to the terminal on Linux: the supervisor is passed over when `/proc/<pid>/status`
  shows all four of its UIDs belong to the current user and its parent is a hinted wrapper process.
  ([#5399](https://github.com/ovis-sh/ovis/pull/5399))
- A Claude Code session started with `CLAUDE_CODE_PROJECT_DIR_NAME` (beside its own `CLAUDE_CONFIG_DIR`)
  shows in the chat, the agent list and the session history: its transcript is looked for in the
  project folder that variable names, not only the one its working folder gives.
  ([#5275](https://github.com/ovis-sh/ovis/pull/5275) by @edwinhu)
- Answering several Claude Code 2.1.336 questions from the cards no longer stops at the review: it
  shows as a Submit answers / Cancel card instead of falling back to Open terminal.
  ([#5291](https://github.com/ovis-sh/ovis/pull/5291) by @Noobear)
- Codex Chat can match a finished turn when the terminal draws borders around its input or shows a
  local Markdown link as its label alone.
  ([#5548](https://github.com/ovis-sh/ovis/pull/5548) by @yunsupark1120)
- Codex Chat can match a complete progress message above a collapsed tool-call summary,
  instead of losing the conversation while tools run.
  ([#5496](https://github.com/ovis-sh/ovis/pull/5496) by @dniminenn)
- A Codex turn that ends on an error (for example once its stream retries run out) no longer leaves the
  agent shown as unknown on herdr-core: it reads as ready with the failed mark, the failure alert comes,
  and a message queued during the turn is sent after it.
  ([#5444](https://github.com/ovis-sh/ovis/pull/5444))
- A Codex chat started from Ovis comes back after Ovis restarts on Linux systems whose kernel
  cannot report which process is on the other end of a local socket, instead of falling back to
  the terminal view.
  ([#5522](https://github.com/ovis-sh/ovis/pull/5522))
- Codex 0.174 gets approval cards and exact turn ends: Ovis connected to Codex's own server only up
  to 0.173 and read 0.174 from the screen. The server's log line for a version outside the measured
  ones now says the window ends below its last bound, not up to it.
  ([#5444](https://github.com/ovis-sh/ovis/pull/5444))
- Codex Chat keeps a conversation whose title wraps the model row under the input box, so a short
  reply no longer leaves Chat saying the conversation is unavailable.
  ([#5560](https://github.com/ovis-sh/ovis/pull/5560))
- Clicking PC load in the desktop status bar now opens a details popover showing memory bytes,
  1/5/15-minute load averages, CPU core count, uptime and per-mount disks.
  ([#5434](https://github.com/ovis-sh/ovis/pull/5434))
- The desktop command palette button now stays visible in the header when two-line sidebar rows omit
  the New workspace `+` button.
  ([#5434](https://github.com/ovis-sh/ovis/pull/5434))
- Tab close confirmation dialogs now place the pane title or pane count inside the translated
  sentence across English, Korean, Japanese and Simplified Chinese.
  ([#5434](https://github.com/ovis-sh/ovis/pull/5434))
- The "choose one of the options above" warning above the composer goes away once the question card is
  answered.
  ([#5268](https://github.com/ovis-sh/ovis/pull/5268))
- The composer keeps showing the model's name beside the plan chip on a phone: the chip drops its current
  step first, then, on the narrowest screens, its background task count, keeping the plan's icon and count,
  instead of the model's name disappearing.
  ([#5632](https://github.com/ovis-sh/ovis/pull/5632))
- Chat reads a Copilot started with `--ui-server` again when Copilot runs through its npm launcher
  (1.0.121), whose native child holds the local UI server.
  ([#5441](https://github.com/ovis-sh/ovis/pull/5441))
- Copilot's question form gets its card again when the question has a description under its title,
  and the card can decline the question as well as cancel it.
  ([#5441](https://github.com/ovis-sh/ovis/pull/5441))
- Chat, live processing state, and peer session checks now read an npm-installed Copilot started
  with `--ui-server` on classic herdr, where both the launcher and its native child appear in the
  pane's foreground processes.
  ([#5482](https://github.com/ovis-sh/ovis/pull/5482))
- Saving a reply comment now closes another comment form on the same quote that only holds a copy
  of it, in the other half of a split or in another browser window, and clears that copy, so the
  comment is not saved twice. Each form keeps the words typed in it.
  ([#5416](https://github.com/ovis-sh/ovis/pull/5416))
- High-contrast mode (`prefers-contrast: more`) now strengthens borders across all built-in themes
  and palettes instead of only Amber.
  ([#5416](https://github.com/ovis-sh/ovis/pull/5416))
- Hovering or pressing an inactive Chat/Terminal switch option on narrow viewports (768px and
  below) now stays inside the switch track while keeping its 44px touch target.
  ([#5416](https://github.com/ovis-sh/ovis/pull/5416))
- A split pane title's keyboard focus ring is no longer clipped by its container while long titles
  still truncate on a single line with an ellipsis.
  ([#5416](https://github.com/ovis-sh/ovis/pull/5416))
- The desktop app no longer shows a checking spinner among the PCs that are on for an account PC
  the account has not heard from in 15 minutes: such a PC starts in the folded **n PCs off** row
  and moves up only if its check answers.
  ([#5503](https://github.com/ovis-sh/ovis/pull/5503))
- A beta build of the desktop app is offered the next beta: it followed only the stable releases
  unless an `update-channel` file said otherwise, so Check for updates found nothing.
  ([#5537](https://github.com/ovis-sh/ovis/pull/5537))
- A beta build of the desktop app keeps following the betas after it updates to a release, unless Get
  beta updates was turned off.
  ([#5537](https://github.com/ovis-sh/ovis/pull/5537))
- The desktop window now closes an account PC's sidebar tree as soon as the PC leaves the account,
  instead of keeping its stale workspaces open until the next admission refusal or stream
  disconnect.
  ([#5426](https://github.com/ovis-sh/ovis/pull/5426))
- The desktop app and the web app open an account PC that was added before this device joined, as they open any other account PC, instead of never offering it.
  ([#5334](https://github.com/ovis-sh/ovis/pull/5334) by @syrac88)
- After a saved desktop pairing is refused, a failed account lookup can retry when the PC list refreshes, without waiting for the window to restart.
  ([#5602](https://github.com/ovis-sh/ovis/pull/5602))
- If a PC refuses its saved relay pairing, the desktop app can now open it with the signed-in
  account's key without removing or replacing the pairing.
  ([#5589](https://github.com/ovis-sh/ovis/pull/5589))
- Desktop now waits for an opened PC's own roster before reporting a connection failure. A hung PC
  keeps **Check again**. A desktop tunnel still waiting to register after a timeout says **Connecting**.
  ([#5676](https://github.com/ovis-sh/ovis/pull/5676))
- On desktop and web, a PC confirmed off keeps its explanation through an inconclusive check. A
  current relay outage instead names this device's connection, and a fresh answer replaces **Off**.
  ([#5676](https://github.com/ovis-sh/ovis/pull/5676))
- Failed links no longer show a separator before their button. Settings keeps the name suffix that
  distinguishes two PCs after one is removed.
  ([#5676](https://github.com/ovis-sh/ovis/pull/5676))
- After a desktop window reload, an account PC whose herdr is hung or away now reads "Could not reach
  this machine" with Check again in the sidebar, Settings and the PC switch, as it does on a fresh
  start, instead of "Reconnecting…" for minutes; Check again there asks the app to try it now.
  ([#5624](https://github.com/ovis-sh/ovis/pull/5624))
- Another PC's page of the hosted app opens on that PC, not on a pane kept from the page you were on.
  ([#5624](https://github.com/ovis-sh/ovis/pull/5624))
- The off and slow-to-connect PC messages say "check again", the button beside them.
  ([#5624](https://github.com/ovis-sh/ovis/pull/5624))
- The desktop app's window no longer stays black when its page stops (out of memory, a crash): it loads
  the page again, at most once every 30 seconds, and says so in the app's log.
  ([#5269](https://github.com/ovis-sh/ovis/pull/5269))
- Settings > Terminal runtime in the desktop app no longer says to change OVIS_RUNTIME, which the
  app always sets to its own herdr-core; it says to run Ovis as a herdr plugin for herdr TUI.
  ([#5563](https://github.com/ovis-sh/ovis/pull/5563))
- Removing a device your account let in from a PC's **PCs & devices** list now removes it from your
  account, so every PC of the account lets it go instead of only the PC you removed it on. A device
  you paired with a code is still removed from that PC only, and says so.
  ([#5512](https://github.com/ovis-sh/ovis/pull/5512))
- A device your account let in no longer reads "Offline · last seen never" on a PC it never opened:
  the list says whether it is connected to this PC and when any PC of your account last saw it.
  ([#5512](https://github.com/ovis-sh/ovis/pull/5512))
- An Android phone that joins the PC's Wi-Fi with the app open moves from the relay to a direct
  connection within seconds, instead of at the next check up to five minutes later: the app checks
  the PC's direct addresses again whenever the network type changes (at most every 10 s).
  ([#5510](https://github.com/ovis-sh/ovis/pull/5510))
- Disconnect asks reachable PCs to read the account right away. They close the removed device's
  account sessions on that read. Other online PCs check within five minutes; offline PCs check on return.
  ([#5695](https://github.com/ovis-sh/ovis/pull/5695))
- A device you just paired with a PC that has no account can approve the next device right away,
  without reconnecting.
  ([#5701](https://github.com/ovis-sh/ovis/pull/5701))
- Opening a PC list, the switcher, or the connection map can check other PCs immediately after a
  reload. Tabs share the remaining checks instead of losing a whole minute to an interrupted list.
  Your PCs shows a phone’s current connection before its first check and can recheck a single PC.
  ([#5645](https://github.com/ovis-sh/ovis/pull/5645))
- A declined pairing can ask the PC again. The instructions for a typed code now give the PC’s
  actual approval time instead of telling you to reopen a link.
  ([#5645](https://github.com/ovis-sh/ovis/pull/5645))
- On a herdr-core server, card-wait handling no longer lets an empty repaint sampled before an answer end the wait early (scheduling a follow-up read when an answer lands behind a read in flight), skips the immediate delivery-triggered read when no wait was active yet, accepts held and queued sends as waiting rows over a drawn waiting card without typing into it and holds automatic delivery while a card wait is active, preserves the last reported agent session across snapshots that omit `agent_session`, measures long-turn push alert duration from the agent's reported status instead of a card-derived `blocked` status, and stops Claude's resting-box exception from overriding a card-derived `blocked` state in the composer.
  ([#5450](https://github.com/ovis-sh/ovis/pull/5450))
- A herdr-core terminal you alone are watching no longer ends with "output stalled" and a Reconnect
  button merely because the device stopped answering for a few seconds during a burst of output (a
  link that froze, a phone put away mid-burst): the PC waits for the device for up to a minute, and
  herdr-core paints the current screen again when it reads on. Output that fills the connection's
  own 1 MiB budget meanwhile still ends it as before. A device that holds back another device watching the same pane is
  still disconnected as before.
  ([#5282](https://github.com/ovis-sh/ovis/pull/5282))
- app.ovis.sh and the Play store app no longer keep showing "App updated. Save unsent drafts before
  reloading" on a PC that runs another Ovis release: reloading there could never clear it.
  ([#5558](https://github.com/ovis-sh/ovis/pull/5558))
- The "App updated" line does not come back after its reload for the same app and PC versions; a
  PC that updates later is offered once again.
  ([#5558](https://github.com/ovis-sh/ovis/pull/5558))
- After a reload, or on another page or tab, the hosted app's lists say at once what this browser last
  found of each PC (Off with Check again, On) instead of "Connecting…" or "Unknown" for up to a minute,
  while its own checks keep the relay's one-a-minute pace.
  ([#5625](https://github.com/ovis-sh/ovis/pull/5625))
- A folded PC whose open failed on another page reads "Could not reach this machine" with Check again
  in the sidebar, the PC switch and My PCs, not On; Check again opens it.
  ([#5625](https://github.com/ovis-sh/ovis/pull/5625))
- My PCs no longer says "Seen recently" for a PC another page has open.
  ([#5625](https://github.com/ovis-sh/ovis/pull/5625))
- `POST /api/pane/input` and `POST /api/pane/keys` now record person-typed input through the pane
  input lane's counter, so pending's omp start guard holds queued messages instead of appending them
  behind text or keys sent over HTTP.
  ([#5485](https://github.com/ovis-sh/ovis/pull/5485))
- Korean (and other input-method) text typed in a terminal no longer blinks: a finished syllable
  stays drawn where it was typed until the program's echo of it is on the screen, and the next one
  is composed after it, over a remote or relayed connection too (up to 400 ms a syllable). Nothing
  is held at a password prompt Ovis recognises, and other typed text is never drawn early.
  ([#5392](https://github.com/ovis-sh/ovis/pull/5392))
- Switching key bar layouts in Settings now keeps custom keys from both the active bar and any
  replaced set-aside custom bar in My keys, refusing the switch with a status message when My keys
  is full.
  ([#5413](https://github.com/ovis-sh/ovis/pull/5413))
- Key bar editor Undo now tracks a persisted key-bar revision across tabs so it does not undo over
  another tab's edits that end on the same key values, and adding a new key now counts bar-only
  custom keys toward the 64-key My keys limit.
  ([#5413](https://github.com/ovis-sh/ovis/pull/5413))
- A paste can no longer end a bracketed paste early with an end marker inside the pasted text.
  ([#5273](https://github.com/devswha/ovis/pull/5273) by @fivetaku)
  ([#5273](https://github.com/ovis-sh/ovis/pull/5273) by @fivetaku)
- The macOS desktop app can find agents and their adapters installed on the login shell's PATH
  when launched from Finder or the Dock.
  ([#5435](https://github.com/ovis-sh/ovis/pull/5435) by @49hubris)
- A code block indented under a nested list item, as Agy writes its steps, is drawn as code in that item and
  the list goes on after it, instead of the fence and its lines running together as text.
  ([#5352](https://github.com/ovis-sh/ovis/pull/5352) by @Yoonwoo-Ha)
- Streaming Markdown no longer mutates characters inside a code block indented under a nested list
  item while it arrives, and a closing backtick fence at least as long as its opener closes both
  top-level and nested-item code blocks.
  ([#5428](https://github.com/ovis-sh/ovis/pull/5428))
- Copying rendered formulas from a Markdown file preview now gives clean LaTeX with math delimiters.
  ([#5328](https://github.com/ovis-sh/ovis/pull/5328) by @ITCJ)
- A word a keyboard commits, a paste or a dictation that lands in the terminal's input line or
  the composer just as a password prompt appears is no longer kept in the draft.
  ([#5289](https://github.com/ovis-sh/ovis/pull/5289))
- A Mermaid diagram in chat no longer draws form fields, images or media an agent wrote into a
  label, and no longer loads an address such a label names while the diagram is drawn.
  ([#5559](https://github.com/ovis-sh/ovis/pull/5559))
- **My devices** in Manage account no longer keeps a device that was removed on another device until
  the window is focused or reloaded: an open list reads the account again every minute while it is
  shown, and at once when the page shows again. On a PC's page, a list whose own device was removed
  from the account turns into the signed-out view.
  ([#5534](https://github.com/ovis-sh/ovis/pull/5534))
- In My PCs, Check again takes the next free check slot even when other tabs have
  automatic checks waiting. A failed PC that answers opens in the tab where you
  pressed, even if another tab's connection recovers in the meantime.
  ([#5694](https://github.com/ovis-sh/ovis/pull/5694))
- In My PCs, Check again now reopens the selected PC if its last open failed and it answers the
  new check. It takes the next free slot ahead of automatic checks.
  ([#5673](https://github.com/ovis-sh/ovis/pull/5673))
- My PCs no longer spends an automatic check on a PC that just answered this tab through its session.
  ([#5673](https://github.com/ovis-sh/ovis/pull/5673))
- A row of Your PCs keeps its way tag and its state word apart at every width (a long word such as Could not reach this machine goes under the tag instead of over it), and a same-named PC's relay-ID tail stays whole: the name before it is what a narrow row cuts.
  ([#5700](https://github.com/ovis-sh/ovis/pull/5700))
- Opening Change PC in a narrow desktop window now checks the listed PCs even when the sidebar is
  closed. A PC that cannot connect shows the same failure and Check again action in both places.
  ([#5698](https://github.com/ovis-sh/ovis/pull/5698))
- A PC that goes off while its workspaces are open in the sidebar now reads Off with Check again within one check,
  instead of Reconnecting for minutes. Every off PC's row offers Check again, and a pressed Check again no longer
  shows On for a moment before the PC answers.
  ([#5604](https://github.com/ovis-sh/ovis/pull/5604))
- Manage account → My devices no longer says a device could not be removed when the account already removed it and only the follow-up step found this sign-in ended.
  ([#5639](https://github.com/ovis-sh/ovis/pull/5639))
- Removing a device that was added to a PC before the one you are using no longer offers Remove from this PC and then fails with an English error: the dialog says to remove it on that PC, or from a device added before it. A PC's refusals of a removal are shown in your language.
  ([#5630](https://github.com/ovis-sh/ovis/pull/5630))
- A device added to your account before the one you are using can be removed from it again: Settings → PCs & devices and Manage account → My devices offer Sign in again to remove, which signs you in again on this device and then removes the older device from your account and every PC.
  ([#5631](https://github.com/ovis-sh/ovis/pull/5631))
- Verify and answer omp 19 one-question legacy `ask` forms (which render without a progress count)
  as well as legacy textareas whose field label comes from the question `id`, legacy options whose
  label starts with `Other:`, and long unbroken option labels that wrap mid-word in narrow panes.
  ([#5407](https://github.com/ovis-sh/ovis/pull/5407))
- Restore exact unbroken question text (both open and folded on Submit) when verifying omp 19 legacy
  `ask` forms whose question wraps mid-word in a narrow pane.
  ([#5487](https://github.com/ovis-sh/ovis/pull/5487))
- On Windows, Chat finds an OMP 19.4.2 session's transcript again: OMP runs the session in a
  supervised child process that holds the transcript, also when that child runs from another folder
  than the pane.
  ([#5329](https://github.com/ovis-sh/ovis/pull/5329) by @Ericsii)
- A PC whose list is read every few seconds no longer flickers to Reconnecting… each time its connection
  comes back: once the PC has said to read its list, the app keeps reading it instead of asking for it to
  be pushed again.
  ([#5577](https://github.com/ovis-sh/ovis/pull/5577))
- The page of a PC that turns its live list away no longer says the connection failed while the list is
  read in its place.
  ([#5577](https://github.com/ovis-sh/ovis/pull/5577))
- On herdr-core, Chat shows an OpenCode 2.4.5 pane's conversation again, and its permission requests
  get the Allow once, Always allow or Deny card: OpenCode 2.4.5 gives its sessions no title, which
  Ovis needed to tell which session a pane shows. Since nothing says which untitled session the
  terminal shows, Chat says between turns that it shows the one last seen in the pane, and commands
  Chat sends go to the terminal.
  ([#5442](https://github.com/ovis-sh/ovis/pull/5442))
- The generic waiting card for an OpenCode prompt Ovis cannot read can be answered while the tool
  call above it is still spinning; it was refused as changed.
  ([#5442](https://github.com/ovis-sh/ovis/pull/5442))
- OpenCode 2.4.5 replies appear as they are written in chat instead of arriving all at once.
  ([#5527](https://github.com/ovis-sh/ovis/pull/5527))
- Another PC in the sidebar whose herdr is down or stuck no longer sits on Connection error or
  Reconnecting… for good: it gets the same wait as a PC that sends no list, then goes back to its link,
  which says Could not reach this machine, with Check again. This holds on app.ovis.sh, in the phone
  apps and in the desktop app.
  ([#5592](https://github.com/ovis-sh/ovis/pull/5592))
- Another PC in the sidebar that answers but never sends its list no longer stays on Connecting… for
  good: after three tries that wait 10, 20 and 30 seconds it goes back to its link, which says why, with
  Check again.
  ([#5574](https://github.com/ovis-sh/ovis/pull/5574))
- A PC whose list is read every few seconds, rather than pushed live, now shows a ring beside its name.
  ([#5574](https://github.com/ovis-sh/ovis/pull/5574))
- The terminal output overload banner is now rendered only on visible panes, instead of also
  mounting duplicate hidden banners inside cached off-tab panes and zoomed-out split siblings.
  ([#5406](https://github.com/ovis-sh/ovis/pull/5406))
- A PC's own page no longer tries to sign in automatically using an old account list after a failed refresh, or before the PC confirms it joined the account.
  ([#5595](https://github.com/ovis-sh/ovis/pull/5595))
- A code pairing the PC asked its person to allow now says "No answer from {PC}" when that approval
  runs out on the PC, and that the PC did not approve the device when its person declines, instead of
  "That pairing code no longer works".
  ([#5634](https://github.com/ovis-sh/ovis/pull/5634))
- A code pairing whose session ends while the PC still waits for its person to allow this device
  now says "No answer from {PC}", instead of "Off" with Check again while that PC is running.
  ([#5629](https://github.com/ovis-sh/ovis/pull/5629))
- `POST /api/pane/input` and `POST /api/pane/keys` now share the per-pane input serialization
  lane with WebSocket and prompt-answer input, preventing concurrent HTTP and WebSocket input
  from interleaving on the same pane.
  ([#5415](https://github.com/ovis-sh/ovis/pull/5415))
- HTTP error responses for `HerdrError` now return accurate status codes (`400` for invalid
  parameters/requests, `409` for blocked/cancelled/stale conflicts, `502` for closed sockets
  and bad frames, and `503` for unavailable/stopped backends) instead of mapping them to `404`.
  ([#5415](https://github.com/ovis-sh/ovis/pull/5415))
- `/api/machines/events` now emits a named SSE `heartbeat` event (`event: heartbeat` with
  `data: {}`) so `EventSource` clients can monitor stream liveness without affecting `onmessage`
  handlers.
  ([#5415](https://github.com/ovis-sh/ovis/pull/5415))
- Recover unsent text keeps held messages with identical wording from separate herdr restarts as
  separate items instead of folding the later message into the earlier record when a pane ID is
  reused.
  ([#5427](https://github.com/ovis-sh/ovis/pull/5427))
- On the hosted app, a folded PC no longer reads "Disconnected" right after the page is reloaded while its first check
  runs: it reads "Checking…" or "Unknown", as its row does before a check, and then what the check found.
  ([#5619](https://github.com/ovis-sh/ovis/pull/5619))
- Adding a PC to your account asks for a name of its own when another PC of the account already has
  its name, so two Ovis servers on one host no longer show as one name. A PC listed beside a QR code
  gets the start of its ID instead.
  ([#5573](https://github.com/ovis-sh/ovis/pull/5573))
- A PC of your account is called off, and offered for removal, by the account service's clock, so a
  device whose clock is minutes off no longer calls a live PC off.
  ([#5573](https://github.com/ovis-sh/ovis/pull/5573))
- A hosted PC page uses the PC's pairing name (or its account label when unpaired) in its sidebar and header, just like the PC list.
  ([#5598](https://github.com/ovis-sh/ovis/pull/5598))
- Reloading the desktop window keeps connected account PCs in the sidebar while the account list refreshes, without opening their tunnels again.
  ([#5598](https://github.com/ovis-sh/ovis/pull/5598))
- A PC that is off or could not be reached now offers Check again on its own page too, as every list does.
  Settings → PCs & devices shows each PC's state, with its runtime and version on a second line, and the header's
  PC switch lists every PC the sidebar does, with the same words and the ID tails that tell same-named PCs apart.
  ([#5606](https://github.com/ovis-sh/ovis/pull/5606))
- Clearing the browser's caches no longer changes which PC opens at launch, renews an account
  sign-in's spent retry, or makes the sidebar ask again for a PC link you declined.
  ([#5600](https://github.com/ovis-sh/ovis/pull/5600))
- An interrupted pairing keeps the account you confirmed (or the device's own key) even after Back
  and another sign-in. On upgrading an already-open tab, the first reload may launch your last PC;
  a retry spent under the old tab format may be offered once more. Neither grants access.
  ([#5600](https://github.com/ovis-sh/ovis/pull/5600))
- **Your PCs** no longer calls a PC On just because the account heard from it in the last 15 minutes:
  it says "Seen recently" until this device's own check answers, and says nothing of a PC the account
  never heard from. The sidebar goes by the same rule, so the two no longer disagree about a PC that
  just turned off.
  ([#5511](https://github.com/ovis-sh/ovis/pull/5511))
- The sidebar's account PCs and the desktop app's account PCs are read and checked again every minute
  while the list is shown, so a PC that turned off or came back is shown within about a minute.
  ([#5511](https://github.com/ovis-sh/ovis/pull/5511))
- A late answer no longer puts an older PC state back over a newer one: a PC that moved to another relay, or that
  answered a Check again on its new route, no longer shows offline from a check of its old route; a sidebar PC that was
  refused keeps its reason instead of being reopened by an account read that started before the refusal; a view-only
  session keeps its view-only mark; the account's clock never steps back to an older PC list's; and a signed-out desktop
  window no longer lists the account's PCs from a read that began before the sign-out.
  ([#5587](https://github.com/ovis-sh/ovis/pull/5587))
- The PC lists, sidebar, and connection screen now use the same words for the same state. My PCs
  distinguishes equally named PCs and labels a new account PC even when it answers a check.
  ([#5596](https://github.com/ovis-sh/ovis/pull/5596))
- On the hosted app, a PC whose herdr is away or stuck now reads "Could not reach this machine" with Check again from
  the start, instead of cycling through Disconnected and Connecting for about a minute, and Check again opens it at
  once. A folded PC that answers its check reads On, as it does in the desktop app.
  ([#5614](https://github.com/ovis-sh/ovis/pull/5614))
- On a phone or tablet the file viewer draws every page of a PDF itself, so it scrolls past the first page
  (Android showed no page of a framed PDF, iOS only page 1), and the PDF's links open from the page. A
  desktop browser keeps its own PDF viewer, with zoom, find and print.
  ([#5346](https://github.com/ovis-sh/ovis/pull/5346) by @sskys18)
- On a phone, a message you just sent no longer drops and jumps back when the agent's answer
  arrives: every agent's turn stays at work until its answer is read, not only Claude's.
  ([#5502](https://github.com/ovis-sh/ovis/pull/5502) by @ricardofelixb)
- On a phone, a message the agent takes more than 5 s to record no longer jumps up when its waiting
  clock appears and drops again once it is recorded: the clock sits beside the message.
  ([#5528](https://github.com/ovis-sh/ovis/pull/5528))
- On phones, a swipe that starts on a theme card's preview or name scrolls the theme picker sideways and the page up and down, in Settings and in the setup guide.
  ([#5515](https://github.com/ovis-sh/ovis/pull/5515) by @ricardofelixb)
- The herdr plugin's `start` command now checks which `HERDR_SOCKET` an already-running Ovis on the
  same port is bound to and warns with both sockets and session names instead of silently reporting
  "Ovis already running" for the wrong herdr session.
  ([#5417](https://github.com/ovis-sh/ovis/pull/5417))
- `ovis status` (and the plugin's `status` action) now prints the bound herdr socket and session
  name when known from the running server or plugin config, and flags when the running server serves
  a different session than expected.
  ([#5417](https://github.com/ovis-sh/ovis/pull/5417))
- Theme file imports that finish reading after the theme picker unmounts no longer write to local
  storage or update unmounted state.
  ([#5430](https://github.com/ovis-sh/ovis/pull/5430))
- Shared settings sync now flushes and carries an edit made immediately before the page hides or
  unloads, even before React renders the change.
  ([#5430](https://github.com/ovis-sh/ovis/pull/5430))
- An open tab now adopts a replacement preferences store with a new `state_id` at an equal or lower
  revision instead of ignoring it and repeating identical saves.
  ([#5430](https://github.com/ovis-sh/ovis/pull/5430))
- After the event stream reconnects, a refused setting waits for the reopened stream's opening
  preferences document before it is retried, so it no longer overwrites a newer save made elsewhere.
  ([#5430](https://github.com/ovis-sh/ovis/pull/5430))
- A quick reply longer than 200 characters is cut between characters, as a pane's last words in
  the list are, so it no longer ends in half of an emoji.
  ([#5310](https://github.com/ovis-sh/ovis/pull/5310))
- A finished turn you already opened no longer keeps its green dot on its tab, or DONE in the command
  palette: the tab strip and the palette now show the same state as the sidebar, also for an agent
  the sidebar shows as working.
  ([#5274](https://github.com/ovis-sh/ovis/pull/5274))
- Relay clients evicted with `resource_exhausted` now back off with jitter instead of retrying at
  0 ms, preventing multi-tab eviction loops, and report a capacity refusal rather than a network
  error.
  ([#5387](https://github.com/ovis-sh/ovis/pull/5387))
- A relay `1013` close after `assigned` (before the PC answers, such as pending-queue eviction or
  `MAX_CLIENTS` overflow) is now treated as a relay refusal so multi-relay fallback tries the next
  relay instead of reporting the PC offline.
  ([#5387](https://github.com/ovis-sh/ovis/pull/5387))
- Pending client handshake eviction (`MAX_PENDING`) is now source-fair using ephemeral per-process
  HMAC tags of normalized IPv4 or IPv6 `/64` source buckets, so a single flooding IP displaces only
  its own waiting sockets instead of evicting honest devices mid-handshake.
  ([#5388](https://github.com/ovis-sh/ovis/pull/5388))
- Eliminated O(N) hot-path scans in `relay/bun.ts` and `relay/bun-limits.ts` (lazy rate-limiter
  pruning, O(1) room-type counters, and `drain`-tracked backpressure sets for O(1) common-case
  frame forwarding).
  ([#5388](https://github.com/ovis-sh/ovis/pull/5388))
- A phone that joins the PC's Wi-Fi with the app open no longer stays on the relay for five minutes
  when the switch ended its direct connection: the app checks the PC's direct addresses again several
  times over the next two minutes and moves back to one once nothing is under way.
  ([#5670](https://github.com/ovis-sh/ovis/pull/5670))
- After a network switch, the app moves off the relay within about ten seconds of the PC's direct
  address answering again, also when it answers only a minute later or the page was reloaded while
  it was away; it no longer waits up to half a minute, or five minutes after a reload.
  ([#5685](https://github.com/ovis-sh/ovis/pull/5685))
- Relay clients now probe an open carrier on `online`, `visibilitychange`, and unanswered
  terminal WebSocket liveness probes, tearing down half-open carriers after 3 s and redialing
  immediately instead of reopening streams onto a dead carrier until TCP times out.
  ([#5386](https://github.com/ovis-sh/ovis/pull/5386))
- A PC with many workspaces, opened over the relay, no longer drops the connection a moment after the page loads
  and flips to "Reconnecting…" every few seconds: the app now opens its requests at a pace every PC accepts,
  instead of so many at once that the PC ended the session.
  ([#5593](https://github.com/ovis-sh/ovis/pull/5593))
- Stay `online` and keep minting regional QR pairing offers when a PC's regional relay is online
  during a transient global relay outage, while continuing to reject typed pairing codes
  (`POST /api/relay/code`) as `relay_offline` until the global relay recovers.
  ([#5389](https://github.com/ovis-sh/ovis/pull/5389))
- Expire cached regional relay measurements (`relay/region.json`) after 24 hours so traveling
  laptops re-probe relays on startup and switch to a closer regional relay or remove the stale cache
  when the global relay is closer.
  ([#5389](https://github.com/ovis-sh/ovis/pull/5389))
- Relay status checks now probe Ovis relay hints (including regional relays alongside the global
  relay), re-check when returning to the foreground, sweep joined account PCs on the front page, and
  re-check offline account PCs on focus refresh instead of keeping them stuck offline.
  ([#5540](https://github.com/ovis-sh/ovis/pull/5540))
- Removing an offline PC in Manage account now shows the fresh-sign-in prompt inline on that PC's
  row, preserves the device's registered sign-in key after in-place re-authentication, and forgetting
  a local pairing on the front page immediately redraws the account PC list instead of temporarily
  hiding the PC until the next refresh.
  ([#5540](https://github.com/ovis-sh/ovis/pull/5540))
- Failed or aborted relay handshakes and direct-carrier races no longer leave background retry or wait
  timers running, and server shutdown now cancels pending pairing expiry timers and stops in-flight
  status-tracker refresh chains.
  ([#5411](https://github.com/ovis-sh/ovis/pull/5411))
- Reopening the app on a connection that died while it was away (a Wi-Fi/cellular handoff, an
  expired NAT entry, a short trip to the background) reconnects in about a second instead of
  over three: the liveness check now waits four round trips of that connection (at least 1 s,
  at most 3 s) for its answer.
  ([#5506](https://github.com/ovis-sh/ovis/pull/5506))
- Update notes now show the **Full changelog** link when a single release's changelog section is cut
  for length, instead of ending with `…` and offering no link to the rest.
  ([#5401](https://github.com/ovis-sh/ovis/pull/5401))
- A device waiting to pair by number now says it can be approved on the PC or from a device you
  already use, and its declined page no longer claims the PC declined it when a wrong number
  picked on another device did.
  ([#5703](https://github.com/ovis-sh/ovis/pull/5703))
- Picking the wrong number for a new device on a trusted device closes the card and leaves a line
  saying that device was turned away because the number did not match, instead of closing silently.
  ([#5703](https://github.com/ovis-sh/ovis/pull/5703))
- Every screen that sends you to the PC to let a device in now says Approve, the word on the PC's
  button. Some said Allow.
  ([#5703](https://github.com/ovis-sh/ovis/pull/5703))
- A PC that removed this phone no longer disappears from Your PCs, the drawer, the PC switch and the map after it is opened once: it stays a row that says Removed, after a restart too, with Add back to ask to join it again.
  ([#5642](https://github.com/ovis-sh/ovis/pull/5642))
- A PC removed with "Remove PC…" in the desktop app stays removed after the app restarts or updates: its rows read
  "Removed" (sidebar, map, Settings) and Add back brings it back. A PC that removed this device reads "Removed" on every surface, folded or
  not, after a reload or an update too, and is not opened again by itself. A PC removed on 0.5.15 must be removed once
  more, because 0.5.15 did not keep the removal.
  ([#5623](https://github.com/ovis-sh/ovis/pull/5623))
- Running the installer again repairs a missing terminal host for the installed release,
  so terminals can attach live after the server restarts.
  ([#5546](https://github.com/ovis-sh/ovis/pull/5546) by @yunsupark1120)
- The sidebar asks a PC with hundreds of workspaces which of them are repositories in a few batched reads instead of
  one request per workspace, and asks nothing again when that PC reconnects with the same herdr.
  ([#5591](https://github.com/ovis-sh/ovis/pull/5591))
- A terminal open on two devices (a phone and a PC) no longer freezes for about a second after you
  switch to one of them while an agent is printing: typed keys showed up late (over half a second)
  and scrolling stood still. The redraw hold after a resize now ends as soon as you type or scroll,
  and output that keeps streaming is held at most once, for 200 ms.
  ([#5471](https://github.com/ovis-sh/ovis/pull/5471))
- A terminal open on two devices or windows of different sizes no longer flashes an almost empty
  screen when you switch back to one of them: after a resize that viewer sent, the program's redraw
  is shown once it is whole (Antigravity's agy clears its screen and redraws about 150 ms later),
  holding the old picture for at most 200 ms. Other viewers draw as before.
  ([#5397](https://github.com/ovis-sh/ovis/pull/5397))
- Check again keeps working if herdr restarts while a PC's terminal is reopening.
  ([#5706](https://github.com/ovis-sh/ovis/pull/5706))
- If a PC answers but its terminal times out while opening, the terminal now shows the PC's state
  and a Check again button. Once herdr responds, the same tab can open the terminal again.
  ([#5704](https://github.com/ovis-sh/ovis/pull/5704))
- Another PC with a long list of workspaces no longer drops to reading its list every few seconds on a
  slow connection: the PC now says only that its list changed, and the app reads it then.
  ([#5580](https://github.com/ovis-sh/ovis/pull/5580))
- Without an account, Your PCs remembers a PC's reported connection failure and offers Check again. A new tab no longer visits unresponsive saved PCs one by one while their checks are still running.
  ([#5672](https://github.com/ovis-sh/ovis/pull/5672))
- PCs removed before an upgrade remain listed as Removed, with Add back. An unanswered pairing request now uses the same Try again wording as its button.
  ([#5672](https://github.com/ovis-sh/ovis/pull/5672))
- The answer above a sent message no longer moves up when the agent records the message and its
  dimmed copy is replaced. Two messages waiting at once keep the spacing recorded messages have.
  ([#5536](https://github.com/ovis-sh/ovis/pull/5536))
- A sent message no longer moves up when the agent records it and its dimmed copy is replaced.
  ([#5535](https://github.com/ovis-sh/ovis/pull/5535))
- New PCs that appear on the connection map also appear in the list below it. Picking one on
  the map takes you to its row and shows the connection time when measured.
  ([#5707](https://github.com/ovis-sh/ovis/pull/5707))
- Settings → PCs & devices keeps failed and removed PCs listed when only a sidebar link represents
  them, with **Check again** or **Add back** as appropriate.
  ([#5662](https://github.com/ovis-sh/ovis/pull/5662))
- Settings search results now land on the matched group instead of the page tab or an unrelated
  hidden group, match only a setting's label, description and keywords rather than transient
  conditions or control children, and fold Unicode characters consistently when ranking groups.
  ([#5421](https://github.com/ovis-sh/ovis/pull/5421))
- Navigating by keyboard (such as Tab from the Settings tab list into the page body) now cancels a
  pending focus landing for a late-loading Settings group so focus is no longer stolen when the
  group arrives.
  ([#5421](https://github.com/ovis-sh/ovis/pull/5421))
- Clarified in Settings → Chat → Panes open in that Auto opens agent panes in Chat on a touch
  screen and in Terminal otherwise, while shell panes always open in Terminal.
  ([#5421](https://github.com/ovis-sh/ovis/pull/5421))
- Setup guide and the `Setup: N left` checklist no longer count another paired computer as a
  connected phone: devices now record whether they are a phone or computer at pairing time, with a
  label fallback for existing records.
  ([#5449](https://github.com/ovis-sh/ovis/pull/5449))
- A chat message sent right after an agent was started by typing its command into a shell pane
  through the input API, or by a Claude sign-in, goes in at once instead of being refused for about a
  minute as text typed in the terminal.
  ([#5529](https://github.com/ovis-sh/ovis/pull/5529))
- Folding a workspace row that holds the selected pane under **Agents under workspaces** (or the
  sidebar switch's **Workspaces** view) now keeps the selection highlight on the folded workspace
  header instead of clearing its background.
  ([#5414](https://github.com/ovis-sh/ovis/pull/5414))
- Non-agent shell panes in a workspace that also has agents are now listed beside those agents under
  the foldable workspace row, so they remain directly reachable while **Agents under workspaces** or
  the sidebar switch's **Workspaces** view is active.
  ([#5414](https://github.com/ovis-sh/ovis/pull/5414))
- On app.ovis.sh and in the phone apps, the sidebar now checks the account's PCs this device has no
  pairing for, as the desktop app does: a PC that answers shows as on even when the account has not
  heard from it for 15 minutes, and each of those rows offers Check again.
  ([#5571](https://github.com/ovis-sh/ovis/pull/5571))
- Sidebar filtering now matches non-agent shell rows by their shown title and tab name when the
  workspace tree is shown (`Agents under workspaces` or the sidebar switch's `Workspaces` view),
  keeps matched shell rows visible under foldable workspaces, and offers their titles as filter
  suggestions while leaving shell-only workspaces and tree-off filtering unchanged.
  ([#5483](https://github.com/ovis-sh/ovis/pull/5483))
- Non-SSH timeout, permission, authentication, DNS, and connection errors on an SSH PC are no longer
  misclassified as SSH transport failures in the sidebar; they now show their actual error text.
  ([#5425](https://github.com/ovis-sh/ovis/pull/5425))
- Account-only PCs now disappear from the PC list and connection map as soon as you sign out.
  PCs paired by code stay connected to this device.
  ([#5718](https://github.com/ovis-sh/ovis/pull/5718))
- A link in the Add PC dialog's SSH output keeps a trailing `_` (or `*`, `~`) that is part of the address, so the
  clickable link no longer stops one character early.
  ([#5337](https://github.com/ovis-sh/ovis/pull/5337) by @Robotcell)
- An SSH PC whose login Tailscale holds for an approval (Tailscale SSH in check mode) now says
  "Approve this SSH login in Tailscale" with the link to approve it, and waits for you, instead of
  "answered but did not finish connecting in time" and a retry countdown.
  ([#5724](https://github.com/ovis-sh/ovis/pull/5724))
- A tab you open while the open tab is still closing stays open: the close's late answer no longer
  switches you to the tab beside the closed one.
  ([#5687](https://github.com/ovis-sh/ovis/pull/5687))
- Long messages stay above the composer when the dimmed bubble becomes the recorded message.
  ([#5532](https://github.com/ovis-sh/ovis/pull/5532) by @ricardofelixb)
- Typing, pasting, submitting from the input line, or starting an IME composition after scrolling
  up on an adopted, folded, or native-scrolled terminal now re-engages vertical cursor following
  and returns the viewport to the cursor row while preserving manual horizontal pan. Mouse reports,
  focus events, and automatic terminal replies leave the scrolled viewport untouched.
  ([#5484](https://github.com/ovis-sh/ovis/pull/5484))
- In a phone browser, a clipboard read the browser refuses no longer covers the terminal with a banner
  you must dismiss: a short note says to use the keyboard's own paste, or names the site's settings
  when the browser blocks the clipboard for the page.
  ([#5655](https://github.com/ovis-sh/ovis/pull/5655))
- A picture in the terminal is drawn at its own size on a HiDPI screen (a Retina Mac) instead of
  twice as large, so each row of it is no longer covered by the next.
  ([#5562](https://github.com/ovis-sh/ovis/pull/5562))
- On a phone, every swipe of a quick series scrolls the terminal's history again: a swipe begun while
  the last one still glided only stopped the glide, so every other swipe did nothing.
  ([#5493](https://github.com/ovis-sh/ovis/pull/5493))
- On a phone, dragging a terminal selection's handle to the right moves the selection instead of
  pulling the workspace drawer open.
  ([#5653](https://github.com/ovis-sh/ovis/pull/5653))
- On Android, scrolling a terminal no longer brings back a keyboard you put away with Back: a
  swipe that starts while the text still glides, or a tap that stops it, only scrolls or stops.
  ([#5353](https://github.com/ovis-sh/ovis/pull/5353))
- A tap or click in a terminal program that reads the mouse now lands on the cell under the finger on
  phones and high-resolution screens: programs that ask for pixel positions (Textual apps) were
  sent page pixels against a cell size told in screen pixels, so taps hit the top-left rows.
  ([#5351](https://github.com/ovis-sh/ovis/pull/5351))
- A click in a program that turns on the mouse without SGR reporting (mode 1000 alone) now reaches
  it on herdr-core within its first 94 columns and rows, the cells those reports can name as text;
  it was dropped before leaving the browser.
  ([#5351](https://github.com/ovis-sh/ovis/pull/5351))
- A swipe through a terminal's history on a slow phone is no longer dropped when new output arrives
  just before it and the next scroll read starts late.
  ([#5380](https://github.com/ovis-sh/ovis/pull/5380))
- Imported theme files now hold `--status-working`, `--status-blocked` and `--status-done` to
  WCAG AA 4.5:1 text contrast (up from 3:1) and `--status-idle` to 3:1 across every row surface,
  and built-in themes with low-contrast idle status dots (Tokyo Night, Black, Tokyo Night Day, One
  Dark, Solarized, Kanagawa Lotus, Dracula and Nord) now use an idle color that meets 3:1 against
  every row surface.
  ([#5412](https://github.com/ovis-sh/ovis/pull/5412))
- Aligned subscription usage meters in the sidebar and Settings, and kept reset captions from
  crowding limit names on narrow screens.
  ([#5460](https://github.com/ovis-sh/ovis/pull/5460))
- Centered agent marks and sidebar status indicators, and aligned the Settings Markdown sample
  heading with its prose.
  ([#5460](https://github.com/ovis-sh/ovis/pull/5460))
- An agent that finished and was not opened yet stays in the Agents list with its check, instead of
  being folded under the "+N resting" line with the agents that have nothing new; it folds once you
  open it.
  ([#5280](https://github.com/ovis-sh/ovis/pull/5280))
- Subscription usage now prefers a live Claude API reading over an older local status-line capture, lets explicit refreshes query the live endpoint, tracks supplemental status-line window timestamps separately from live reads, preserves fresh Kimi usage numbers when `/me` fails transiently for the same credential holder, preserves the last known account and reading across a temporarily locked macOS Keychain, and keeps ID-less Grok slots, workspace-only Codex credentials, and org/row-only OpenCode credentials place-keyed while honoring pre-upgrade hidden/removed exclusions.
  ([#5539](https://github.com/ovis-sh/ovis/pull/5539))
- Connected PCs now exchange newer numeric usage observations and fresher individual windows for shared accounts via `POST /api/usage/peer` using opaque hashed high-entropy account keys (intersection only, respecting explicit bilateral Plan limits opt-in and window-PC isolation, with stable observation IDs and boot-aware eviction), keeping usage aligned across machines even across separate browsers, devices, or one-way connections.
  ([#5539](https://github.com/ovis-sh/ovis/pull/5539))
- Subscription usage now updates live across same-PC and cross-PC browser tabs on storage events without caching server-borrowed peer readings in browser storage, merges fresher individual windows across clock skew, clears reset limits consistently in the composer (including across live reset boundaries) and Agents settings, ticks live in Settings → Usage, and formats recorded timestamps free of PC clock skew.
  ([#5539](https://github.com/ovis-sh/ovis/pull/5539))
- Settings → Usage now carries the same state note as the sidebar's usage popover, such as an
  expired sign-in or a locked keychain, where it showed an account's last numbers with no word of it.
  ([#5339](https://github.com/ovis-sh/ovis/pull/5339))
- A limit whose reset time has passed since it was last read shows a dash and "Reset since last
  read" instead of its old percentage. Long model names in a limit's label wrap instead of being
  cut off, and hovering a reset shows its date and time.
  ([#5339](https://github.com/ovis-sh/ovis/pull/5339))
- The plan meters now show the model-specific limits a provider reports: Codex's per-model limits
  (such as GPT-5.3-Codex-Spark), Claude's limits for a single surface, and Antigravity's
  per-model quotas whose window the CLI names (5-hour, daily, weekly or monthly), each with its
  reset time.
  ([#5338](https://github.com/ovis-sh/ovis/pull/5338))
- On Windows, the chat now reads an Agy or Codex session started from a PowerShell prompt in a
  pane, where herdr-core names only the shell as the pane's foreground process.
  ([#5490](https://github.com/ovis-sh/ovis/pull/5490) by @islee23520)
- On native Windows, Ctrl+Enter sends a message to a Claude Code pane at once, in terminal mode and
  as a queued chat message's Send now: herdr's `ctrl+enter` key name reached Claude Code there as a
  plain Enter, which only queued the message behind the running turn.
  ([#5499](https://github.com/ovis-sh/ovis/pull/5499) by @bresleveloper)
- On native Windows, the mouse wheel scrolls a Claude Code pane's transcript in terminal mode, as it
  does in herdr's own window.
  ([#5499](https://github.com/ovis-sh/ovis/pull/5499) by @bresleveloper)
- On Windows, Ovis no longer keeps the WMI provider host (WmiPrvSE) busy while many panes are open:
  it reads the process list directly from Windows and asks for each process's command line once,
  instead of running a full WMI query every few seconds.
  ([#5565](https://github.com/ovis-sh/ovis/pull/5565))
- Ovis on herdr-core retries a failed start at Windows sign-in, so a slow cold start can recover
  without a manual `ovis start`.
  ([#5343](https://github.com/ovis-sh/ovis/pull/5343) by @Feiyuyu0503)
- Your PCs in the phone app says Removed for a PC that removed this phone, as the drawer and the PC switch do, instead of Relay · On.
  ([#5635](https://github.com/ovis-sh/ovis/pull/5635))
- A device that a PC removed now sees one removal screen, whether the PC ended its session or refused its next sign-in. The screen offers the way back that fits how the device got in: Ask again, which the PC approves, for a device that came in through its account, or a new QR code for a code pairing.
  ([#5719](https://github.com/ovis-sh/ovis/pull/5719))
- The desktop shows Reconnecting instead of asking for a new pairing when a PC revokes a saved
  pairing and the app is reopening it with the account key. The removal advice still shows when
  the account key cannot open that PC, or once its account connection ends.
  ([#5722](https://github.com/ovis-sh/ovis/pull/5722))
- Disconnecting an account device from a PC page now asks reachable account PCs to refresh even
  when their sidebar rows are folded, just as Disconnect from My PCs does.
  ([#5725](https://github.com/ovis-sh/ovis/pull/5725))
- A PC that was just added to the account now reads "Checking…" in My PCs, the sidebar, the PC
  switch, Settings and the connection map until its first check, instead of a different word (or
  none) on each. While no check of it is running, its row shows no spinner and offers Check again.
  ([#5726](https://github.com/ovis-sh/ovis/pull/5726))
- Before its first check, an account PC in the sidebar or the PC switch now says what My PCs and
  Settings say of it, in the browser and in the desktop app: "Seen recently" when the account heard
  from it lately and "Off" when it did not, instead of "Unknown".
  ([#5726](https://github.com/ovis-sh/ovis/pull/5726))
- When a PC refuses a saved pairing, its status says so instead of suggesting it could not be reached.
  ([#5729](https://github.com/ovis-sh/ovis/pull/5729))
- In PCs & devices, the connection map and device list no longer jump when the account row loads.
  ([#5728](https://github.com/ovis-sh/ovis/pull/5728))

### Maintenance
- Update the DOMPurify that Mermaid's diagram sanitizer uses to 3.5.1, clearing the two advisories the audit reported for 3.4.17.
  ([#5498](https://github.com/ovis-sh/ovis/pull/5498) by @koraysrn)

## [0.5.15] - 2026-12-04

### Added
- The sidebar's PCs can be put in another order on this device: drag a PC's header onto another PC,
  or press Alt+↑/↓ on its name. The header's PC switch and the command palette follow the same order.
  ([#5175](https://github.com/devswha/ovis/pull/5175) by @nberenbold)
- On Linux, choose a named answer to a live Copilot single-choice question from Chat.
  Answer **Other** in Terminal.
  ([#4933](https://github.com/devswha/ovis/pull/4933) by @YuuuXie)
- Agents can browse in your own browser: Chrome, Edge, Brave, ego lite, Vivaldi or Chromium, signed in as you. Pick it
  under Settings → Browser → Browser agents use and allow it once from `chrome://inspect/#remote-debugging`. Each agent
  works in a window of its own and never sees your tabs, your blocked sites stay blocked, and the right panel's card
  brings an agent's window to the front. The built-in browser stays off unless you turn it on.
  ([#5236](https://github.com/devswha/ovis/pull/5236))
- Attach an ACP v1 agent by adding a driver spec. Its permission requests still go to a person.
  ([#5232](https://github.com/devswha/ovis/pull/5232))
- When this PC's firewall keeps phones off the direct connection's port, **Direct connection** in
  Settings says so, with the one command that opens it for this PC's system (firewalld, ufw, macOS
  or Windows) and **Copy**.
  ([#5235](https://github.com/devswha/ovis/pull/5235))
- FAP callers see a child's pending questions as `requests` in `thread_read` and answer them
  with `request_answer`. Permission requests still go to a person.
  ([#5232](https://github.com/devswha/ovis/pull/5232))
- An agent can list its own closed children's sessions with FAP `sessions` and go on in one with
  `thread_create({ session })`, for Claude Code, Codex, OmO and omp.
  ([#5232](https://github.com/devswha/ovis/pull/5232))
- Hide the separate Agents list when agents are shown under workspaces, giving the PCs list more room.
  ([#5237](https://github.com/devswha/ovis/pull/5237) by @sskys18)
- Ovis installed with `install.sh` on Linux or macOS now updates from Settings → **About** →
  **Update and restart**, as other installs do: it downloads the new release's signed binary and
  switches to it once it answers, instead of asking you to run the installer again. Windows still
  updates by running the installer again.
  ([#5231](https://github.com/devswha/ovis/pull/5231))
- Settings → Appearance → **List switch atop the sidebar** (off by default) adds a switch at the top of
  the sidebar that shows **All** lists as before, only **Workspaces**, or only **Agents**, each alone at
  full height, remembered per device. Agents alone lists them by state (Needs you, Working, Done, Idle),
  or in your named groups when you have some. The **+** at the end of the switch opens New tab with
  agent… for the workspace you have open.
  ([#5184](https://github.com/devswha/ovis/pull/5184) by @bjonathan)

### Changed
- The message box shows a pasted, picked or dropped image as `[Image #N]` where it went in, instead of
  the uploaded file's path, as Claude Code's prompt does. The agent still receives the path, and a
  saved draft keeps it across a reload. Editing a label so it no longer reads `[Image #N]` takes its
  image out of the message, and Remove on the image takes its label out of the text.
  ([#5216](https://github.com/devswha/ovis/pull/5216) by @ricardofelixb)
- A sent chat message shows each image it names as the same `[Image #N]` label where it was put,
  instead of the uploaded file's path. The label opens the image, its thumbnail above the message
  carries the same number, and the row shown right after sending draws them the same way. A message
  that is only an image shows its thumbnail without an empty bubble.
  ([#5216](https://github.com/devswha/ovis/pull/5216) by @ricardofelixb)
- An alert names the window its pane is in, when herdr has a name for it: the in-app card, the system
  notification and the push say `distark_config · ovis` rather than the project alone, so the
  sessions of one project send alerts telling them apart.
  ([#5208](https://github.com/devswha/ovis/pull/5208) by @jtoy)
- The Browser panel shows one card per agent: a picture of the page it works on (press it to watch
  it large and take control) and one line of what it is doing now, such as
  `Clicking “First post” on News`, with its earlier steps folded behind that line. It works the same
  for the desktop app's built-in browser and a PC's own browser. The line names the field an agent
  types in, not what it types, and leaves out the query of an address.
  ([#5228](https://github.com/devswha/ovis/pull/5228))
- On herdr-core, reading a working agent's screen for a waiting card no longer reads the whole core
  each time: with 30 working agents the server sends herdr-core about half as many requests a second.
  ([#5230](https://github.com/devswha/ovis/pull/5230))
- In the phone apps and app.ovis.sh, Add PC is the sidebar's last row and in the header's PC menu, and
  opens Add PC itself with Back to the PC: there is no list of PCs to pick from on the way.
  ([#5234](https://github.com/devswha/ovis/pull/5234))

### Fixed
- With the PC's browser for agents turned off (Settings → Browser), the app no longer asks that PC for
  its agents' tabs every few seconds: it asks nothing until the browser is turned on, and stops again
  once it is turned off.
  ([#5263](https://github.com/devswha/ovis/pull/5263))
- An image just sent from this page shows in its message at once, instead of a loading placeholder
  for a moment while it was fetched again from the PC.
  ([#5216](https://github.com/devswha/ovis/pull/5216) by @ricardofelixb)
- Antigravity background tasks leave the active count when Ovis reads their completion notices.
  ([#5259](https://github.com/devswha/ovis/pull/5259) by @ITCJ)
- A message sent to Agy with a terminal prompt's icons pasted in (Nerd Font private-use characters,
  which Agy leaves out of what it records) no longer stays under the chat as still waiting.
  ([#5240](https://github.com/devswha/ovis/pull/5240) by @Yoonwoo-Ha)
- Android Nightly updates can install over the previous signed Nightly without losing paired PCs or settings. Switch from a debug-signed Nightly once by uninstalling it first.
  ([#5239](https://github.com/devswha/ovis/pull/5239))
- Copying or quoting rendered KaTeX formulas from chat now outputs clean LaTeX instead of
  duplicated, broken MathML and visual glyphs.
  ([#5257](https://github.com/devswha/ovis/pull/5257) by @ITCJ)
- In the desktop app, an account PC whose first open failed no longer stays a plain link row with
  no workspaces under it until the window is left and shown again: it is checked and opened again by
  itself after 10 seconds, then less often. This was most visible right after signing in, when each
  PC holds the new sign-in for ten seconds.
  ([#5244](https://github.com/devswha/ovis/pull/5244))
- A GJC pane no longer reads INPUT for good after a question it asked was interrupted without an
  answer: the next prompt clears it, so the row shows the agent working again.
  ([#5238](https://github.com/devswha/ovis/pull/5238) by @sskys18)
- A new version that starts but then keeps stopping within its first ten minutes is replaced by the
  version that ran before it, and Settings says so, instead of Ovis restarting it until it gives up
  and stays down.
  ([#5231](https://github.com/devswha/ovis/pull/5231))
- The masked password field no longer stays up after the program has moved past its prompt when the
  terminal was resized at the same moment (a phone turned, its keyboard closed).
  ([#5233](https://github.com/devswha/ovis/pull/5233))
- The phone apps' sidebar lists every PC of the account: a PC opened through the account rather than a
  pairing is a tree of its own too, no PC shows twice, and the PCs that are off sit in one "N PCs off"
  fold instead of looking on.
  ([#5234](https://github.com/devswha/ovis/pull/5234))
- The PC whose pane is shown in the phone apps unfolds to show its workspaces, and the top bar names
  the PC the pane is on after moving between PCs, never an internal ID.
  ([#5234](https://github.com/devswha/ovis/pull/5234))
- Polling a PC whose built-in server browser is turned off no longer leaves unread 404 fetch
  responses open in the renderer; error bodies are now drained or cancelled and polling backs off
  to once a minute on `no_server_browser` (turning the browser on in Settings reads its tabs at
  once), preventing Linux Electron renderers from exhausting
  their file descriptor limit and turning black after ~30 minutes.
  ([#5256](https://github.com/devswha/ovis/pull/5256) by @almaz-uno)

## [0.5.14] - 2026-12-02

### Added
- Prime Agent can be installed from Settings → Agents, and agents that may call other agents can start it on this
  PC. Prime Agent never asks before it edits files or runs commands, so it is not selected by default and Settings says
  so. Each one Ovis starts gets a background service of its own, stopped when it ends, and never uses yours.
  ([#4939](https://github.com/devswha/ovis/pull/4939))
- An agent may start another agent on another PC of yours (`agent_open` with `on`). A card on that agent's
  chat asks you each time; choose Always allow to let that agent start there without asking, and take that
  back in Settings > Agents at any time. On a PC that runs its own Ovis the session is driven there.
  ([#5050](https://github.com/devswha/ovis/pull/5050))
- Paired devices drive agent sessions through the same agent protocol (FAP) as agents do: the chat's Stop
  and send go through it, with a receipt for each send.
  ([#5050](https://github.com/devswha/ovis/pull/5050))
- A nightly Android APK of main, Ovis Nightly, installs beside the store app: the daily beta
  attaches it to the `android-nightly` prerelease with its SHA-256.
  ([#5065](https://github.com/devswha/ovis/pull/5065))
- A pane's menu offers Bring pane here…: it lists the panes of the PC's other tabs and moves the one
  picked right of this pane, its terminal and running program kept. A tab it leaves empty closes; a
  split tab keeps its other panes.
  ([#4870](https://github.com/devswha/ovis/pull/4870) by @fivetaku)
- Built-in desktop browser tabs now include a **Pick element** button beside the address bar: click
  an element on the page to attach a cropped PNG screenshot and its safe element metadata (tag,
  role, accessible label, visible text — never input or password values) directly to the chat
  composer draft without sending it automatically.
  ([#4943](https://github.com/devswha/ovis/pull/4943))
- The model in the chat message box opens a menu where the agent can take a change from Ovis: an ACP
  agent Ovis drives, a Codex Ovis started on its own server, or an OmO terminal. It lists the
  agent's models, under a field that searches them, beside the reasoning efforts the agent reports,
  with the effort a Codex model starts on marked Default, and shows what the agent runs after a
  change. Any other agent's model stays display-only.
  ([#5048](https://github.com/devswha/ovis/pull/5048))
- An agent's message to its child while the child's turn runs no longer fails as busy: as the FAP
  spec says for `delivery: auto` and `follow_up`, it waits behind that turn and goes when the turn
  ends, oldest first, up to eight per child. An unkeyed `auto` send to an attached FAP agent that
  can steer steers the running turn instead. Its receipt and watch name the queued turn from the
  start.
  ([#5101](https://github.com/devswha/ovis/pull/5101))
- Agent tools take the FAP spec's `json_schema` on `thread_create`: each answer of the thread is
  checked against it and returned as `structured_output` (or `structured_error` says why not). A
  Codex child on its own server holds its answer to the schema itself; every other agent is asked
  for a JSON block in its prompt.
  ([#5104](https://github.com/devswha/ovis/pull/5104))
- Settings > Agents has **Lead agents** (off by default, under Let agents call other agents): an agent
  you start on this PC may open OmO agents that edit files and run commands as you in a git checkout,
  give them their own workspace and `TMPDIR`/`DORI_*` variables, keep giving them work for up to a day,
  read the reports they send back, and take them back after it restarts. Its agents keep running when
  its own pane closes.
  ([#5069](https://github.com/devswha/ovis/pull/5069))
- Agent tools: `agent_model` reads the models and reasoning levels a child offers and picks one, and a
  task for an OmO child may be several lines.
  ([#5069](https://github.com/devswha/ovis/pull/5069))
- Agent tools answer the FAP spec's `models` call with the models an agent's running child of that
  harness offers, and `thread_create` takes `fork_from`: a Claude Code child can go on in a copy of
  another of the caller's Claude Code children's session.
  ([#5101](https://github.com/devswha/ovis/pull/5101))
- A lead agent can open a Claude Code or OmO child in that agent's own accept-edits or auto
  permission mode (the FAP spec's `accept-edits` and `auto` presets). The launch pins the mode, and
  sends are held to it as they are for the ordinary mode. Each harness lists the presets it can hold.
  ([#5100](https://github.com/devswha/ovis/pull/5100))
- Agents that speak FAP over standard input and output can be attached with a JSON spec in
  `~/.config/ovis/drivers`. They run without a terminal and can resume their own session on the
  next turn. A lead agent may open them while Lead agents is on; they start read-only unless the
  lead asks for a wider preset.
  ([#5075](https://github.com/devswha/ovis/pull/5075))
- The PC name at the top of a phone's open drawer (and in a desktop header that names the PC, as in
  split view) opens the list of your PCs: pick one and it opens at the pane you last viewed there.
  In the phone apps and on a hosted PC page the list ends in Other PCs, the app's own list of PCs.
  ([#5028](https://github.com/devswha/ovis/pull/5028))
- Agent Inbox rows show the tab's title (an auto-title, a rename or the learned first line) small
  beside the agent's name, and an open thread's header uses it as its name, so several agents in
  one project tell apart.
  ([#4298](https://github.com/devswha/ovis/pull/4298) by @jimbb)
- **Ask to join** now reaches a phone of the account with Ovis closed: the phone app, signed in and with
  notifications allowed, gets an "Ovis" notification, and tapping it opens the PC where the device waits, with
  its approval card. Before, only a device with that PC open in Ovis heard the request.
  ([#4985](https://github.com/devswha/ovis/pull/4985))
- A Custom key bar can be drawn as Lean's rounded row floating over the keyboard or as the bar
  across the screen: Edit key bar offers the two as Bar style on a touch screen. A bar edited out
  of Lean keeps Lean's look.
  ([#5106](https://github.com/devswha/ovis/pull/5106))
- The phone key bar's History key lists what you sent to this PC's terminals from this device,
  newest first; a tap puts a line back in the input line without sending it. It keeps 50 lines a
  PC on this device only, only lines the terminal showed (never a password) and never a line
  that looks like a key; Clear history forgets them. The Lean and Basic bars get the key on
  update, and lines are kept only while a History key is on the bar.
  ([#5059](https://github.com/devswha/ovis/pull/5059))
- Edit key bar adds text keys of your own (a command typed in, with Enter after it or not) and a
  name for a text key, a combination or a sequence; a bar holds up to 64 keys.
  ([#5059](https://github.com/devswha/ovis/pull/5059))
- Settings → Terminal → Key bar layout picks the phone key bar: Lean, one rounded row over the
  keyboard (Ctrl, Esc, Tab, the arrow pad, quick replies, Paste, the mic when dictation is on and
  the keyboard control), Basic (the row as before, still the default) or Custom, the bar Edit
  key bar builds, which is kept while another layout is chosen.
  ([#5053](https://github.com/devswha/ovis/pull/5053))
- The key bar editor adds an Arrow pad key (arrows round Enter, with Backspace, Clear line and ^C)
  and a Quick replies key (Chat's saved replies, sent as a terminal line), and chains up to four
  keys into one key that sends them in order, such as Ctrl+B then T.
  ([#5053](https://github.com/devswha/ovis/pull/5053))
- Three touch-screen switches in the key bar editor, all off by default: keys over the keyboard in
  Chat (Esc, Tab, arrows, Enter), double-tap the terminal to paste, and vibrate on key press
  (Android).
  ([#5053](https://github.com/devswha/ovis/pull/5053))
- The composer's model pill now switches a Claude Code running in a terminal too: Ovis types Claude's own
  `/model` or `/effort` only while it waits at an empty prompt, and shows the change once Claude confirms it.
  Claude may keep what you pick as its default for new sessions, and the panel says so. omp and Copilot
  stay display-only, and their pill now says why.
  ([#5089](https://github.com/devswha/ovis/pull/5089))
- pi's approval card and its own dialog offer **Allow all for this session**: later shell commands of
  that pi run without asking until it is started again. Settings, Agents, pi has **Ask before shell
  commands** to start pi without Ovis's approvals (on by default).
  ([#5029](https://github.com/devswha/ovis/pull/5029))
- On Linux, a Prime Agent started in a terminal shows its conversation in Chat. Ovis binds a pane only to the session
  its Prime Agent window is connected to, so two panes in one folder each show their own, a switched session is
  followed, and anything unproven stays in Terminal.
  ([#4946](https://github.com/devswha/ovis/pull/4946))
- Ovis starts its server again by itself when it crashes (waiting a little longer each time, and
  giving up after five crashes in ten minutes), instead of staying down until the next start.
  ([#5038](https://github.com/devswha/ovis/pull/5038))
- Settings → Permissions keeps a permission for each agent Ovis starts whose command line takes
  one (Copilot, OpenCode, Devin, Grok, Antigravity, Oh My Pi, OmO, Command Code), started with it
  from New workspace, New tab and New worktree, which can change it for that launch. Ovis adds the
  flag; the agents' own settings files are not touched.
  ([#5043](https://github.com/devswha/ovis/pull/5043))
- Settings → Models sets the model, and the effort where the CLI has an effort flag, for every
  agent Ovis starts whose launch takes `--model`, not only Claude Code and Codex.
  ([#5043](https://github.com/devswha/ovis/pull/5043))
- Factory's Droid is one of the agents Settings → Agents lists and installs. Command Code wears
  its own mark.
  ([#5043](https://github.com/devswha/ovis/pull/5043))
- On Windows, `install.ps1` runs Ovis on herdr-core (the Herdr app's core) without herdr, as
  `install.sh` does on Linux and macOS: on a PC where herdr-core answers and herdr is not installed,
  or with `OVIS_RUNTIME=herdr-core`, it installs the release outside herdr's plugins, writes
  `OVIS_RUNTIME=herdr-core` to `~\.config\ovis\env`, and starts Ovis now and at every sign-in (the
  value `Ovis on herdr-core` under HKCU's Run key), so herdr's TUI no longer has to run for it.
  An Ovis herdr plugin already switched to herdr-core in Settings > About > Terminals is moved on the
  next install: its server is stopped, its settings and token carried over, and the plugin removed.
  ([#5030](https://github.com/devswha/ovis/pull/5030))
- The desktop app opens your account's other PCs itself once you sign in, the way the phone app and
  app.ovis.sh do: its sign-in registers a key of its own ("Ovis Desktop (Mac)"), and the sidebar lists
  every PC that key opens, checked through the relay, each a click away with full control. A desktop
  app signed in before this asks once to sign in again.
  ([#5138](https://github.com/devswha/ovis/pull/5138))
- The composer's model pill switches a plain pi's model and thinking level, among pi's scoped
  models, through the web UI's pi extension: run `bun scripts/install-pi-integration.ts` again and
  restart pi.
  ([#5160](https://github.com/devswha/ovis/pull/5160) by @ricardofelixb)
- From this release on, the older Mac app (Ovis.dmg) shows one line that the new desktop app is
  out, with a link to its download. It says that the desktop app does not show this Mac's herdr
  terminals, and to choose Keep Both when Finder asks, so both apps stay. Closing it keeps it
  closed.
  ([#5155](https://github.com/devswha/ovis/pull/5155))
- A small warning beside a PC's name says when logging out will stop its programs and how to
  keep them running.
  ([#5153](https://github.com/devswha/ovis/pull/5153))
- Side questions in Chat: type `/btw <question>` to ask about the conversation without entering it, even
  while the agent works. The answer shows in a small card above the message box (copy it, add it to
  your message, fold it into a chip), and the card takes follow-ups until you close it. Claude Code,
  Codex and OmO answer in a copy of the conversation that is thrown away when the card closes or after
  30 idle minutes; agy answers through its own /btw, or from a summary when its terminal cannot take
  one. Other agents say they cannot take side questions; OMP keeps its own /btw.
  ([#5165](https://github.com/devswha/ovis/pull/5165))
- Claude Code, Codex, and GitHub Copilot launched from Ovis can use the desktop app's built-in
  browser. Each launch keeps its sign-ins separate. Watch the agent's tabs or take control from
  the Browser panel.
  ([#5144](https://github.com/devswha/ovis/pull/5144))
- With a supporting account service, manage registered devices in Settings → PCs & devices → Manage account, even when no PC is open. Removing a device ends its account sign-in; signing out also retires that sign-in's device key.
  ([#5167](https://github.com/devswha/ovis/pull/5167))
- A PC can require approval before a new account device connects. Allow it on that PC or on
  an older device of the account. The switch is off by default.
  ([#5167](https://github.com/devswha/ovis/pull/5167))
- A Mac or Windows PC that runs Ovis without the desktop app runs its agents' Ovis browser too, with the
  PC's own Chrome or Edge. A PC with neither offers to download Chrome for Testing once, in Settings →
  Browser.
  ([#5146](https://github.com/devswha/ovis/pull/5146))
- A Linux PC that runs Ovis without the desktop app runs a built-in browser of its own for the agents
  Ovis starts there, with the PC's Chrome, Chromium or Edge and no window: turn it on in Settings →
  Browser → Built-in browser. The right panel lists the agents' tabs of that PC, each with a small
  picture of the page.
  ([#5146](https://github.com/devswha/ovis/pull/5146))
- From your phone or another PC, watch an agent's tab of that browser live and take control of it:
  clicks, typing (Korean and other composed input included), copy and paste, and files for the
  page's file picker, and the pointer's hover. The agent waits while you hold the tab and goes on once
  you stop. Only a device paired with that PC can take a tab: one let in by the open LAN or Portal
  cannot.
  ([#5146](https://github.com/devswha/ovis/pull/5146), [#5180](https://github.com/devswha/ovis/pull/5180))
- What an agent's tab downloads stays on that PC and is listed under Results in the right panel,
  where any device that may read the PC's files can save it. A file too large to save through the
  relay says so, to be saved on that PC instead.
  ([#5146](https://github.com/devswha/ovis/pull/5146), [#5180](https://github.com/devswha/ovis/pull/5180))
- On herdr-core 0.1.23 or later, a Claude Code or Codex pane that herdr-core lost (out of memory,
  a reboot, the core stopped) comes back on the same conversation instead of a bare shell, on Linux
  and macOS.
  ([#5192](https://github.com/devswha/ovis/pull/5192))
- While the Built-in browser is on, agents can drive it through Ovis itself, with no browser tool
  to download: the `ovis_browser_*` calls (open, snapshot, click, type, press, select, wait,
  screenshot, tabs, back, evaluate) are listed in the `ovis-agent` tools of every agent Ovis
  starts whose Browser tool is not None, Codex included, and an agent typed into an Ovis terminal
  on Linux or macOS uses them from its shell with `ovis browser`. Its tabs show under its pane in the Browser panel, where you can take
  control.
  ([#5204](https://github.com/devswha/ovis/pull/5204))
- Settings → Runtime has "Keep the last screen" on a PC whose terminals come from herdr-core 0.1.23 or
  later (Linux, macOS): a terminal that comes back after a crash shows what it showed before, under its new
  shell. It is the Herdr app's own `restore_screen` setting, so its terminals do the same. Off by default.
  ([#5191](https://github.com/devswha/ovis/pull/5191))
- An agent row's menu in the sidebar (its ⋯ or a right-click) now also offers the actions of the tab
  the agent sits in: **Move to workspace…**, **New tab with agent…**, **Rename tab** and **Close tab**,
  so an agent can be moved, renamed or closed without opening it first. A split tab's Close says how
  many panes it closes, and a tab holding a locked agent still offers no Close. Rows listed under
  their workspace (Settings → Appearance → Agents under workspaces) get the same menu, with the
  agent's own Pin, Lock, group and Mute alerts items.
  ([#5125](https://github.com/devswha/ovis/pull/5125) by @bjonathan)

### Changed
- Add a connection shows each thing in one place: the six-digit code under **Pair with a code**, made
  when you ask for it, a PC's address in the SSH tab, and in the Tailscale tab the PCs of your
  Tailscale login. The Tailscale tab no longer repeats the code with a second QR code, the address
  field, or the reminder that the phone needs Tailscale on. The setup guide's Tailscale way still
  shows this PC's Tailscale address as a QR code.
  ([#4998](https://github.com/devswha/ovis/pull/4998))
- On a phone or a tablet, Add a connection no longer draws a QR code for the device to scan off its
  own screen. The PC's address to copy and the pairing code stay.
  ([#4998](https://github.com/devswha/ovis/pull/4998))
- When this PC's account no longer exists and its own window is signed in to another one, Add a
  connection says in one line that the PC is moving to this account, instead of offering buttons for
  a move that is already under way. If that move cannot be made, the buttons come back.
  ([#4998](https://github.com/devswha/ovis/pull/4998))
- Plan limits read Antigravity's quota from its own CLI (`agy --print /usage`) only. Ovis no longer
  reads Antigravity's sign-in from the keyring or its token file, nor asks Google's quota service
  with it, as Antigravity's terms let only its own CLI use that sign-in. Its limits are no longer
  named by the account's email, Linux no longer needs `secret-tool` for them, and an Antigravity
  meter you had hidden shows once more after the update: hide it again to keep it hidden. One
  Antigravity meter stands for whichever Google account the CLI is signed in to.
  ([#5129](https://github.com/devswha/ovis/pull/5129))
- On a phone or tablet, a chat message's copy buttons (MD, TXT) and time no longer sit under every
  message: tap the message to show them, tap it again to hide them.
  ([#4980](https://github.com/devswha/ovis/pull/4980))
- The FAP page now links the public FAP spec (github.com/sisyphuslabs/fap) and Ovis answers as it
  says: `thread_close` of a child whose turn runs answers `turn_running` unless `force: true`
  (`graceful: true` waits for the turn), a call Ovis does not offer is `unsupported` with its name,
  an unknown parameter lists the ones the call takes, and a parameter sent as `null` counts as left
  out.
  ([#5130](https://github.com/devswha/ovis/pull/5130))
- Agent tools follow Sisyphus Labs' FAP spec: the MCP tools and `ovis agent call` are now
  `thread_create`, `thread_send`, `thread_read`, `thread_interrupt`, `thread_close`,
  `thread_rename`, `thread_set_model`, `thread_set_reasoning`, `thread_list`, `harnesses`,
  `devices` and `events`, answering `{kind: "ok"}` or `{kind: "error"}` with the spec's error
  codes, and every create and send gives a `watch_command` that wakes the caller when the turn ends.
  The earlier `agent_*` tools and `ovis agent <verb>` keep working for one release.
  ([#5075](https://github.com/devswha/ovis/pull/5075))
- A terminal open on a herdr-core PC no longer makes the server read the whole session several times a
  second for a scroll position herdr-core does not keep: the scroll bar's poll is answered at once and
  no longer reads every 250 ms while output scrolls, so Ovis and herdr-core use less CPU with terminals open.
  ([#5047](https://github.com/devswha/ovis/pull/5047))
- In the iPhone and iPad Home Screen app, a long press on a link in a chat or a Markdown file
  opens Copy link, Open link and Share link, as on Android, instead of selecting its words.
  ([#5025](https://github.com/devswha/ovis/pull/5025) by @Danipulok)
- Setting up a new PC no longer sends you to make an invite, which no Ovis app makes any more: the
  agent setup guide, the ovis-setup skill and INSTALL.md add the PC with your account id and a
  sign-in on any device. `ovis join` and the installers' `--join-file` stay for an invite line you
  already have, and their messages now point to `ovis login` (or `--add --account <id>`) instead of
  asking for a new invite.
  ([#5084](https://github.com/devswha/ovis/pull/5084))
- The key bar layout "All keys" is now called "Basic". The choice you made is kept.
  ([#5106](https://github.com/devswha/ovis/pull/5106))
- In Edit key bar, a mouse drags the phone's bar sideways to see the keys past its end, as a
  swipe does, and a wheel turns it too; a key of that bar is picked up by holding still or by
  pulling it up out of the bar.
  ([#5106](https://github.com/devswha/ovis/pull/5106))
- Settings → Terminal → Edit key bar is now a palette of keys over a phone that shows the real key
  bar. Hold a key and drag it onto the bar to add it where you drop it, drag along the bar to
  reorder, and drag it off the bar to remove it. A tap adds or removes a key too, a picked key has
  Move left, Move right and Remove buttons, and a keyboard moves keys with Shift and the arrow
  keys. Undo steps back through your changes, and keys you made (text keys, combinations) stay in
  My keys when they leave the bar.
  ([#5087](https://github.com/devswha/ovis/pull/5087))
- The key bar's mic and keyboard key stay at its right end on every layout while the other keys
  scroll sideways under a finger; Lean no longer squeezes its keys to fit the row.
  ([#5059](https://github.com/devswha/ovis/pull/5059))
- The Basic bar, like Lean, shows the Input line switch only while the input line is on; its
  Paste opens the input line with the clipboard's text. A Custom bar keeps the switch.
  ([#5059](https://github.com/devswha/ovis/pull/5059))
- A locked Ctrl, Alt or Shift on the key bar (two taps) shows a small lock on its key; one tap still
  only lights it for the next key.
  ([#5087](https://github.com/devswha/ovis/pull/5087))
- The key bar's arrow pad opens at the right edge, and while the pad, Quick replies or History is open
  the terminal moves up under it, so the cursor's row (an agent's prompt, the picked menu line) stays
  in sight.
  ([#5087](https://github.com/devswha/ovis/pull/5087))
- A Korean letter typed while the key bar's Ctrl or Alt is on is no longer typed: nothing is sent,
  the modifier stays on, and a note says to use the English keyboard or the key bar's ^C.
  ([#5087](https://github.com/devswha/ovis/pull/5087))
- The key bar's Show keyboard / Hide keyboard key now has the same keyboard icon on every layout
  (crossed out when a tap hides the keyboard), and the Input line switch has the input line's own
  icon, so the two no longer look alike.
  ([#5062](https://github.com/devswha/ovis/pull/5062))
- A link or a tapped alert that opens a pane while Settings is open now closes Settings, so the
  pane is shown instead of changing behind it. Settings stays open while one of its fields still
  holds text you typed, such as a memory note or a webhook address.
  ([#4986](https://github.com/devswha/ovis/pull/4986))
- The model panel is one tidy column: the models (with search only on long lists), then the reasoning levels as
  one row. On a phone it opens as a bottom sheet. A failed first read offers Try again, and a change that gets no
  answer within 15 seconds says so instead of spinning.
  ([#5089](https://github.com/devswha/ovis/pull/5089))
- Desktop taskbar, system tray, PWA and browser favicon icons now use a borderless monochrome
  transparent Ovis sheep mark (following the Codex desktop icon style) instead of a sharp-cornered
  navy square. On Windows and Linux, the running desktop app switches between light and dark ink to
  match the system taskbar theme, macOS uses a native monochrome menu bar template icon while
  keeping its rounded Dock icon, and browsers load an adaptive SVG favicon for light and dark tabs.
  ([#5098](https://github.com/devswha/ovis/pull/5098))
- A PC new in your account is now marked **New PC** only in Settings' list of the account's PCs. The
  sidebar no longer shows a **New PC** row with **I didn't add this**, and the top of the screen no
  longer shows the "New PC added to your account" notice. A new PC still never opens by itself.
  ([#4979](https://github.com/devswha/ovis/pull/4979))
- Each PC in the sidebar and in Settings → Devices and PCs says how it is reached, in a small word
  beside its name: Relay, Tailscale, Same Wi-Fi, SSH or Address. A PC added through the relay shows
  the way it is on right now, and its menu says "Tailscale, direct" or "Same Wi-Fi, direct" instead
  of always "through the relay". An SSH PC the signed-in account does not list is marked "Outside
  the account", and a press on that tag says how to bring it in.
  ([#5000](https://github.com/devswha/ovis/pull/5000))
- A PC's row in the sidebar has no buttons of its own any more: right-click its name (press and hold
  on a phone, or Shift+F10) for its menu, which now starts with New workspace. A press on the name
  still folds it. In Settings, removing a PC is in the same kind of menu on its row.
  ([#5000](https://github.com/devswha/ovis/pull/5000))
- An installed Ovis now runs as two processes instead of three: one small native launcher
  (`ovis-launcher`) replaces the two Bun helpers that kept the server running, saving about 66 MB of
  memory per PC. It starts the server, restarts it after a runtime switch, and puts in an update or
  rolls it back, as before; the server itself checks for and builds updates. Releases ship it for
  Linux, macOS and Windows with its own signed companion manifest, and `install.sh`, `install.ps1`
  and the herdr plugin's server install put a verified copy beside the server. Where it is missing,
  fails a check, or does not start, Ovis starts the way it did before.
  ([#5038](https://github.com/devswha/ovis/pull/5038))
- Settings groups its pages down the left, as T3 Code does, in a dialog a quarter larger. What
  concerns every agent is set by topic, each page listing the agents with their marks:
  Permissions, Models, Usage and Browser. Runtime shows this PC's herdr-core and herdr TUI and the
  move to herdr-core. Devices and PCs is now PCs & devices, and its More settings drops the access
  facts and the explanations. Usage draws each account's limits as bars.
  ([#5043](https://github.com/devswha/ovis/pull/5043))
- Settings opens with ⌘, in the Mac and desktop apps, as every Mac app's settings does, and Ovis for Mac
  lists **Ovis → Settings…** with it. ⌘⇧, still works, a browser tab keeps ⌘, for the browser's own
  settings, and Settings → Shortcuts changes or turns the key off as it does any other binding.
  ([#5033](https://github.com/devswha/ovis/pull/5033) by @jtoy)
- Settings on a phone no longer lists what a phone cannot use: Wheel scroll speed, Chat width,
  Show the sidebar on hover and the Shortcuts page. A window too narrow to open a file beside the
  pane no longer offers Open files.
  ([#4982](https://github.com/devswha/ovis/pull/4982))
- The Memory page and its waiting badge are hidden until agents get the notes; Settings →
  Experimental → Memory turns the page on for this device.
  ([#4982](https://github.com/devswha/ovis/pull/4982))
- Settings → Agent calls is a page of its own under Agents, listed where agents can call others (this
  PC on herdr-core). It used to sit at the top of Settings → Agents.
  ([#5071](https://github.com/devswha/ovis/pull/5071))
- Settings → Terminal shows the key bar layout on a phone-sized preview: choose Lean, Basic or
  Custom and see the bar over the keyboard as the phone draws it, sliding to reach every key. Edit
  key bar shows the same preview while you change the keys.
  ([#5071](https://github.com/devswha/ovis/pull/5071))
- Settings → Models lines the model and effort boxes up in two columns, names them, and offers the
  models an agent lists as a choice, with **Other model…** to type one. The list comes from the
  agent itself without opening a session: Codex's app server or the CLI's own model list (Grok,
  Command Code, Devin, Oh My Pi, Letta); Claude Code offers its aliases. Not on Windows yet.
  ([#5071](https://github.com/devswha/ovis/pull/5071))
- Settings pages are shorter: the line under each page's title and the grey sentences under rows
  that repeated the row's own description are gone. A row's description still shows when you rest
  the mouse on it or tap its name. Agents no longer says Installed under every agent.
  ([#4989](https://github.com/devswha/ovis/pull/4989))
- Previous tab and Next tab have default keys, ⌘⇧[ and ⌘⇧] (Ctrl+Shift+[ and ] off a Mac). On a Mac
  they are Chrome's, Brave's and Safari's own tab keys: a browser tab keeps them for its browser tabs,
  and the installed app's page gets them, so they step Ovis's tab strip there; off a Mac they step it
  in a browser tab too. A key another binding already has keeps working, and Settings → Shortcuts
  changes or turns either off.
  ([#5032](https://github.com/devswha/ovis/pull/5032) by @jtoy)
- Ovis no longer follows a signed list of your account's devices: no account had one turned on, so
  nothing changes for adding PCs or devices. `ovis add --confirm` is gone, `ovis status --json` no
  longer has `list`, and `ovis join` refuses an invite line that names a signed list. A PC that an
  Ovis from 0.5.10 to 0.5.13 pinned to such a list stays closed to its account's devices, and
  `ovis status --json` says why as `problem`.
  ([#5023](https://github.com/devswha/ovis/pull/5023))
- The More menu opens with the pane's path alone (and an omo goal when there is one): it no longer
  repeats the agent and title, the PC and workspace, the work time and transcript size, or how this
  device reaches Ovis.
  ([#4981](https://github.com/devswha/ovis/pull/4981))
- How many sessions wait for you is said in one place per screen: the sidebar's Inbox badge while
  the sidebar shows, otherwise the status bar or the dot on More. The folded Agents section no longer
  adds "N need you".
  ([#4981](https://github.com/devswha/ovis/pull/4981))
- A tab of one pane no longer lists Close pane beside Close tab, nor Clear pane name (Rename pane saved
  empty clears it), in its menu and in More.
  ([#4984](https://github.com/devswha/ovis/pull/4984))
- From 769px a lone pane under the header's tabs no longer draws its own `⋯` below the header's:
  its actions (split, zoom, bring a pane, rename and close the tab) are in the header's More.
  ([#4984](https://github.com/devswha/ovis/pull/4984))
- The key bar's Input line switch, Paste and Attach files are keys of the bar: Edit key bar moves
  them, takes them off and puts them back like any other key. Lean and Basic no longer show the
  Input line switch: add it in Edit key bar to keep it on the bar, or switch between Direct typing
  and Input line in Settings, Terminal, Terminal input mode. A custom bar saved before keeps it.
  ([#5137](https://github.com/devswha/ovis/pull/5137))
- A new device starts on the Lean key bar layout, and Restore defaults brings Lean back. A layout
  chosen before stays.
  ([#5137](https://github.com/devswha/ovis/pull/5137))
- The beta page's Mac download gives the desktop app's beta (Apple silicon) instead of the older
  Mac app.
  ([#5155](https://github.com/devswha/ovis/pull/5155))
- Agent state ages use the time herdr-core reports when available, including after an Ovis restart.
  ([#5153](https://github.com/devswha/ovis/pull/5153))
- The desktop app and **Install herdr-core** in Settings bring herdr-core 0.1.23 (was 0.1.17), with
  its fixes since: the core recovers from a full disk, a second core with another state folder no
  longer takes over the running one, PowerShell 7 and other programs under system PATH entries are
  found on Windows, and the core starts on older Linux with systemd 239. On macOS the app still ships
  the plain `herdr-core`, signed with the app, not the separate Herdr Core app. An app update moves
  the running core to 0.1.23 and keeps its terminals.
  ([#5153](https://github.com/devswha/ovis/pull/5153))
- Desktop app: an agent given the built-in browser (Settings → Browser) works only on its own tabs,
  through an endpoint on this computer that shows it nothing else. The agent also finds that endpoint in
  `OVIS_BROWSER_CDP_URL` (its key in the file `OVIS_BROWSER_TOKEN_FILE` names), so a browser tool of its
  own can use the same tabs. OmO can be given it too, and the Browser tool row says how many running
  agents have it. Blocked sites, the right panel and taking control work as before.
  ([#5143](https://github.com/devswha/ovis/pull/5143))
- Your other devices now ask once when a new device signs in to your account, instead of asking
  once per PC. An older device can block an unfamiliar sign-in even when no PC is open.
  ([#5167](https://github.com/devswha/ovis/pull/5167))
- Two PCs with the same name (two cloud VMs both called "cursor") are told apart in the sidebar and in
  My PCs by the start of their relay ID ("cursor · 0105"); nothing is renamed or hidden.
  ([#5167](https://github.com/devswha/ovis/pull/5167))
- An agent Ovis starts with the Ovis browser no longer needs Node.js: it drives the browser through
  Ovis's own `ovis-agent` tools (`ovis_browser_*`) instead of a Playwright MCP that npx downloads,
  also while agent tools are off, and keeps them when agent tools are turned off as it runs. Where
  Ovis has no way to tell an agent's terminal apart (Windows, Linux before 6.5, servers on the herdr
  runtime), Playwright MCP stays, and a browser tool npx would start is left out, with a line in
  Ovis's log, when neither the server nor the terminals find npx.
  ([#5211](https://github.com/devswha/ovis/pull/5211))
- Settings → Browser no longer shows a start command under an agent's browser tool: Ovis adds the
  tool only to an agent it starts (the built-in browser's with an address and token it fills in
  then), so a copied command did nothing. The row now says in one line who gets it: for the
  built-in browser, agents Ovis starts get it as tools and one typed in a terminal uses
  `ovis browser`; for Playwright MCP or Chrome DevTools MCP, only agents Ovis starts get it.
  ([#5202](https://github.com/devswha/ovis/pull/5202))
- Agent children Ovis starts (agent calls and ACP children) are kept by herdr-core: when the OS runs out of
  memory and stops every terminal, their panes come back as shells in place instead of vanishing.
  ([#5191](https://github.com/devswha/ovis/pull/5191))
- When herdr-core loses every terminal at once, Ovis tells you once for the PC ("all terminals stopped,
  likely out of memory") instead of a "terminal ended" alert for each pane.
  ([#5191](https://github.com/devswha/ovis/pull/5191))
- In the desktop app, the account's other PCs are listed in the sidebar like this PC: each folds
  open to show its workspaces, several can be open at once, and picking one no longer moves the
  whole window to that PC. PCs that are off gather in one small "N PCs off" row.
  ([#5193](https://github.com/devswha/ovis/pull/5193))
- A tab the selected pane's agent opens in the Ovis browser now shows itself in the right panel, as the
  live page, when the panel shows only the agents' tab cards; before, it was a small card to find and
  press. It never covers a file, a web page or another tab open there, and another pane's tab stays a
  card. The same goes for the browser a PC runs for its agents, on a wide window.
  ([#5220](https://github.com/devswha/ovis/pull/5220))
- Plan limits use Antigravity's `agy usage` command on CLI 1.5.22 and later. Older versions still use the CLI's `/usage` command.
  ([#5217](https://github.com/devswha/ovis/pull/5217))
- In the phone apps and app.ovis.sh, the other PCs you are paired with are listed in the sidebar
  like the PC you opened: each folds open to show its workspaces, up to three at once, and picking
  one no longer moves the whole page to that PC. A folded PC disconnects after two minutes, and
  every other PC disconnects while the app is in the background, to save data and battery.
  ([#5226](https://github.com/devswha/ovis/pull/5226))

### Removed
- The choice to sign into an existing account or create a new one on a first GitHub or Google sign-in
  whose email matches an Ovis account. The account service now joins such a sign-in to that account
  by itself, so Ovis no longer asks.
  ([#4993](https://github.com/devswha/ovis/pull/4993))
- The folder and branch line under the chat message box on a desktop is gone: the status bar under
  it and the sidebar already show the workspace and its branch.
  ([#4983](https://github.com/devswha/ovis/pull/4983))
- The key bar's More keys button and the second row it opened: the arrow pad covers the arrows,
  and | ~ / - are on the phone keyboard or can be added in Edit key bar.
  ([#5053](https://github.com/devswha/ovis/pull/5053))

### Fixed
- Leaving the account no longer counts a PC as reached when this device's link to it with the
  account key was still unanswered: the PC is named among those to revoke it on, and its pairing
  is kept.
  ([#4972](https://github.com/devswha/ovis/pull/4972))
- The web app's list of your account's PCs no longer shows the PCs of an earlier sign-in under a
  new one when another tab signs in as someone else: returning to the front page reads the new
  sign-in from an empty list, and an answer for the earlier sign-in that lands late clears its rows
  at once. Reading the sign-in no longer writes it on every read.
  ([#4961](https://github.com/devswha/ovis/pull/4961))
- An agent you reach only through a zsh or bash alias of its name (an old Claude Code install's
  `alias claude=~/.claude/local/claude`) is now offered and starts: Ovis reads where the alias points
  without running it, and on herdr-core starts that file with the chosen options.
  ([#4974](https://github.com/devswha/ovis/pull/4974))
- On herdr-core, an agent started in a new terminal whose login shell is slow to load (conda, oh-my-zsh)
  no longer fails with "MCP config file not found": the programs the shell runs while it loads are no
  longer taken for the agent ending, so the start waits for the agent instead of giving up early.
  ([#5079](https://github.com/devswha/ovis/pull/5079))
- Antigravity CLI (`agy`) tool and command approvals now appear as structured approval cards in
  Chat with one-tap choices, verbatim commands from its conversation database, and scope badges,
  instead of falling back to `↑`/`↓`/`Enter`/`Esc` key buttons.
  ([#4971](https://github.com/devswha/ovis/pull/4971) by @joaomoreno)
- **Antigravity (`agy`):** track background subagents (`invoke_subagent`) alongside background commands and timers, list running and recently ended tasks in the composer's Background tasks drawer, hold `Waiting` even when a turn rests between status reads, and render completed task/subagent notices as task-result cards in Chat.
  ([#5064](https://github.com/devswha/ovis/pull/5064) by @joaomoreno)
- Antigravity (`agy`) Chat no longer shows **Working…** forever after you deny a command or file edit, stop a
  reply with Stop, Esc or Ctrl+C, or run `/compact`: the turn Agy ends there now ends in Chat too.
  ([#5009](https://github.com/devswha/ovis/pull/5009))
- Antigravity CLI (`agy`) 1.5.19 file creations and edits now ask in Chat with an approval card (the file, its diff and
  agy's own choices) instead of showing no card while agy waits in the terminal. A command asked after a plan or other
  artifact exists (its hint adds `ctrl+r Review`) gets its card too.
  ([#5013](https://github.com/devswha/ovis/pull/5013))
- Completed Antigravity replies in Chat now clear their unread finish state and fold intermediate
  work blocks without switching to the terminal view.
  ([#5121](https://github.com/devswha/ovis/pull/5121) by @imurfutur3)
- Antigravity Chat no longer falls back to Terminal on macOS when the foreground process is named
  `antigravity` instead of `agy`.
  ([#4945](https://github.com/devswha/ovis/pull/4945) by @flyingcrp)
- Antigravity (`agy`) tool calls in Chat now render clickable file links, edit diffs, line ranges,
  and linked command paths for PascalCase tool arguments (`Path`, `AbsolutePath`, `TargetFile`,
  `CommandLine`, `Target`/`Replacement`, `Content`, `StartLine`/`EndLine`), and display raster
  `media` images attached to `GENERIC` tool-result steps as thumbnails backed by a session-scoped
  image reader.
  ([#5016](https://github.com/devswha/ovis/pull/5016) by @osen77)
- Antigravity's question card is no longer offered once agy has exited or been suspended to a shell
  that left its last question on screen, so an answer can no longer press Enter in that shell.
  ([#4967](https://github.com/devswha/ovis/pull/4967))
- Antigravity (`agy`) 1.5.19 questions: an answer typed in Chat's **Or type your own answer** box reaches agy again.
  Agy 1.5.19 draws its write-in field without the `> ` mark Ovis looked for, so the card typed nothing and left agy
  waiting.
  ([#5010](https://github.com/devswha/ovis/pull/5010))
- On an Android phone, a keyboard that composes the word it already typed again (Samsung Keyboard checks
  each word on space, and goes on from an English word into Korean) no longer shows that word a second time
  after the cursor in the terminal.
  ([#5111](https://github.com/devswha/ovis/pull/5111))
- On Linux and macOS, an agent started before Ovis restarted is heard again after the restart: its
  approval cards show and an agent's child in a terminal (OmO above all) ends its turns, where its
  hook used to go unanswered until the agent itself was started again. Agents started by a build
  before this one are not taken up.
  ([#5112](https://github.com/devswha/ovis/pull/5112))
- Desktop app: turning on the built-in browser now also opens web links in it, unless a browser
  for links was already chosen in Settings. Before, links kept opening in the system browser until
  "Browser for links" was changed as well.
  ([#4996](https://github.com/devswha/ovis/pull/4996))
- A chat link whose address is wrapped in angle brackets, as Codex writes a path with a space in it
  (`[report.md](</home/u/My Project/report.md>)`), now opens that file instead of showing as text,
  and `[x](<a.md>)` no longer opens a path with the brackets in it. A link to a Windows path that
  starts with a drive (`C:\work\a.md`, `C:/work/a.md`) opens that file too, instead of showing only
  its label.
  ([#5057](https://github.com/devswha/ovis/pull/5057) by @bonecool999)
- **Chat:** show `Waiting for background tasks…` at the bottom of the transcript while a pane is at rest awaiting background work (`background_wait`), so turns waiting on background commands or subagents no longer look finished in Chat view.
  ([#5066](https://github.com/devswha/ovis/pull/5066) by @joaomoreno)
- Chat: the browser's find (Ctrl+F) now reaches the hidden lines of a folded code block and unfolds
  it, and Show less on a code block at the end of the chat keeps you at the end, as a folded tool
  output already did.
  ([#4991](https://github.com/devswha/ovis/pull/4991))
- In a long chat on a slow device, text already on screen no longer jumps when a PageUp or fast
  scroll up brings in rows the chat measures a moment later: the chat keeps a row you were already
  reading in place, not the first newly drawn row.
  ([#4953](https://github.com/devswha/ovis/pull/4953))
- A chat message queued behind one whose agent then exits to the shell no longer stays
  queued forever: once no new turn shows within the start timeout, it is held for you to review
  and send.
  ([#4978](https://github.com/devswha/ovis/pull/4978))
- Recover unsent text keeps two held messages with the same words as two items when storage
  refused them and herdr was then replaced, instead of folding them into one.
  ([#4978](https://github.com/devswha/ovis/pull/4978))
- A Chat message to Claude Code is no longer typed into a dialog the terminal shows (`/model`'s list,
  `/add-dir`'s confirmation) also on a short pane whose older input box is still in view above it,
  under a herdr-core launcher, in a `claude attach` client, and (on Linux) with a relative `CLAUDE_CONFIG_DIR`.
  ([#4954](https://github.com/devswha/ovis/pull/4954))
- A queued Chat message that waited because Claude Code had a dialog open is now sent within a few seconds of
  the dialog closing, instead of waiting for the agent's next status change.
  ([#5007](https://github.com/devswha/ovis/pull/5007))
- The chat's model pill on a Claude Code pane no longer says "Could not read the agent's models:
  internal error" when Claude Code does not list its models to Ovis (it fails to start or answers
  too late): the pill says to pick the model in Claude's terminal with /model instead, and a pane
  whose conversation cannot be read yet still lists Claude's models.
  ([#5134](https://github.com/devswha/ovis/pull/5134))
- Earlier Claude Code sessions longer than 64 KiB now keep their `customTitle`, `aiTitle`, and
  `summary` titles by reading a bounded 64 KiB tail window, and an explicit `customTitle` is no
  longer overwritten by a later `aiTitle` or compaction `summary`.
  ([#5123](https://github.com/devswha/ovis/pull/5123) by @osen77)
- With strict mode on, starting Ovis from its other state folder no longer signs out a phone that was
  approved on this PC's screen, in either folder.
  ([#4987](https://github.com/devswha/ovis/pull/4987))
- The "a new device was added" notice for a device paired with a pairing code on a PC with no
  Ovis account now goes away once seen, instead of coming back on every page load.
  ([#5041](https://github.com/devswha/ovis/pull/5041))
- Chat now shows a fresh Codex pane's conversation by its last turn in a folder with more than 32
  Codex threads, when Codex holds that thread loaded. It also does so next to an older thread of the
  folder whose last turn ended on a very long tool output. Before, both kept the pane on
  "Conversation unavailable". When the thread still cannot be proven, the pane stays in the terminal.
  ([#4964](https://github.com/devswha/ovis/pull/4964))
- Chat now shows a new Codex conversation in a folder whose older conversations Codex has compressed
  (`.jsonl.zst`), instead of it staying in the terminal.
  ([#5001](https://github.com/devswha/ovis/pull/5001))
- On phones connected to herdr-core, slow drags send wheel reports sooner to fullscreen Codex and Claude Code, one per row of finger travel. herdr and other remote apps keep their existing wheel step.
  ([#5063](https://github.com/devswha/ovis/pull/5063))
- Flings in fullscreen Codex and Claude Code stop before their last few one-row steps become isolated jumps. Flings on herdr's three-row step glide as before.
  ([#5063](https://github.com/devswha/ovis/pull/5063))
- On a phone or any touch screen, tapping the context ring beside the model in the message box now
  shows how much context is left and the token counts (`Context 44% left · 151k of 272k tokens`).
  It showed only on hover or keyboard focus before, which a touch screen has neither of. A tap
  outside it, Escape or typing hides it again, and the tap does not close the keyboard.
  ([#5096](https://github.com/devswha/ovis/pull/5096))
- Typing in the composer no longer forces a layout on every keystroke: a burst of characters is
  measured once per animation frame, so the box keeps up with fast typing and pasting.
  ([#4950](https://github.com/devswha/ovis/pull/4950) by @pt-act)
- herdr-core: when the core does not answer a terminal's detach within 10 seconds, Ovis drops its
  connection to the core and reconnects. Before, it could attach again while the core still held the
  old view, which kept that view's size until the next key press.
  ([#4969](https://github.com/devswha/ovis/pull/4969))
- Closing a reply comment's form no longer overwrites the draft being edited in another split of the same pane, and
  closing it no longer brings back a comment just saved in the other split.
  ([#4988](https://github.com/devswha/ovis/pull/4988))
- A stored appearance with valid dark and light themes but no valid theme choice follows the system again, instead
  of booting dark.
  ([#4988](https://github.com/devswha/ovis/pull/4988))
- On a touch screen, tapping a split pane's title picks the pane without raising the on-screen keyboard.
  ([#4988](https://github.com/devswha/ovis/pull/4988))
- Desktop app on Linux and Windows: pressing Alt by itself no longer shows the hidden menu bar and
  sends the next keys to it, so a terminal's Alt keys reach the pane. The menu's commands keep
  their shortcuts (Ctrl+R, Ctrl+Q, zoom, F11), and Open in Browser and Quit stay in the tray.
  ([#4938](https://github.com/devswha/ovis/pull/4938))
- An attached FAP agent's late frame (one naming another turn by `turn_id`, or one written before
  it acknowledged the prompt) no longer ends or fills the turn after it.
  ([#5101](https://github.com/devswha/ovis/pull/5101))
- Typing into a pane over the HTTP input and keys routes now hands an agent's child session there to you, as
  the chat and the terminal do, so its parent agent stops sending to it.
  ([#5051](https://github.com/devswha/ovis/pull/5051))
- A chat message sent from the queue once the agent is free now gets its turn and receipt, as a message
  sent at once does.
  ([#5051](https://github.com/devswha/ovis/pull/5051))
- An attached FAP agent's turn no longer hangs when it ends with a status Ovis does not know or
  answers a prompt or a steer with an odd ack: the turn ends as an error, the prompt is refused and
  the steer declined, as the spec says.
  ([#5130](https://github.com/devswha/ovis/pull/5130))
- An agent's child in a terminal (OmO above all) no longer keeps a finished turn open while its own
  background job runs: the turn ends as soon as the agent's hook tells it, so messages queued behind
  it go at once. A turn whose hook says the child began it by itself (OmO woken by its background
  work) is now told and ended as a turn of its own, and the queue waits for it.
  ([#5110](https://github.com/devswha/ovis/pull/5110))
- The folder trust Antigravity CLI (`agy`) and Devin ask for at start in a new folder now shows in
  Chat as a trust card in your language, with the folder, **Trust this folder** and **Cancel (exit)**,
  the row under the agent's cursor highlighted, instead of `↑`/`↓`/`Enter`/`Esc` key buttons.
  ([#5085](https://github.com/devswha/ovis/pull/5085))
- herdr-core discovery finds hc in a Linux folder whose ACL raises its mask (or that has a default
  ACL) when nobody else can write it, instead of refusing it as group-writable.
  ([#4976](https://github.com/devswha/ovis/pull/4976))
- On macOS, looking for herdr-core no longer stalls the server every five minutes re-reading each
  folder's ACL: an answer is kept until the folder changes.
  ([#4976](https://github.com/devswha/ovis/pull/4976))
- On Windows, the hc that discovery checked is the one that runs: a link on the way to it can no
  longer be repointed after the check.
  ([#4976](https://github.com/devswha/ovis/pull/4976))
- On herdr-core, a new workspace started with the Directory field left empty, or a split of a pane that
  reports no folder, opens in your home folder instead of Ovis's install folder (`%LOCALAPPDATA%\ovis\bin`
  on Windows). Reported in #5074.
  ([#5076](https://github.com/devswha/ovis/pull/5076) by @theluckystrike)
- On a herdr-core server, a tab created with no folder given, in a workspace whose first pane's
  folder was removed (a deleted worktree), starts its shell at home instead of failing to start,
  as a split already did.
  ([#5026](https://github.com/devswha/ovis/pull/5026) by @Danipulok)
- A Hermes conversation shows each call of a batched `tool_call` (Hermes' bridge to the tools it
  loads when called, such as `todo_list`) as its own tool row with its name, summary and result, where
  it showed a stack of rows named `tool_call`.
  ([#5060](https://github.com/devswha/ovis/pull/5060) by @hs1662)
- A finished Hermes pane's done marker clears once you have read the chat: the conversation marks a
  turn's answer, the reply Hermes recorded as ending on the model's stop, as the other agents' do.
  ([#5060](https://github.com/devswha/ovis/pull/5060) by @hs1662)
- On rounded-screen iPhones in portrait, the chat input card keeps an even gap from the screen's
  side, corner and bottom edge, its corners rounded to follow the display's (back to the standard
  card corner above the soft keyboard).
  ([#5105](https://github.com/devswha/ovis/pull/5105) by @joaomoreno)
- Direct terminal typing on iOS Safari with third-party keyboard extensions (such as Doubao, Sogou,
  or Gboard) no longer drops characters or punctuation edits when `beforeinput` and `input`
  arrive in a later IPC turn after `keydown` (`keyCode: 229`).
  ([#5017](https://github.com/devswha/ovis/pull/5017) by @osen77)
- The trial join (fleet preview) runs from a temporary folder whose path holds a backslash, where the
  line and the kit's check refused it as a kit that is not the one the line is for.
  ([#4973](https://github.com/devswha/ovis/pull/4973))
- Running the trial join again says that the earlier install stays, stopped, when copying the kit's
  programs or writing its files fails, and an undo that cannot stop two background servers gives a
  command to look at each of them.
  ([#4973](https://github.com/devswha/ovis/pull/4973))
- On a short screen, such as a flip phone's cover screen with its keyboard up, the key bar's arrow
  pad shrinks to fit above the bar instead of covering it.
  ([#5070](https://github.com/devswha/ovis/pull/5070))
- Key bar keys now work while the phone keyboard is still composing a word (a Korean syllable half
  typed): the word goes to the terminal first, once, then the key, and the keyboard stays up. They
  used to do nothing until the word was finished.
  ([#5087](https://github.com/devswha/ovis/pull/5087))
- A Ctrl or Alt held on the key bar now applies to letters from a phone keyboard that composes even
  English words (predictive text), so a locked Ctrl and c, c, c sends Ctrl+C three times instead of
  typing "ccc".
  ([#5087](https://github.com/devswha/ovis/pull/5087))
- With My keys full, removing a key of your own from the key bar or restoring the default bar no
  longer silently deletes the oldest of your saved keys: the change is not made and the status line
  says to delete one first. A key made in New key while the bar is full is now kept in My keys.
  ([#5106](https://github.com/devswha/ovis/pull/5106))
- A line picked from the key bar's History goes into the input line with the caret after it, so
  typing continues the line instead of going in front of it.
  ([#5087](https://github.com/devswha/ovis/pull/5087))
- An Ovis updated in Settings from a version before the native launcher now runs as two processes
  too: right after the update, and on every later start, the update's own launcher takes over from
  the older Bun helpers, and the older version's Stop still stops it. Where that launcher cannot start, Ovis keeps running the way
  it did before.
  ([#5044](https://github.com/devswha/ovis/pull/5044))
- maki's and kimi's "Waiting for input" card no longer ignores a menu selection marked with spinner
  frames: only their recorded tool and status rows are read past a turning spinner, so an answer
  never lands on a row the card did not show.
  ([#4966](https://github.com/devswha/ovis/pull/4966))
- A Mermaid diagram shown recently (the last 64) that is scrolled back into view in the chat is
  drawn at once at its own height, instead of showing its code for about half a second while the
  row jumps.
  ([#5115](https://github.com/devswha/ovis/pull/5115))
- The wheel and trackpad scroll a pi pane on a native Windows PC again. herdr keeps no history for
  pi's full-screen view there, so the wheel now goes to pi itself (#5015).
  ([#5021](https://github.com/devswha/ovis/pull/5021) by @junyeong-nero)
- A PC whose account no longer exists (it was deleted, or joined into the account of the same email) now moves by
  itself into the account you are signed in to on that PC, and shows up in your PC list. **Move this PC to this
  account** no longer waits for ever in that case. A PC in another person's account is never moved this way.
  ([#4956](https://github.com/devswha/ovis/pull/4956))
- An OmO pane's Chat no longer shows `not_found` now and then on a Mac that has been up for days: the
  small drift of its estimated boot time no longer makes Ovis take the pane's own session record for
  another boot's.
  ([#5049](https://github.com/devswha/ovis/pull/5049) by @Noobear)
- omp questions answer from Chat again: a typed Other answer is accepted in omp 18, and omp 19 shows a
  question asked in the older list form with its clean options and descriptions.
  ([#5113](https://github.com/devswha/ovis/pull/5113) by @pt-act)
- A password typed at a terminal's prompt right after the terminal was resized is no longer kept in
  a draft when the connection is down: a screen still being redrawn can no longer make Ovis think the
  prompt went away.
  ([#5095](https://github.com/devswha/ovis/pull/5095))
- When a PC install fails and Ovis starts the old server again (Settings -> Experimental), it no
  longer leaves that server running beside a new one that came up meanwhile, and it stops talking to
  the PC once Ovis quits.
  ([#4959](https://github.com/devswha/ovis/pull/4959))
- Android app: a PC opened after an earlier address check ended while the app was in the background
  now gets the full 20 seconds to answer, not 5.
  ([#4958](https://github.com/devswha/ovis/pull/4958))
- iPhone app: when nothing listens at a PC's address, the error page now says Ovis has to run on the
  PC, as the Android app's does.
  ([#4958](https://github.com/devswha/ovis/pull/4958))
- On a phone, jumping back two steps at once (a long-press on Back) with a menu open over the
  workspace drawer no longer writes the earlier pane's address onto the drawer's step, so a reload
  or Back and Forward there shows the pane you were on.
  ([#4952](https://github.com/devswha/ovis/pull/4952))
- A shared setting changed right after another change was taken back now waits its own short moment before it is
  saved, and a save waiting as the connection drops waits for it to come back instead of going once anyway.
  ([#4957](https://github.com/devswha/ovis/pull/4957))
- When the relay connection to a PC drops for more than ten seconds, the phone no longer puts a red
  "Can't reach the PC" card over the workspace list: a small dot beside that PC's name says it,
  and tapping it shows what the reconnect found (the relay answered but the PC did not, or this
  device reached no relay) with when it was checked, and Retry.
  ([#5005](https://github.com/devswha/ovis/pull/5005))
- The lost-connection mark now goes away as soon as the PC's list arrives over the restored
  connection, instead of lingering on a busy PC until a full read happened to finish first.
  ([#5005](https://github.com/devswha/ovis/pull/5005))
- A phone you removed in Settings → Devices and then paired again with a code connects again over
  Tailscale: pairing it lets its Tailscale device back in (logged as an Allow), where before its
  terminal was cut off on every reconnect. Another pairing of that phone made before the removal now
  stays out on every request, and the PC's own screen asks whether to allow it.
  ([#5027](https://github.com/devswha/ovis/pull/5027))
- A setting's explanation that was already scrolled when it came to lie over a control no longer shows its covered part from the top.
  ([#4995](https://github.com/devswha/ovis/pull/4995))
- In Settings, a search or a click elsewhere while a page is still loading no longer has its focus taken away when that page arrives.
  ([#4999](https://github.com/devswha/ovis/pull/4999))
- Closing Settings opened from a link to one of its pages no longer leaves that page's address
  behind, so a reload afterwards stays on the pane instead of opening Settings again.
  ([#5094](https://github.com/devswha/ovis/pull/5094))
- On a slow device, reloading the page with Settings open no longer leaves the address naming
  Settings and stops it from following the chat you open.
  ([#5011](https://github.com/devswha/ovis/pull/5011))
- With Agents under workspaces on, a pinned or filtered repository row's menu now folds the agents the row folds, and
  New tab with agent… there no longer leaves the new agent hidden. Folding a row's agents no longer starts loading a
  conversation, and under a filter the row's expanded state and arrow keys follow its shown agents.
  ([#4962](https://github.com/devswha/ovis/pull/4962))
- On supported agents the sidebar shows work as soon as a send is confirmed, without waiting
  for the terminal's first status report or changing which answers count as unread.
  ([#5086](https://github.com/devswha/ovis/pull/5086))
- With Agents order set to Waiting first, an agent that starts waiting for you while the pointer or the
  keyboard focus is in the Agents list no longer stays hidden under the closed "+N resting" line: it
  shows under the line at once, and moves up with the others once the pointer and the focus leave.
  The line counts the rows it still holds.
  ([#5092](https://github.com/devswha/ovis/pull/5092))
- On a short phone, a long agent title or workspace path no longer pushes a row menu's actions and
  Cancel off the screen: the top of the sheet scrolls instead of growing, by touch, wheel or
  keyboard.
  ([#5092](https://github.com/devswha/ovis/pull/5092))
- Stop on a terminal agent that is waiting for an answer (a dialog or question open in its terminal)
  no longer presses the Stop key over it, where Codex read Esc as "No": it says to answer it first.
  ([#5086](https://github.com/devswha/ovis/pull/5086))
- A new tab that reuses a closed tab's number no longer opens its rename with the closed tab's unfinished name.
  ([#4992](https://github.com/devswha/ovis/pull/4992))
- In the terminal, Alt with a letter (Alt+K and the like) now reaches a program that asked for
  xterm's modifyOtherKeys level 2, such as Pi with gentle-shell, the way Ghostty and xterm send it,
  so its Alt shortcuts work. Other programs still get ESC before the letter, and Option+Left/Right
  on a Mac still move by word. Not covered yet: a mirrored pane (Windows, or a PC without the PTY
  host) still sends ESC before the letter.
  ([#4937](https://github.com/devswha/ovis/pull/4937))
- A terminal swipe that turns back just before the finger lifts now glides the new way, not the
  way it went before the turn.
  ([#4960](https://github.com/devswha/ovis/pull/4960))
- The tap that stops a terminal swipe's glide no longer clicks the terminal: it does not raise the
  keyboard or send a mouse click to the program.
  ([#4960](https://github.com/devswha/ovis/pull/4960))
- A terminal swipe's glide no longer goes on scrolling when you come back to a page you put away
  mid-glide.
  ([#4960](https://github.com/devswha/ovis/pull/4960))
- Typing straight into the terminal with a Chinese input method on a Mac no longer sends a half-width
  character where the input method gave a full-width one (the closing ” of “” came out as ").
  ([#5124](https://github.com/devswha/ovis/pull/5124))
- Typing straight into the terminal with an input method that pairs symbols (WeType, Sogou) now
  types between the （） it puts in, as the input method shows, instead of after it, and no longer
  drops the word typed there.
  ([#5133](https://github.com/devswha/ovis/pull/5133))
- On herdr-core, a terminal's history now scrolls smoothly: a trackpad or a finger moves the text
  pixel by pixel instead of a row (or three) at a time, a mouse wheel notch glides over a few
  frames, and the view settles on a whole row a moment after the last move. A wheel notch goes as
  far as before.
  ([#5031](https://github.com/devswha/ovis/pull/5031))
- The native TUI refreshes its terminal list after a temporary read failure without reconnecting.
  ([#5092](https://github.com/devswha/ovis/pull/5092))
- An agent's child session that a person closes in Ovis is recorded as that person's close, and the
  agent that opened it stops tracking it at once, instead of keeping it until the agent closes it.
  ([#5086](https://github.com/devswha/ovis/pull/5086))
- A PC taken out of its account and added back to the same account without a restart no longer gets
  its devices' old account links back from its other state folder at the next start.
  ([#4987](https://github.com/devswha/ovis/pull/4987))
- Screen readers announce a refused herdr update retry once, not again with the failed update's output, and no longer announce an update that needs a restart as an alert.
  ([#5006](https://github.com/devswha/ovis/pull/5006))
- A source install started from the folder of the update it runs (an `ovis start` pointed there)
  updates again from Settings, instead of saying it runs from an update's folder: the start finds the
  source checkout that update was built from and runs that.
  ([#5114](https://github.com/devswha/ovis/pull/5114))
- After an update to a beta, Settings and the page show the beta's version (v0.5.14-beta.5), not the
  release before it.
  ([#5114](https://github.com/devswha/ovis/pull/5114))
- Checking for updates no longer fails with "git timed out" when the release tags take more than
  30 s to download, as the first check of a shallow source checkout on a slow link does: the tag
  fetch now has five minutes.
  ([#5092](https://github.com/devswha/ovis/pull/5092))
- Subscription usage: an account signed in on several PCs now shows its latest numbers on every PC's page, with a small "Read on <PC>" note, instead of each PC's own older reading.
  ([#4997](https://github.com/devswha/ovis/pull/4997))
- On Windows, the installer now moves a herdr plugin switched to herdr-core in Settings to herdr-core
  also when the plugin's settings name their own `OVIS_STATE_DIR` or `PORT`. Before, it kept the
  plugin and kept asking to switch in Settings.
  ([#5046](https://github.com/devswha/ovis/pull/5046))
- Starting herdr in a Windows desktop session uses a hidden launcher instead of leaving an empty
  terminal window open for the lifetime of the server. Where Windows Script Host is turned off or
  blocked, herdr still starts, with the window as before.
  ([#5034](https://github.com/devswha/ovis/pull/5034) by @Kinetic27)
- On Windows, Chat can now show an omp conversation without a session path from herdr when the pane's omp process holds the transcript open.
  ([#5126](https://github.com/devswha/ovis/pull/5126))
- Windows omp chat refreshes do less work when the pane stays on the same session.
  ([#5139](https://github.com/devswha/ovis/pull/5139))
- Ovis for Windows' Start no longer cuts off a server that is still coming up (started by herdr or a
  terminal moments before): its stop asks the server again once it has its turn, and leaves one that
  answers running.
  ([#4968](https://github.com/devswha/ovis/pull/4968))
- Ovis for Windows' Start also clears a recorded Ovis server that hangs while herdr is not running,
  instead of ending on "Not running" with no error.
  ([#4968](https://github.com/devswha/ovis/pull/4968))
- On Windows, `ovis stop` tells a recorded pid that another program now holds ("Ovis is not running
  (pid N now belongs to another process)", which Start goes on from) apart from a process it could
  not identify, which is reported as a failed stop, and it ends the server only through a handle
  whose creation time is the one it checked.
  ([#4968](https://github.com/devswha/ovis/pull/4968))
- A chat message to a pane on herdr-core 0.1.20 or newer no longer fails after 10 seconds while text
  typed in that terminal is still unsent, only to be typed there later. After a few seconds Ovis asks
  herdr-core to drop the message. Once herdr-core confirms it was dropped, the chat says to send or
  clear the text in the terminal first, and nothing is typed later. A message herdr-core had already
  begun typing is reported as sent.
  ([#5142](https://github.com/devswha/ovis/pull/5142))
- On herdr, Claude Code's input cursor and other reverse-video cells show again on a light theme:
  they are drawn in the theme's colours instead of white.
  ([#5140](https://github.com/devswha/ovis/pull/5140))
- Terminals draw again on the regional copy of the hosted app (`app-ap.ovis.sh`): its web server sent
  a policy from when it was set up, which did not let the terminal's WebAssembly start. It now
  sends the policy of the release it serves, as `app.ovis.sh` does.
  ([#5176](https://github.com/devswha/ovis/pull/5176))
- Two PCs of one name in your account no longer look the same in Manage account and Settings →
  PCs & devices: each shows the start of its relay ID after its name ("Desk · 29c6"), as the sidebar
  does, and every Remove confirm names the PC with it, so the right one is removed.
  ([#5188](https://github.com/devswha/ovis/pull/5188))
- The new-agent list on a Mac (and Linux) desktop app no longer leaves out Claude Code or another agent
  that only `~/.zshrc` puts on the PATH (nvm's npm, for one) when that profile takes more than 2 s to
  load: Ovis now waits up to 10 s for it, and reads it again later instead of keeping a slow first
  read until Ovis restarts.
  ([#5199](https://github.com/devswha/ovis/pull/5199))
- An agent started from Ovis on Windows gets the Ovis browser it was given: the start no longer left it out, and
  herdr listing the new pane before it sees the agent no longer takes the browser back.
  ([#5205](https://github.com/devswha/ovis/pull/5205))
- A FAP `thread_create` or `thread_send` with `content` blocks answers `unsupported`, as the spec asks.
  ([#5211](https://github.com/devswha/ovis/pull/5211))
- Chat font size and File text size now go down to 9px instead of stopping at 11px; the message
  box with a mouse keeps its 11px minimum.
  ([#5179](https://github.com/devswha/ovis/pull/5179) by @odfalik)
- Interface and Terminal font size also accept 9px; defaults and maximums are unchanged.
  ([#5179](https://github.com/devswha/ovis/pull/5179) by @odfalik)
- While an answer streams into Chat, a half-written `**bold**`, `~~strike~~`, `*italic*`, inline
  code or link no longer flashes as raw `**`, backticks or `[words](` until it closes: the last line
  is drawn as it will read once whole. What is copied, and the finished answer, stay exactly as the
  agent wrote them.
  ([#5200](https://github.com/devswha/ovis/pull/5200))
- With herdr-core on Linux and macOS, restarting Ovis (or the desktop app) no longer moves what you
  were typing to "Recover unsent text" or switches every pane back to Terminal: the draft stays in the
  message box and the chat stays open. Windows and another PC's terminals reached through herdr-core
  keep the earlier behaviour.
  ([#5197](https://github.com/devswha/ovis/pull/5197))
- An agent that calls a new Codex now gets its question to that Codex; before, the new Codex started but never received it.
  ([#5186](https://github.com/devswha/ovis/pull/5186))
- A herdr-core someone else started with a stray `NO_COLOR` (an agent's `hc server start`) is restarted
  once with colour on and the login shell's PATH when Ovis starts, where herdr-core 0.1.20 or later
  allows it; its programs keep running.
  ([#5191](https://github.com/devswha/ovis/pull/5191))
- A Markdown task list's checkboxes in the chat are no longer cut off on the left.
  ([#5182](https://github.com/devswha/ovis/pull/5182) by @ricardofelixb)
- On Windows, Settings → Terminal runtime → Switch and restart restarts Ovis again: once Ovis had run for a few
  seconds, its launcher no longer heard the switch (or an update to install), and Settings then said Ovis did not
  answer although it did. Settings now tells a restart it could not confirm from Ovis not answering.
  ([#5205](https://github.com/devswha/ovis/pull/5205))
- On a phone or a narrow window, More → Browser now opens the agents' tabs of the PC's own browser:
  watch a tab over the whole screen and take control of it, as a wide window does beside the pane.
  ([#5190](https://github.com/devswha/ovis/pull/5190))
- A file picked on Android for a page you control in the PC's browser now reaches the page: the
  picker was opened a second time while it was up, which dropped the file.
  ([#5190](https://github.com/devswha/ovis/pull/5190))
- Scanning a PC's sign-in QR code with the Ovis app's scanner now says that the code signs a PC in
  to an account and is for the phone's camera, instead of opening the sign-in page as if it were a
  PC (iOS) or saying the address is not Ovis (Android).
  ([#5213](https://github.com/devswha/ovis/pull/5213))
- Double-clicking Chinese or Japanese in the terminal selects one word instead of the whole run up to
  the next space. Korean, English, paths and links select as before.
  ([#5196](https://github.com/devswha/ovis/pull/5196))
- Double-clicking a word that wraps onto the next row after a wide character (Korean, Chinese,
  Japanese) selects the whole word, not just the part on one row.
  ([#5196](https://github.com/devswha/ovis/pull/5196))
- On Windows, Chat shows a Codex conversation whose answers are short ("done", one word) too: it is found by the
  rollout the pane's Codex holds open, not only by a long answer on screen.
  ([#5205](https://github.com/devswha/ovis/pull/5205))
- On Windows, restarting or updating Ovis no longer closes the terminals and agents in a
  herdr-core session that Ovis started.
  ([#5205](https://github.com/devswha/ovis/pull/5205))
- The Windows installer stops the previous Ovis server when switching install modes and no longer
  mistakes that server's response for the new install starting.
  ([#5205](https://github.com/devswha/ovis/pull/5205))
- Rerunning the Windows installer without a release ref no longer replaces a beta or a newer
  installed release with an older stable release.
  ([#5205](https://github.com/devswha/ovis/pull/5205))
- The desktop app's tree of the account's PCs, and any device signed in to the account, now show the agents' tabs of
  the browser a PC runs for them: their cards, the live view, Take control and the files a held tab asks for. The PC
  refused those requests to an account-joined device, so the right panel stayed empty for that PC.
  ([#5221](https://github.com/devswha/ovis/pull/5221))
- After updating to a beta, `/api/health`, `ovis --version` and `ovis status` name the beta's own version, as
  Settings → About does, instead of the release before it (and so do the version told over the relay, to telemetry,
  and the check that another PC's offered release is not newer than this app).
  ([#5223](https://github.com/devswha/ovis/pull/5223))
- Switching models from chat confirms Claude Code's model-switch prompt when a conversation already has history.
  ([#5189](https://github.com/devswha/ovis/pull/5189))
- Codex 0.172 and 0.173 get approval cards and exact turn ends again: Ovis connected to Codex's own
  server only up to 0.171 and read newer versions from the screen without a word. A Codex version
  outside the measured ones is now named in the server's log.
  ([#5201](https://github.com/devswha/ovis/pull/5201))
- Chat shows a Stopped divider after an interrupted Codex turn.
  ([#5189](https://github.com/devswha/ovis/pull/5189))
- Codex approval cards show the whole wrapped command prefix, including the filename.
  ([#5189](https://github.com/devswha/ovis/pull/5189))
- Coming back to the desktop app after using another app no longer flashes an old screen and then
  drops you on this PC with "That link's PC is not set up here": the account's PCs open in the
  sidebar stay connected for 10 minutes while the window is hidden or covered, and after a longer
  absence the pane you were on waits, marked as reconnecting, until its PC is back.
  ([#5225](https://github.com/devswha/ovis/pull/5225))
- A newly started OmO, gjc, DeepSeek Harness or Command Code takes chat messages right away on herdr-core, instead of refusing them for about a minute as text typed in its terminal.
  ([#5189](https://github.com/devswha/ovis/pull/5189))
- An agent typed in a terminal Ovis opens finds `ovis` (`ovis browser`, `ovis agent call`) even where
  your shell profile sets PATH from scratch: zsh and bash put the command's folder back before their
  first prompt, without any file of yours being changed, the terminal gets the command's full path in
  `OVIS_CLI`, and the hints Ovis gives agents and the watch command of a FAP receipt run
  `"${OVIS_CLI:-ovis}"`. In the desktop app its own `ovis` now comes first on those terminals' PATH,
  before an `ovis` of another install, and a one-line install's terminals name the installer's
  `~/.local/bin/ovis`.
  ([#5219](https://github.com/devswha/ovis/pull/5219))
- A PC that reaches other PCs' terminals through herdr-core (`hc machine add`) over a slow link (high
  latency, lost packets) no longer floods it with refreshes and status checks and no longer keeps
  reconnecting after timeouts: Ovis groups the refreshes, checks less often and waits longer for an answer.
  ([#5227](https://github.com/devswha/ovis/pull/5227) by @jstillwa)

## [0.5.13] - 2026-11-28

### Added
- When a first GitHub or Google sign-in may match an existing Ovis account and the account service
  does not join it to that account by itself (see the Account entry under Changed), Ovis offers to
  sign into that account and add the new method, or to create a separate account.
  ([#4903](https://github.com/devswha/ovis/pull/4903))
- Move a PC to the Ovis account signed in on its own window without having to pair your devices again.
  ([#4928](https://github.com/devswha/ovis/pull/4928))
- Manage account on app.ovis.sh and in the phone app now shows the account's ways to sign in, where
  you can add or remove one as in the desktop app. Under them, there and in the desktop app, it
  lists the latest changes to them: the date, what changed and the number of the device that did it.
  ([#4892](https://github.com/devswha/ovis/pull/4892))
- Agents that may call other agents can now start Kimi Code on this PC, as they start Gemini CLI:
  every file edit or command it asks about comes to you as an approval card.
  ([#4452](https://github.com/devswha/ovis/pull/4452) by @mckinnon)
- Agents that may call other agents can now start Qwen Code on this PC, as they start Gemini CLI:
  it starts in its default approval mode, and every file edit or command it asks about comes to
  you as an approval card.
  ([#4453](https://github.com/devswha/ovis/pull/4453) by @mckinnon)
- Settings → Alerts → Also send to has a Link to the pane switch: turn it off and Telegram, Slack,
  Discord, ntfy and JSON messages carry only the text, without the link that opens the pane.
  ([#4924](https://github.com/devswha/ovis/pull/4924))
- Command Code 1.93.4+ (1.x) started by Ovis on local herdr-core, with the same executable in the
  pane as the version check, now opens its own session in Chat, reports turn ends,
  and takes one-time approvals and question answers as data. Command Code blocks its terminal prompt
  while the mod waits, so Chat goes first: choose **Answer in terminal** or wait five minutes.
  Without a connected viewer or a reachable hub, the terminal takes over immediately.
  Ovis changes no Command Code settings. The session mod also supplies herdr's resume command.
  ([#4913](https://github.com/devswha/ovis/pull/4913))
- Command Code joins the agent pickers (New workspace, New tab with agent…, New worktree) on Linux
  and macOS: herdr has no kind for it, so Ovis starts `cmd` in the pane's shell.
  ([#3843](https://github.com/devswha/ovis/pull/3843) by @jimbb)
- On a touch screen, swiping forward across the empty chat box inserts the agent's suggested
  prompt, as Tab does on a keyboard, without turning on the suggestion chip.
  ([#4251](https://github.com/devswha/ovis/pull/4251) by @mdobro)
- Add a connection → Ovis relay shows this PC's address (`app.ovis.sh/s/<id>/`, the page its QR
  code opens) on one line under "This PC is in your account.", with a button that copies it to
  paste in any browser. Copying asks nothing of the PC; where the browser will not copy, the
  address is selected instead.
  ([#4911](https://github.com/devswha/ovis/pull/4911))
- The usage strip reads Devin CLI subscription usage from the CLI's own `credentials.toml`: the daily
  and weekly quota windows and the USD overage balance, with `devin auth login` as the sign-in tab.
  ([#4891](https://github.com/devswha/ovis/pull/4891) by @andycjw)
- Latin American Spanish is available in the dictation language list.
  ([#4920](https://github.com/devswha/ovis/pull/4920))
- herdr-core: a pasted or attached image in a terminal on a machine the core reaches lands beside
  that terminal on that machine, and its path there goes into the prompt.
  ([#4926](https://github.com/devswha/ovis/pull/4926))
- Kimi Code can be installed from Settings → Agents, with Moonshot AI's own install commands for
  macOS, Linux and Windows; its sign-in opens Kimi Code, where `/login` signs in.
  ([#4452](https://github.com/devswha/ovis/pull/4452) by @mckinnon)
- The Subscription usage strip and Settings read Kimi Code's plan limits — the 5-hour session,
  the week, the month and its code share, plus Extra Usage spend — through the Kimi CLI's own
  sign-in (`kimi login` is offered for signing in).
  ([#4452](https://github.com/devswha/ovis/pull/4452) by @mckinnon)
- In the desktop app, Settings → Chat → Browser for links can now pick Ovis's built-in browser
  while it is turned on: a web link you click opens in a tab beside the pane. The default stays the
  system browser.
  ([#4915](https://github.com/devswha/ovis/pull/4915))
- Qwen Code can be installed from Settings → Agents, with Qwen's own install commands for macOS,
  Linux and Windows; its sign-in opens Qwen Code, where `/auth` signs in.
  ([#4453](https://github.com/devswha/ovis/pull/4453) by @mckinnon)
- A PC on a relay of its own that also names an app of its own (`OVIS_RELAY_APP_URL`) now shows a
  code to type beside the QR code, held on that relay, and says which app to type it in. The app
  must be built with `OVIS_RELAY_URL` set to that relay, so it looks typed codes up there: a phone's
  Home Screen app, which cannot open a QR link, then pairs with the code. Such a PC can also be
  added from another PC over Tailscale, which looks its code up on its relay.
  ([#4616](https://github.com/devswha/ovis/pull/4616) by @Danipulok)

### Changed
- The privacy policy and store privacy answers now say that signing in with GitHub or Google keeps
  a keyed fingerprint of your verified email address, never the address itself, so the account
  service can tell you when you may already have an account made with another provider.
  ([#4904](https://github.com/devswha/ovis/pull/4904))
- Account: a first sign-in with a new method whose verified email your Ovis account already has
  joins that account instead of making a second one, where the account service has this turned on.
  The device says which account it signed in to, with **Not my account**; your other devices show
  the new method in Manage account with **Not me** for 24 hours, during which it cannot change the
  account's sign-in methods, sign every device out or delete the account. Sign in with Apple on
  iPhone now shares its email with the account service for this, which keeps only a keyed
  fingerprint of it.
  ([#4931](https://github.com/devswha/ovis/pull/4931))
- Settings → Agents order → Activity orders the agents of every PC together, by when this server
  saw each one change, so an agent on a later PC moves above an earlier PC's rows when you work
  with it. The order survives a reload and a restart, and every browser shows the same one. With
  one PC, nothing changes.
  ([#4629](https://github.com/devswha/ovis/pull/4629) by @jokkopucko)
- Desktop app: **Keep Computer Awake → While an Agent Is Working** is on by default while the
  computer is plugged in, so a PC no longer falls asleep in the middle of an agent's work and drops
  off for phones and browsers. On battery it still lets the computer sleep unless **Also on
  Battery** is on, and a choice made in the tray before, off included, is kept.
  ([#4894](https://github.com/devswha/ovis/pull/4894))
- The Inbox list beside an open chat on a wide screen shows how long each agent has been in its
  state at the end of its name, as the phone's list and the Agents list do, not only in its tooltip.
  ([#4910](https://github.com/devswha/ovis/pull/4910) by @maxdata)
- A PC that is out of reach is explained by what was seen, not by a list of guesses: "The relay
  answered, but the PC did not", "This device could not reach the relay" or "The relay turned this
  device away", with when this device last checked and when the PC was last seen. Opening an
  offline PC says the same instead of "its relay or power is off, it has no network, or Ovis is not
  running on it".
  ([#4909](https://github.com/devswha/ovis/pull/4909))
- The privacy policy says that Sign in with Apple, when you choose to share your address with Apple, also keeps a keyed
  fingerprint of that verified address (never the address, and never one Apple hides).
  ([#4932](https://github.com/devswha/ovis/pull/4932))
- The privacy policy says the verified-email fingerprint and its masked form keep the ways you sign in with the same address in one account, and that Not me takes one off again.
  ([#4935](https://github.com/devswha/ovis/pull/4935))
- Self-hosting a relay and an app: rebuild the app with `OVIS_RELAY_URL` set to your relay. An app
  built without it looks typed codes up on Ovis's relay, so it finds no PC for the code your PC now
  shows; the QR code still pairs.
  ([#4616](https://github.com/devswha/ovis/pull/4616) by @Danipulok)
- With a mouse and Direct typing, a terminal's password prompt is answered in the terminal
  itself, as in any terminal: the masked password field no longer covers it. On a touch screen
  the field still comes up, so the phone keyboard does not learn the password. Settings →
  Terminal → Password field turns it on or off for each device. The chat view and Input line
  keep the field, since a prompt puts their text box away.
  ([#4918](https://github.com/devswha/ovis/pull/4918))

### Fixed
- Chat: a pasted, picked or dropped image's path goes where it was pasted or picked (a drop: the
  start), following what is typed while it uploads, instead of always at the start of the message.
  Focus and the selection stay as they were, files picked together keep their order, and an edit
  in the box never puts the path inside a word. Erasing or typing over an image's path detaches
  the image from the message (undo brings both back), and a draft replaced while an image uploads
  never gets its path.
  ([#3980](https://github.com/devswha/ovis/pull/3980) by @maslianok)
- Screen readers no longer announce recycled chat history or individual sidebar badges. They hear
  new completed replies and know which background agent needs input or has finished.
  ([#4919](https://github.com/devswha/ovis/pull/4919))
- The address follows a pane that takes over while Settings is open, also after a menu or a drawer
  was closed on that page.
  ([#4906](https://github.com/devswha/ovis/pull/4906))
- Phone: Back pressed right after a sheet closes goes to the page before it, also when the browser
  told the app nothing of the sheet's own step back: the address no longer changes alone while the
  screen stays, and an address change made as the sheet closed is no longer left unwritten.
  ([#4906](https://github.com/devswha/ovis/pull/4906))
- File previews opened after a sheet refuses Back use the selected pane's address also in browsers
  that tell the app nothing of their history entries (Safari and Firefox without the Navigation API).
  ([#4906](https://github.com/devswha/ovis/pull/4906))
- Adding an agent's folder to a shell profile no longer requires pressing Check again to find it.
  ([#4927](https://github.com/devswha/ovis/pull/4927))
- A focused Ovis window no longer hides an unanswered question or a finished turn indefinitely.
  If there is still no reply or new turn after five minutes, the alert goes out.
  ([#4916](https://github.com/devswha/ovis/pull/4916))
- Settings → Agents says Antigravity is using a Gemini API key instead of showing a keyring
  warning or sign-in button.
  ([#4454](https://github.com/devswha/ovis/pull/4454) by @mckinnon)
- Read Antigravity Starter plan limits from the CLI when the quota service refuses the request.
  ([#4454](https://github.com/devswha/ovis/pull/4454) by @mckinnon)
- Subscription usage shows Claude's per-model weekly limit (Fable) again while Claude's status line
  is fresh: the usage endpoint is still asked once, and again every six hours, for what the status
  line does not carry. The five-hour and weekly numbers still come from the status line.
  ([#4940](https://github.com/devswha/ovis/pull/4940))
- Chat shows Claude Code conversations again when `~/.claude` is a link to a folder you own elsewhere, such as a dotfiles folder.
  ([#4936](https://github.com/devswha/ovis/pull/4936))
- A message queued behind one Ovis sent to a Codex it started on herdr-core now waits for Codex's own
  word that the turn ended. It is no longer typed into a turn that is still running when the pane's
  status lags, and no longer held as "the next turn did not start in time" when Codex had already
  taken the turn.
  ([#4897](https://github.com/devswha/ovis/pull/4897))
- Chat again shows the native conversation of a Codex TUI on the app server Ovis started beside it
  on Linux PCs whose `ss` prints socket numbers past 2^31 as negative (iproute2 6.1, as on Ubuntu
  24.04), instead of the terminal's scrollback.
  ([#4930](https://github.com/devswha/ovis/pull/4930))
- Codex chat can read a native conversation through a verified local tmux attachment when the
  Codex process holds its transcript open, or its own app server holds the transcript and its
  writer lock. A shared daemon or an unproven attachment keeps the terminal view.
  ([#3762](https://github.com/devswha/ovis/pull/3762) by @rasperepodvipodvert)
- File previews opened after a sheet refuses Back use the selected pane's address in Chromium browsers without the Navigation API.
  ([#4888](https://github.com/devswha/ovis/pull/4888) by @iyuzhang)
- A Grok background-task notice split across log records no longer ends the turn's wait for its
  running tasks.
  ([#4929](https://github.com/devswha/ovis/pull/4929))
- herdr-core: on a machine the core reaches (`hc machine add`), the Files view, the folder picker and
  file previews now open that machine's files instead of failing with "The PC could not read the
  file", up to 8 MB a file.
  ([#4926](https://github.com/devswha/ovis/pull/4926))
- A hosted app built with no account service (`OVIS_ACCOUNT_SERVICE_URL=off`) said the device was
  offline and refused to open a PC whenever the browser said so, even on a working network. It now
  asks its own address first and opens the PC when that answers.
  ([#4900](https://github.com/devswha/ovis/pull/4900))
- Adding a PC that runs two Ovis servers on herdr-core no longer shows two identical "Use Ovis on this
  PC" buttons: each names its port, and one newer than this app says to update this app first.
  ([#4880](https://github.com/devswha/ovis/pull/4880))
- A pane running Qwen Code is named Qwen Code: its own `qwen-code` status report was not
  matched to the Qwen agent, so the pane showed the raw name and the Qwen draft reading never ran.
  ([#4453](https://github.com/devswha/ovis/pull/4453) by @mckinnon)
- Hosted app: a page that went (or a list that closed) before its check of your other PCs opened a
  connection no longer keeps the next page from checking them for a minute. A check that reached
  any PC still counts toward the relay's limit as before.
  ([#4902](https://github.com/devswha/ovis/pull/4902))
- Keys typed at a sudo prompt that shows a star for each key (pwfeedback) stay out of held
  drafts while the stars grow.
  ([#4918](https://github.com/devswha/ovis/pull/4918))
- With the desktop built-in browser selected for links, localhost links in an SSH pane's terminal
  or chat open the service on the SSH PC in that browser's separate profile.
  ([#4923](https://github.com/devswha/ovis/pull/4923))
- A GJC pane whose turn ended while a background subagent or command it started still runs reads BG
  with its task count, not DONE, and alerts its finish once that work is delivered and answered.
  ([#3880](https://github.com/devswha/ovis/pull/3880) by @sskys18)

## [0.5.12] - 2026-11-27

### Added
- Agents that may call other agents can now start Gemini CLI and Kiro CLI on this PC, as they
  start agy: every permission either asks for comes to you as an approval card. Both appear in
  Settings → Agents once installed, with their official install commands.
  ([#4861](https://github.com/devswha/ovis/pull/4861))
- Choose how assistant Markdown replies are styled in Chat from Settings → Appearance → Chat Markdown (`Editorial`, `Tinted`, `Colorful`, or `Plain`; defaults to `Editorial`), synced across devices and rendered using the active theme's colors while keeping clickable file chips and file previews unchanged.
  ([#4821](https://github.com/devswha/ovis/pull/4821))
- Quote selected Chat text into the current message with Mod+Shift+9. The shortcut can be changed in Settings and is shown in the existing Quote button's tooltip; it does not send the message or handle keys in text fields or Terminal mode.
  ([#4664](https://github.com/devswha/ovis/pull/4664) by @odfalik)
- Open the phone workspace drawer with a flat rightward swipe from mid-screen, while strokes
  that start flat and turn vertical keep scrolling. Short, slow openings near the right edge
  stay open; divider-started leftward swipes still close an open drawer. Opening works while
  an answer streams, yields to reader scrolling before claiming, and discards pending terminal
  touch input. A delayed send receipt keeps an already-open drawer open.
  ([#3767](https://github.com/devswha/ovis/pull/3767) by @chung-song)
- An agent setup skill, `skills/ovis-setup/SKILL.md`: a coding agent on a new PC installs Ovis, leaves it
  running and adds the PC to your Ovis account with an invite you made (or a sign-in when there is
  none), with no questions in a terminal, and checks it with `ovis status --json`. It keeps the invite
  in a file only you can read and deletes it after. [docs/agent-setup.md](docs/agent-setup.md) has the
  one sentence to paste to the agent.
  ([#4586](https://github.com/devswha/ovis/pull/4586))
- `PUT /api/preferences` takes an optional `expected_revision`; when another write came first it
  saves nothing and answers 409 `revision_conflict` with the current document.
  ([#4858](https://github.com/devswha/ovis/pull/4858))
- The compact pairing window shows this PC's ID under the code, so you can check that the phone
  found the right PC.
  ([#4615](https://github.com/devswha/ovis/pull/4615) by @Danipulok)

### Changed
- Adding a PC over SSH shows which stage it is in ("Step 2 of 4") with a thin progress bar while it
  connects, checks, installs and starts the PC, instead of a line of text alone.
  ([#4811](https://github.com/devswha/ovis/pull/4811))
- A one-question card from a Claude Code that Ovis started is now answered through Claude's own
  hook instead of key presses: the option you pick, or the words you type, reach Claude whole, even
  when the pane cut the dialog. Multiple choice, previews and questions asked a tab at a time still
  go as keys.
  ([#4842](https://github.com/devswha/ovis/pull/4842))
- A GitHub Copilot CLI (1.0.109 or later) that Ovis starts tells Ovis its session and the end of each
  turn through a hook plugin mounted for that launch alone (`--plugin-dir`), so Chat shows the
  session that very process runs and the pane reads DONE as soon as the turn ends. Copilot's own
  settings, hooks and installed plugins are left as they are.
  ([#4854](https://github.com/devswha/ovis/pull/4854))
- In the iPhone and iPad Home Screen app on iOS or iPadOS 17 and later, HTTPS links to another
  site open in Safari, where you are signed in, instead of the app's own browser view.
  ([#4613](https://github.com/devswha/ovis/pull/4613) by @Danipulok)
- Ovis for Mac: the window draws no title bar over Ovis. The header takes its place, as in the Codex
  and Claude apps, with the traffic lights at its left, and a drag on its empty space, or on the inbox's
  top bars, moves the window.
  ([#2642](https://github.com/devswha/ovis/pull/2642) by @todor-a)
- Answering an OmO question that does not wait (the widget over OmO's input box) from Chat now goes
  to OmO as data on its control socket, without opening the form and pressing keys, when the call
  asks that one question; other questions are answered with keys as before.
  ([#4851](https://github.com/devswha/ovis/pull/4851))
- A watched OpenCode 2 pane whose service Ovis already follows now shows a question card, and closes
  it after an answer from the terminal or an interrupt, as soon as OpenCode announces it rather than
  on the next half-second check, with no "waiting for input" card in between.
  ([#4847](https://github.com/devswha/ovis/pull/4847))
- Both fields for a typed pairing code put the dash in by themselves after the first five
  characters, so it is clear that the dash is not needed. Backspace still removes it, and a word a
  keyboard composes gets the dash once it is committed.
  ([#4614](https://github.com/devswha/ovis/pull/4614) by @Danipulok)
- A pi pane started from Ovis shows its context ring from pi's own count (its live model's window
  and the tokens it holds), also for a model pi has built in, where the ring used to be missing.
  ([#4849](https://github.com/devswha/ovis/pull/4849))
- New workspace offers the ten most recent folders (up from eight). When more are kept, the `+N`
  list ends with **Show N more**, which adds the next ten without closing it; on a phone the `+N`
  chip at the end of the row adds them.
  ([#4755](https://github.com/devswha/ovis/pull/4755) by @jimbb)
- The card of a PC that a sign-in code listed in your account can now be closed on this device; the
  PC stays in the account, unconfirmed, and Manage account → PCs lists it with Remove. A new
  listing shows its card again, and a listing from another day shows its date beside the time.
  ([#4832](https://github.com/devswha/ovis/pull/4832))
- Subscription usage says why an account's limits could not be read (the provider is busy or down,
  it answered too slowly, it sent something that is not its usage, this PC could not connect, or
  the Hub could not read the account) instead of "could not be reached" for all of them, and a
  failed or rate-limited Claude sign-in on this PC also offers to read Claude's status line.
  ([#4845](https://github.com/devswha/ovis/pull/4845))
- A Claude that Ovis starts now keeps the limits its status line shows, and Subscription usage
  shows them before asking Claude's usage endpoint, without the Settings switch.
  ([#4845](https://github.com/devswha/ovis/pull/4845))

### Removed
- The desktop app no longer carries node-pty: its terminals run in hc, and a private sign-in
  terminal runs on the app's Rust PTY host (on Windows, where there is none, a sign-in from
  Settings offers a terminal tab instead).
  ([#4824](https://github.com/devswha/ovis/pull/4824))
- The Node PTY sidecar (node-pty) is gone: on Linux and macOS every terminal runs on the Rust PTY host
  each release ships, the one-line installer no longer installs Node, and remote PC bundles no longer
  carry Node. Where the host cannot run, panes are mirrored and the server's log says why and how to
  get one (`bun scripts/pty-sidecar.ts install`, or `cargo build` in a checkout).
  ([#4826](https://github.com/devswha/ovis/pull/4826))

### Fixed
- The account sidebar no longer tries to connect to PCs that were listed but never joined
  the account. Their first Add requests are still shown separately.
  ([#4797](https://github.com/devswha/ovis/pull/4797))
- Signing out of your account now wins over account requests and sign-ins still on their way: a
  reply, a refreshed token or a sign-in that finishes after the sign-out no longer brings the
  signed-out session back, and a session issued after it is ended at the account service.
  ([#4857](https://github.com/devswha/ovis/pull/4857))
- Settings → Agents now explains when Codex or Claude Code is not installed on this PC,
  while keeping their launch defaults available.
  ([#4835](https://github.com/devswha/ovis/pull/4835))
- On Linux, a pi, OmO or Claude Code started from Ovis keeps its ovis-agent tool and launch extension
  when the server restarts.
  ([#4865](https://github.com/devswha/ovis/pull/4865) by @ricardofelixb)
- Chat comes back to a reading place on a command's result row even when the transcript loads
  before the page has connected, instead of jumping to the end.
  ([#4830](https://github.com/devswha/ovis/pull/4830))
- Chat refreshes Claude Code's approval card after a terminal resize before accepting an answer.
  ([#4503](https://github.com/devswha/ovis/pull/4503) by @knightnemo)
- Chat no longer types a message into a dialog Claude Code draws in its input box's place that Ovis
  could not read from the screen (such as `/model`'s list or `/add-dir`'s confirmation): Claude's
  own record of what it waits on now refuses the send, and the message waits until the dialog is closed.
  ([#4844](https://github.com/devswha/ovis/pull/4844))
- A Chat send to Claude Code is no longer refused when Claude's input box holds only the chat's own
  long message, folded as "[Pasted text #N +M lines]", that Claude put back after the turn was
  stopped. Ovis clears it and sends only when Claude's own prompt history shows it is that message.
  ([#4856](https://github.com/devswha/ovis/pull/4856))
- List a wrapped Claude's session history from its own store without offering to start those
  sessions outside the wrapper.
  ([#4796](https://github.com/devswha/ovis/pull/4796))
- A chat message to an idle Codex that Ovis started on herdr-core now goes to that Codex's own server as a new turn
  instead of being typed into its terminal. Text typed in Codex's input box stays there and no longer blocks the
  message. Shell commands, slash commands, mentions, `$skills` and pasted pictures are still typed, and so is
  everything when the server cannot take it.
  ([#4855](https://github.com/devswha/ovis/pull/4855))
- A Codex that Ovis starts on herdr-core now opens in Chat again, even for a one-line exchange and after a
  server restart. Ovis asks that Codex's own server which conversation it holds for the pane instead of matching
  the screen against every conversation in the folder. After `/new` or a resume, while that server holds more than
  one conversation, the screen picks among those only, and the pane falls back to the terminal when it cannot tell.
  ([#4852](https://github.com/devswha/ovis/pull/4852))
- Codex question cards check that the question is still open before pasting into its notes
  editor. They no longer press Enter if a regular or queued question closes or the visible
  answer changes before submission.
  ([#4839](https://github.com/devswha/ovis/pull/4839))
- Codex `/resume` shows saved conversation titles and falls back to the first message when no
  title is available.
  ([#4837](https://github.com/devswha/ovis/pull/4837))
- Codex messages sent with **Send now** through the terminal stay in Chat with a warning when
  delivery cannot be confirmed, instead of disappearing as sent.
  ([#4838](https://github.com/devswha/ovis/pull/4838))
- Pressing Send now on a second queued message in a Codex app-server pane while an earlier Send now
  is restarting the turn now keeps waiting for the restarted turn before draining later queued
  messages.
  ([#4859](https://github.com/devswha/ovis/pull/4859))
- Unconfirmed pending sends (`uncertain`) now keep their committed turn gate across native
  transcript confirmation or dismissal and block new queued sends from typing at once behind an
  uncertain message.
  ([#4859](https://github.com/devswha/ovis/pull/4859))
- The PC's own confirm page (`ovis confirm`) reads again when one look at the system's connection
  list misses this PC's own user, instead of refusing them with "Open this page as this PC's own
  user." while other connections open and close.
  ([#4867](https://github.com/devswha/ovis/pull/4867))
- Linux Copilot panes with a supported UI server show when the session is working, even when
  the terminal footer looks idle. Reading activity does not mark a turn finished.
  ([#4247](https://github.com/devswha/ovis/pull/4247) by @YuuuXie)
- The desktop app on the beta channel updates to a release that is newer than the last beta (on a
  release day, before the next beta is made) instead of staying on the older beta.
  ([#4881](https://github.com/devswha/ovis/pull/4881))
- On a phone, Settings > Devices and PCs no longer splits this device's status into one-letter
  columns ("Connecte/d") beside Use the relay: the row's buttons move below its name instead.
  ([#4820](https://github.com/devswha/ovis/pull/4820))
- Download in the file viewer saves to Downloads on Android 10 and newer and opens a chooser on
  Android 8 and 9. In the iOS app and a home-screen web app it opens the share sheet when
  available and otherwise uses a download link. When saving in the app or sharing, files over
  20 MB must be downloaded on the PC instead. An Android app too old to save files says to update
  it.
  ([#4073](https://github.com/devswha/ovis/pull/4073) by @mdobro)
- Grok chat on herdr-core (Linux) now binds the active session via `<GROK_HOME>/active_sessions.json`
  when no Herdr session report is present, still confirmed by the process's strictly newest held
  `events.jsonl`, and resolves the native Grok binary behind an npm `node`/`bun` launcher.
  ([#4809](https://github.com/devswha/ovis/pull/4809) by @jimbb)
- A Grok pane restarted on the same session no longer counts the background tasks its old
  process left running, so its turn is not held as waiting on them.
  ([#4879](https://github.com/devswha/ovis/pull/4879))
- On herdr-core, a terminal opens at its newest rows even when the PC is busy: the server now waits
  for the end of herdr-core's history replay instead of guessing it from a 15 ms pause.
  ([#4876](https://github.com/devswha/ovis/pull/4876))
- Inbox rows skipped behind slow conversation reads keep their retries, and reopening the inbox
  asks again for rows that still could not be read.
  ([#4836](https://github.com/devswha/ovis/pull/4836))
- Tapping an alert in the iPhone app opens the pane it is about on the PC that sent it, as on
  Android: the open page selects the pane without reloading, and an alert for another saved PC
  opens that PC at the pane, even when the tap is what launched the app.
  ([#4873](https://github.com/devswha/ovis/pull/4873) by @jimbb)
- Kiro CLI V3 tool approvals (including Kiro 3.6's Allow once / Deny once / rule-creation / Approve for me options and Kiro 2.32's Allow / Always allow / Deny / Always deny options) are answered from a Chat approval card backed by Kiro's V3 session record instead of the fallback card's bare arrow-key buttons.
  ([#3993](https://github.com/devswha/ovis/pull/3993) by @jimbb)
- The `ovis` command that install.sh writes now runs every command but `start` and `stop` from the
  release Settings → Updates installed, so `ovis status` and `ovis --help` name the version that
  runs instead of the one herdr's plugin checkout was first installed at.
  ([#4813](https://github.com/devswha/ovis/pull/4813))
- An omp 19 pane started from Ovis again answers its shell approvals from the chat card and shows
  its exact context: the extension Ovis adds to an omp launch was only loaded for omp 18.
  ([#4868](https://github.com/devswha/ovis/pull/4868))
- omp 19's Ask form (one HTML form per question set) shows as a card again instead of a terminal
  mirror with Enter and Esc: each field is answered in turn (choices, checkboxes, dropdowns and
  typed answers), with the form's fields as steps and a review before Submit.
  ([#4502](https://github.com/devswha/ovis/pull/4502) by @tung-dnt)
- On a phone, where omp's form box scrolls, a choice whose options run past the box no longer shows
  as a card with only the options on screen: a radio group is filled in from the agent's form, and
  otherwise the card says more options are listed in the terminal.
  ([#4502](https://github.com/devswha/ovis/pull/4502) by @tung-dnt)
- On a phone, a question's context is no longer squeezed to a line when its options are long: it
  keeps its own height, up to ten lines, and the card scrolls as a whole.
  ([#4502](https://github.com/devswha/ovis/pull/4502) by @tung-dnt)
- A question's card may take up to 80% of the screen (approvals and plans keep 60%), so a
  question with long options scrolls less or not at all.
  ([#4502](https://github.com/devswha/ovis/pull/4502) by @tung-dnt)
- Signed in to another Ovis account than the one this PC is in, the relay tab now says so above the
  sign-in buttons, and names the way (GitHub, Google or Apple) that leads to the PC's account when
  the PC knows it, instead of showing the same buttons again with no word on why.
  ([#4882](https://github.com/devswha/ovis/pull/4882))
- Pending device join requests are checked right away when this PC's window reconnects or
  becomes visible again.
  ([#4834](https://github.com/devswha/ovis/pull/4834))
- Two devices or programs saving shared preferences at the same moment no longer silently undo each
  other's pins, muted panes or other list settings: each save names the revision it read, a stale
  one is refused, and the browser re-applies only its own change on top of the newer one.
  ([#4858](https://github.com/devswha/ovis/pull/4858))
- `ovis approve` no longer says a device is let in or approved when this PC keeps its key out (an
  account hold or removal, the account's freeze, a pairing time it cannot trust, a PC that cannot
  trust its account state); it says why, and the refused device is told the reason too.
  ([#4877](https://github.com/devswha/ovis/pull/4877))
- A device already holding its four sessions on a PC can always replace them, even while another
  device keeps unused racing connections open on that PC.
  ([#4850](https://github.com/devswha/ovis/pull/4850))
- The phone apps no longer fail a direct connection to a PC because a socket from an earlier
  attempt was still closing: the next one waits for its place instead of being refused.
  ([#4850](https://github.com/devswha/ovis/pull/4850))
- A window that shows again (a phone app brought back, a restored window) reads at once what it
  stopped reading while hidden, instead of at the next poll: an add of this PC by the account's
  list, a removed Tailscale device asking back in, this PC's account enrollment and sign-in in
  Settings, the list status, side conversations and the browser tab pictures. The add and the
  Tailscale device are also read again when this PC's window reconnects.
  ([#4874](https://github.com/devswha/ovis/pull/4874))
- `ovis-server <entry> -h` or `--help` prints the usage instead of running the entry: `ovis-server serve
  --help` started a server. `serve` now refuses any argument it does not take.
  ([#4871](https://github.com/devswha/ovis/pull/4871) by @jiaoningbo)
- Terminal selection and copy keep the next row separate when an erase-above command clears the
  cursor's entire row.
  ([#4828](https://github.com/devswha/ovis/pull/4828) by @iyuzhang)
- Terminal panes and folded rows no longer draw missing-glyph boxes or diacritic marks for Kitty
  graphics Unicode placeholders (`U+10EEEE`), keeping transparent inline images clean while
  preserving column alignment, cell backgrounds and selection.
  ([#4878](https://github.com/devswha/ovis/pull/4878) by @imurfutur3)
- Settings → Shortcuts can turn off Hold message in chat and the dictation hold shortcut
  without disabling the microphone button or changing the terminal's Alt+Enter.
  ([#4793](https://github.com/devswha/ovis/pull/4793))
- Ovis on Windows can add a Linux or macOS PC to your account over SSH (Add PC over SSH with "Add it
  to my account"), which it refused before. It needs OpenSSH 9.4 or newer for the ssh Ovis uses on
  Windows (Git for Windows' today), and says so when it is older.
  ([#4818](https://github.com/devswha/ovis/pull/4818))
- On a Windows PC running matching herdr 0.9.3 or 0.9.5 CLI and server versions with protocol 22,
  the terminal can fit the browser instead of clipping the console at its original width. Watching
  does not resize it, and taking control from another viewer still requires an explicit takeover.
  Windows installations without a verified control stream keep their fixed mirror.
  ([#4138](https://github.com/devswha/ovis/pull/4138) by @YuuuXie)
- Add PC over SSH with "Add it to my account" no longer offers "Continue in background" while it
  updates that PC's Ovis first: the add runs from the dialog once the update connects, so closing it
  there left a plain SSH PC that was never added. The dialog now asks to stay open until the PC
  connects.
  ([#4883](https://github.com/devswha/ovis/pull/4883))

### Maintenance
- The tests' own herdr session no longer runs the herdr plugins you installed: an installed Ovis
  plugin's startup hook used to start your own Ovis from inside the test session. The test herdr
  now reads a config folder of its own, at the same socket.
  ([#4817](https://github.com/devswha/ovis/pull/4817))

## [0.5.11] - 2026-11-26

### Added
- `curl -fsSL https://ovis.sh/install.sh | sh -s -- --add --account <id>` (or
  `OVIS_ADD_ACCOUNT=<id>`) adds a new server to your Ovis account with no terminal, as a script or a
  coding agent runs it: the installer runs `ovis add --account <id>` and exits non-zero when the PC
  was not added.
  ([#4520](https://github.com/devswha/ovis/pull/4520))
- `curl -fsSL https://ovis.sh/install.sh | sh -s -- --join-file <file> --account <id>` (or the line in
  `OVIS_JOIN`) joins a new PC to your Ovis account with an invite a device of it made, with no sign-in
  on the PC: once Ovis runs, the installer runs `ovis join` with the line in its environment, never on
  a command line, and exits non-zero unless the PC joined, saying why in one line. Without `--account`
  it runs the join at a terminal, which asks whether the invite's account is yours, and where nobody
  can answer it refuses before installing anything. `--help` lists
  the installer's options.
  ([#4520](https://github.com/devswha/ovis/pull/4520))
- `& ([scriptblock]::Create((irm https://ovis.sh/install.ps1))) -Add -Account <id>` (or
  `OVIS_ADD_ACCOUNT=<id>` before `irm https://ovis.sh/install.ps1 | iex`) adds a Windows PC to your
  Ovis account with no terminal, as a script or a coding agent runs it: the installer runs
  `ovis add --account <id>` and fails when the PC was not added. `-Add` alone runs `ovis add` at a
  terminal.
  ([#4565](https://github.com/devswha/ovis/pull/4565))
- `& ([scriptblock]::Create((irm https://ovis.sh/install.ps1))) -JoinFile <file> -Account <id>` (or
  the line in `OVIS_JOIN`) joins a Windows PC to your Ovis account with an invite a device of it made,
  with no sign-in on the PC: once Ovis runs, the installer runs `ovis join` with the line in its
  environment, never on a command line, and fails unless the PC joined, saying why in one line.
  Without `-Account` it runs the join at a terminal, which asks whether the invite's account is yours,
  and where nobody can answer it refuses before installing anything.
  `-Help` lists the installer's options.
  ([#4565](https://github.com/devswha/ovis/pull/4565))

### Changed
- The one-line installer now ends with Ovis running on a PC where herdr was not running (just
  installed, or stopped): it starts herdr's server headless, and the app with it, and sets up what
  starts herdr again: on a Linux PC used without a desktop the user service `ovis-herdr`, only where
  lingering is on or can be turned on without a password, so herdr starts at boot and keeps running
  after a logout; on a Mac the Mac app's `sh.ovis.herdr-server` LaunchAgent. On a Linux desktop
  (its session, a display manager or a graphical session), without lingering, or with `--no-service`
  (`OVIS_NO_SERVICE=1`) it starts herdr once and sets up nothing, and it removes a service an earlier
  run set up where none is wanted now. The service never stops herdr, a herdr that already runs is left as it
  is, and the guide's Uninstall removes the service. Its last lines say what runs, what starts it
  again, `ovis status` to see it and `ovis stop` to stop it.
  ([#4520](https://github.com/devswha/ovis/pull/4520))
- The terminal no longer runs xterm.js: libghostty draws every pane and answers the program, and
  Ovis's own input layer takes keys, IME, paste and the mouse. Typing, selection, links and
  scrolling work as before.
  ([#4778](https://github.com/devswha/ovis/pull/4778))
- The Windows installer (`irm https://ovis.sh/install.ps1 | iex`) now ends with Ovis running on a PC
  where herdr was not running: it starts herdr's server with no window, and the app with it, in your
  signed-in desktop, also when it runs over SSH or from a coding agent's command, and sets herdr to
  start at your sign-in, the same Startup entry (`Ovis`) the Ovis app for Windows sets. It needs no
  administrator and sets up no Windows service. `-NoService` (`OVIS_NO_SERVICE=1`) starts herdr once
  and sets up no sign-in start. Over SSH with nobody signed in at the PC it starts nothing unless
  given `-Headless` (`OVIS_HEADLESS=1`), which starts herdr without a desktop. A herdr that already
  runs is left as it is.
  ([#4565](https://github.com/devswha/ovis/pull/4565))
- For Codex panes opened by Ovis, chat reflects live model, reasoning effort and Plan mode
  between turns, including after resuming a saved conversation. On a fresh thread, the Plan
  icon can appear only once Codex writes its first session record.
  ([#4789](https://github.com/devswha/ovis/pull/4789))

### Removed
- Ovis no longer ships xterm.js or its addons, and `localStorage["ovis:terminal-engine"]` no
  longer brings the old terminal back.
  ([#4781](https://github.com/devswha/ovis/pull/4781))

### Fixed
- Usage limits and other turn failures in Codex and Claude Code update the pane status and trigger
  enabled error alerts sooner, without repeating the alert when the chat history catches up.
  ([#4800](https://github.com/devswha/ovis/pull/4800))
- On some Android phones (seen on a Galaxy Z Flip6 on Wi-Fi), My PCs said the phone was not
  connected to the internet and refused to open a PC while the network worked, and an opened PC's
  terminal could hold every key. A phone or browser that says it is offline is now checked against
  the account service before a PC opens and on Try again, and a terminal takes keys again once its
  PC answers.
  ([#4810](https://github.com/devswha/ovis/pull/4810))
- The Mac preview app no longer takes over a PC's released Ovis when it reaches that PC over SSH:
  it used to find that Ovis, offer to update it to the newest release of its own channel and, in an
  account add, take it into the preview's test account. It now leaves that Ovis alone, adds no PC
  to its account over SSH and installs no Ovis on another PC.
  ([#4802](https://github.com/devswha/ovis/pull/4802))
- The desktop launcher no longer gives a stopped app's address to the terminal screen or
  tries to approve a device after the desktop server stops listening.
  ([#4801](https://github.com/devswha/ovis/pull/4801))

## [0.5.10] - 2026-11-26

### Added
- On an account with a signed list, adding a PC from a device that is in the list signs the PC
  into the list. The card **Add this PC to your account?** shows a six-digit number that the PC
  shows too: confirm it at the PC, then press **Add**. A card asks for three numbers at most. A
  PC whose QR code is scanned is added without a number, over the session the scan made, and its
  pairing is spent only once this device's own copy of the list holds the PC. An account with no
  list adds a PC as before.
  ([#4642](https://github.com/devswha/ovis/pull/4642))
- In Settings, a PC marked **Not in your account's list yet** offers **Add** with the same number
  once the PC runs a build with lists, and says **Update Ovis on this PC** until then.
  ([#4642](https://github.com/devswha/ovis/pull/4642))
- On an account with a signed list, approving a new device from a device that is in the list also
  signs the new device into the list, and the new device follows the list from the place it is
  handed. When the PC let the device in and the list did not take it, a card says so with the
  reason and **Try again**; while that is not known it says **Not known yet**. An account with no
  list approves a device as before.
  ([#4602](https://github.com/devswha/ovis/pull/4602))
- On an account with a signed list, a device that is in the list shows and opens the account's PCs
  by that list: My PCs, what opens by itself and the new-PC notice go by entries the device checked
  itself, and the account service only says how to reach a PC. A PC the list does not hold stays
  on the screen, marked **Not in your account's list yet**, and opens only on a tap. **I didn't
  add this** and **Remove** put a PC out by an entry the device signs, and the notice says which
  device added the PC. The app signs in to a PC that is pinned to the list with the key the list
  holds for the device, and comes back by itself when a PC pins while it is open. An account with
  no list works as before.
  ([#4622](https://github.com/devswha/ovis/pull/4622))
- A device and the PC it has open now compare their account's signed list and hand each other the
  entries the other lacks: a removal reaches an open PC at once, and one the account service holds
  back reaches a PC as soon as any device of the account opens it. Two different histories of the
  list raise an alarm on both sides, shown on Manage account and My PCs with the way to fix it one
  device or PC at a time.
  ([#4654](https://github.com/devswha/ovis/pull/4654))
- In the Mac app, on an account with a signed list, **Add PC → Ovis relay → Invite a PC** makes an
  invite that adds one PC to the account with no sign-in on that PC: a line that works once and
  ends within fifteen minutes. By default the PC that joins with it asks, and a device of the
  account adds it at one press on the card **Add this PC to your account? (joined with your
  invite)**, offered only where the PC's post carries the line's own signature for that PC (a PC
  and an account service that carry it); otherwise that PC is added with the number, like any PC
  that asks. With **Let the PC join by itself** on, the PC joins with nobody asked, for a PC an
  agent sets up. Open invites show the minutes left and **Revoke**; ended ones say **Expired**,
  **Used**, **Revoked** or **Ended**.
  ([#4648](https://github.com/devswha/ovis/pull/4648))
- A new device that joins its account through a PC that lets devices in by the account's signed
  list is let in by an entry of that list: it brings its card with the join, is handed its place
  in the list, and opens the PC with the key the list holds for it. Its person presses **The
  numbers match** on it, also where the PC takes the number on its own screen. When the list does
  not take it, the screen says why (sign in again on this device, ask again, update Ovis on the
  PC).
  ([#4635](https://github.com/devswha/ovis/pull/4635))
- On such a PC, the card on which a device of your account approves the new device holds
  **Approve** until the new device says that the numbers match, and says what to press there.
  An approval sends nothing more for a device that another device removed from the list while it
  was under way.
  ([#4635](https://github.com/devswha/ovis/pull/4635))
- An account that was in use moves onto its signed list by itself once the account service opens
  the move for it: the first device carries the account's other devices and its PCs in, after
  every PC it knows has let them in for a day, and each other device joins only when its own PCs
  know who started the list. Afterwards every device says once who made the list and what it
  brought in, with Not me on each device and PC; a device that did not join says why. Until the
  service opens it for an account, nothing changes for anybody.
  ([#4652](https://github.com/devswha/ovis/pull/4652))
- A PC in an account that was in use before the account had a signed list follows that list once a
  device it has let in through the account for a day names it in its own session, and only when it
  knows the device that started the list too; it tells a device of its account whom it lets in and
  for how long, so the first device carries only what every PC it knows lets in. The account
  service's switch for moving accounts stays closed, so no account moves yet.
  ([#4650](https://github.com/devswha/ovis/pull/4650))
- On a PC that follows its account's list, a device that hands its place to its account key keeps
  its row, a removal made at the PC follows the device to its new key, and a PC carried in with no
  key gets its keys from a device that asks for its card in its session, or by `ovis add` at the PC.
  ([#4650](https://github.com/devswha/ovis/pull/4650))
- A PC that a person added to its account's signed list can let a new device into the list itself:
  the Allow in the PC's own window, and the digits typed at `ovis approve`, sign the device's entry
  with the PC's own key. The account service places it only while a sign-in of the account has
  claimed that device's key, so the PC alone lets in nobody. A PC that follows no list works as
  before. On a pinned PC, a join that brings no card makes a pairing that opens the PC only once
  the list holds its key. A PC whose Ovis is older than what a device wrote into
  the list lets nobody new in itself and says that it needs an update; a device of the account
  can still allow the newcomer.
  ([#4625](https://github.com/devswha/ovis/pull/4625))
- On a PC pinned to its account's list, a device of the list that may add devices to it (it
  drives, with full power) sees the joins that wait at that PC, is told of them as they come and
  confirm, and allows one from its own app.
  ([#4625](https://github.com/devswha/ovis/pull/4625))
- A device a member allowed on a PC that follows no list is told its place in the account's signed
  list through that PC's introduction.
  ([#4625](https://github.com/devswha/ovis/pull/4625))
- On a PC pinned to its account's list, another PC of the account keeps watching for as long as
  the list holds it, and is put out when the list removes it.
  ([#4625](https://github.com/devswha/ovis/pull/4625))
- A PC that signed a device's entry and got no clear answer from the account service keeps that
  signed entry and sends the same one again, also after a restart, instead of signing another at
  the same place. A gateway error is no longer taken for a refusal: the PC reads the list first.
  ([#4625](https://github.com/devswha/ovis/pull/4625))
- On a PC pinned to its account's list, a device's approval of a join from afar is refused until
  the new device has confirmed its digits (`409 not_confirmed`), and the join keeps waiting.
  ([#4625](https://github.com/devswha/ovis/pull/4625))
- While `ovis add` adds a PC to an account that keeps a signed list, the PC's own Ovis window shows the
  six-digit number too, with **The numbers match** and **Cancel**: the yes can be given there as well
  as in the terminal.
  ([#4644](https://github.com/devswha/ovis/pull/4644))
- Settings → Devices and PCs says why this PC lets no device of your account's list in, or no new
  one, when it does not: in its own words, as `ovis status --json` says it.
  ([#4644](https://github.com/devswha/ovis/pull/4644))
- A PC is added to an account that keeps a signed list by that list alone. `ovis add` shows a
  six-digit number that the device adding the PC shows too; the PC joins only after you say at the
  PC that they are the same (`yes` in the terminal, or `ovis add --confirm <number>` where nobody
  can type) and press **Add** on the device. `ovis join` joins such an account with an invite's
  line, which never leaves the command. A PC the list removed comes back only as a new PC, which
  `ovis add` offers in one confirmed step.
  ([#4630](https://github.com/devswha/ovis/pull/4630))
- A PC can be pinned to its account's signed list. A pinned PC lets its account's devices in only by
  entries that members signed and that it checked itself: the account service can no longer add a
  device to it, take it out of its account or shut out a device it holds, and a device or PC the
  list removed does not come back. It keeps letting in the devices it holds while the account
  service is away. No screen pins a PC yet: a person at the PC names the list at
  `POST /api/account/list/pin`, and the PC pins it once that list holds an entry for the PC's own
  key. A PC that is not pinned works as before.
  ([#4607](https://github.com/devswha/ovis/pull/4607))
- `ovis status --json` says of a pinned PC which list it follows, where it stands in it and, when
  it lets no device of its account in, why and what to do (`list`); and of a PC that cannot read
  its own account state, what it could not read (`problem`).
  ([#4607](https://github.com/devswha/ovis/pull/4607))
- Before a PC joins a signed list, stop every older Ovis that runs on it: one started later
  refuses the PC's account file, but one that was already running can write its old copy of that
  file over the PC's place in the list.
  ([#4607](https://github.com/devswha/ovis/pull/4607))
- A PC in an account that has a signed list of its devices and PCs now reads that list and checks
  every entry itself, beside the snapshot it lets devices in by. It lets nobody in and puts nobody out
  by the list yet: it only writes to its log where the two would decide differently, so the list is
  checked on real accounts before PCs decide by it. The PC keeps its own two keys for the list in
  `account-list-keys.json`, and its own window reads how it follows the list at
  `GET /api/account/list`.
  ([#4594](https://github.com/devswha/ovis/pull/4594))
- For an account with a signed device list, Manage account lists the account's devices from that
  list, and Remove takes a device out for good, with what came in through it where you tick it. A
  notice says when another device let a new one in, and its Not me removes that device. Signing out
  or leaving takes this device out of the list first, Sign out every device takes the others out,
  and a device another one removed forgets its account key.
  ([#4637](https://github.com/devswha/ovis/pull/4637))
- A PC in an account records how long it has let each of the account's keys in
  (`account-witness.json` in the state folder). Nothing decides by it yet: moving an account onto
  its signed list will count a key only where a PC has let it in for a day.
  ([#4606](https://github.com/devswha/ovis/pull/4606))
- Settings → Agents → Let agents call other agents lets an agent Ovis starts on this PC start
  and task the agents it may call. A person's Stop on a called agent's chat holds it against new
  work from its caller until Hand back, the sidebar marks it Stopped, and the caller's menu stops
  every agent it called at once.
  ([#4624](https://github.com/devswha/ovis/pull/4624))
- ACP child agents appear under their parent in the sidebar. Read their conversation, review
  tool edits and send follow-ups in Chat without typing into the keeper terminal.
  ([#4585](https://github.com/devswha/ovis/pull/4585))
- `ovis agent` works in a pane started outside Ovis (`hc run omo`, for one) on Linux: the first call
  asks you on a card to allow that pane, and Settings → Agents lists the panes you allowed, each
  with Remove. Ovis checks with the kernel and herdr-core that the call really comes from that
  pane. The grant ends when the pane closes.
  ([#4640](https://github.com/devswha/ovis/pull/4640))
- An agent that asks another one through Ovis can now start Antigravity (agy) as the helper too, in
  agy's default mode (see the delegated agents line under Changed). Its built-in web search runs
  without asking, and Settings says so.
  ([#4643](https://github.com/devswha/ovis/pull/4643))
- When the phone app carries its own copy of Ovis, a PC that no longer supports that copy shows
  "Update the app" with a button to the app's store page; the app's other PCs still open.
  ([#4557](https://github.com/devswha/ovis/pull/4557))
- `ovis approve` also lets a PC without a screen approve a second device's account join: it asks for
  all six digits the new device shows, and one wrong entry ends that join.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- An agent that asks another one through Ovis can now start Claude Code (through
  `claude-agent-acp`) as the helper, in Claude's default (Manual) mode with your own settings;
  Ovis refuses its automatic and full-access modes (see the delegated agents line under Changed).
  ([#4623](https://github.com/devswha/ovis/pull/4623))
- The Chat's model pill shows a small plan icon while Claude Code is in plan mode, read from its
  transcript and, in a Claude Ovis started, from its hooks. Every other mode shows nothing.
  Where a phone's row is short, the plan chip's step gives way to the icon.
  Switching modes is still done in Claude's terminal (Shift+Tab).
  ([#4666](https://github.com/devswha/ovis/pull/4666))
- An agent that asks another one through Ovis can now start Codex (through `codex-acp`) or the
  Copilot CLI as the helper, each in its default mode with your own settings; Ovis refuses their
  full-access modes and Copilot's allow-all (see the delegated agents line under Changed).
  ([#4631](https://github.com/devswha/ovis/pull/4631))
- An agent can answer its child's clarification questions. If it passes or does not answer within
  30 seconds, the question goes to a person in Ovis. Only people can answer permission requests.
  ([#4721](https://github.com/devswha/ovis/pull/4721))
- Delegated sessions report the harness version checked at launch, including on repeated starts
  with the same key.
  ([#4721](https://github.com/devswha/ovis/pull/4721))
- The desktop app's Settings → About shows the app's version with Check for updates: it checks
  now, shows the download's progress, and offers Restart to Update once the update is ready.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- The desktop app can put the `ovis` command in your terminal: **Settings → About → Terminal
  command → Add the command** links it in `~/.local/bin` on a Mac and Linux (on a Mac also adding
  `~/.local/bin` to the shell profile's PATH once, when it is missing) and puts its folder on the
  user's Path on Windows, with no administrator step. `ovis login`, `ovis status` and `ovis approve`
  then work on the app's own Ovis. An `ovis` another install put there is left as it is.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- The iPhone app adds a PC over SSH, as the Android app does: type user@host on the SSH tab, sign in with the
  phone's own key (or a password once, which registers that key), confirm the PC's host key, and Ovis
  there opens with no relay and no account. Manage, Set up again, Forget host key and Remove work the same.
  A pasted private key must be ed25519 or ECDSA on the iPhone.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Coding agents started by Ovis on this PC can inspect local sessions and, when enabled, ask a
  local ACP child to do a task. Permission requests still go to people.
  ([#4603](https://github.com/devswha/ovis/pull/4603))
- OmO and pi sessions that Ovis starts get the `ovis-agent` tool too, the way Claude Code, Codex
  and Copilot do: an extension added to that launch only registers it, and nothing in their own
  settings changes.
  ([#4628](https://github.com/devswha/ovis/pull/4628))
- omp started from Ovis asks its shell command approvals through Ovis's card as well: Approve or
  Deny on the card answers the very request it shows, with the whole command, while omp's own
  approval dialog stays in the terminal. A multi-line or long command omp shortens in its dialog
  now gets a real approval card instead of the generic "Waiting for input" one.
  ([#4551](https://github.com/devswha/ovis/pull/4551))
- OpenCode 2's permission requests get their own card: the whole shell command as it will run (with its
  `&&`, redirections and heredocs), the file edit with its patch, the URL or the MCP tool with its input, answered Allow once, Always allow or Deny through OpenCode's
  background service. The card closes when the terminal answers first; an OpenCode whose service is not
  reachable keeps the generic card.
  ([#4515](https://github.com/devswha/ovis/pull/4515))
- **Manage account** shows the start of the account's ID, as `ovis status` does, for
  `ovis add --account`.
  ([#4514](https://github.com/devswha/ovis/pull/4514))
- `ovis join` adds a PC to your Ovis account with a single-use invite that a device signed in to
  the account made, with no sign-in on the PC: `ovis join --invite-file <path>` (or `ovis join -`
  on standard input, or `OVIS_INVITE`). It names the account the invite is for and asks you to type
  `yes`, or checks it against `--account <id>` where nobody can type (a script, a coding agent).
  The invite never leaves the PC: it proves it holds it with a signature.
  A plain invite then waits up to 10 minutes for **Add** on a device of the account, as `ovis add`
  does; an auto invite adds the PC at once. Stopped or not added, it tries to take the PC off the
  account's list again, and says what to do when it could not. `--json` prints one object at the
  end with a named error; most errors have an exit code of their own (`stopped` and `not_added`
  share 1).
  ([#4549](https://github.com/devswha/ovis/pull/4549))
- `ovis status --json` prints what an agent reads: the version, whether Ovis runs, this PC's ID,
  the relay (on, connected), the account it is in and whether it waits for **Add**.
  ([#4549](https://github.com/devswha/ovis/pull/4549))
- In the phone apps (Android and iPhone), a PC that runs Tailscale SSH is added with no key: choose Tailscale SSH
  on the SSH screen, open the check link if Tailscale asks, and the phone goes on by itself.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Once one PC is added over SSH, the phone apps list the other PCs it knows (its ssh config's hosts, its Tailscale
  login's PCs, the PCs it added), each added in one tap.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- pi and OmO started from Ovis ask their shell command approvals through Ovis's card: Allow once
  or Deny on the card answers the very request it shows, while the agent's own dialog stays in the
  terminal. pi, which runs every command without asking, now asks first when Ovis starts it.
  ([#4536](https://github.com/devswha/ovis/pull/4536))
- In the phone app, a PC in Your PCs that is saved by several ways has an arrow beside its row
  that lists the other ways, each with the whole address it opens; a tap on the row itself still
  opens the PC by the relay.
  ([#4543](https://github.com/devswha/ovis/pull/4543))
- Settings → Memory keeps notes for your agents on this PC, for your account, a project or this PC
  alone: add, edit and remove them, and confirm or discard the ones waiting in its inbox. A note
  that looks like a secret is refused. Only Ovis's own screens confirm a note, though a program of
  the same user holding this PC's access token could do so too. Agents are not given the notes yet.
  ([#4539](https://github.com/devswha/ovis/pull/4539))
- Manage account has **Sign out every device**: after one confirm, every browser and app signed in to the
  account has to sign in again, this one included. PCs stay in the account, and devices paired with a PC
  still open it: the confirm says to cut off a lost device with Disconnect. A sign-in older than ten minutes
  is refreshed first (in place in the phone app, by a new sign-in in a browser), then the sign-out goes on.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- ovis.sh shows the version and date of the release its download buttons give, with a
  "What's new" link to that release's notes, in every language of the home page.
  ([#4426](https://github.com/devswha/ovis/pull/4426))
- Add PC over SSH puts the other PC in your account's signed list when your account keeps one: this
  PC signs the entry that adds it and hands the list over the SSH connection, and that PC follows
  the list from its first moment. No number to compare; an account without a list adds as before.
  ([#4645](https://github.com/devswha/ovis/pull/4645))
- Add PC over SSH can also add that PC to your account, from this PC's own window when it is signed
  in to the account this PC is in: SSH keys only, the host key known or confirmed, and only that
  PC's own Ovis, which then takes the admission itself (Linux and macOS).
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Dragging a one-pane tab from the tab strip onto another workspace row in the sidebar (on the same
  PC) outlines the target row and moves the tab to that workspace on drop (#4458).
  ([#4475](https://github.com/devswha/ovis/pull/4475))

### Changed
- A PC that follows its account's signed list now answers a device's own request for its entries over the
  session, where the two hold different entries at one place or the device looks for where their histories
  part, so two versions of the list raise the alarm on the device as well as on the PC. It asks a device for
  entries from the last entry a member signed in its copy, so an entry no member signed cannot keep a removal
  from it.
  ([#4651](https://github.com/devswha/ovis/pull/4651))
- Add a connection has no separate Phones and devices tab any more: the Ovis relay and Tailscale tabs
  end in the QR code a phone scans to connect that same way, under one line, "Scan it with the Ovis
  app on your phone". Tailscale shows this PC's Tailscale address with its pairing code (or the one
  step that gives it one).
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- On a PC already in an Ovis account, the Ovis relay tab now shows a QR code too: it opens this PC
  in the Ovis app (or at app.ovis.sh), signs in to that account with the same provider, and asks to
  join the PC as any new device of the account does. It carries no code, key or token.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- The Android app carries the hosted shell (Connect a PC, My PCs and every relay PC's page) and
  serves it from the app at `https://app.ovis.sh` itself, with no network: My PCs opens at once
  offline, with no wait for the hosted screen, and an update keeps the sign-in, keys and pairings
  stored there. A worker the network's copy left behind is cleared on the first start, before any
  page of it runs.
  ([#4558](https://github.com/devswha/ovis/pull/4558))
- The phone app's own copy of Ovis registers no service worker, removes the ones a hosted copy left
  on the phone once, and never reloads to fetch a newer copy. Browsers and the hosted app are unchanged.
  ([#4557](https://github.com/devswha/ovis/pull/4557))
- The phone apps open the hosted Connect a PC screen when no PC is to open: on a first launch,
  after Change PC, and from a PC's Connect a PC, which keeps that PC to go back to. A saved PC
  still opens directly. Picking a PC of the account there makes the hosted app the PC the app
  opens next time.
  ([#4490](https://github.com/devswha/ovis/pull/4490))
- When that screen cannot load (no network, or no answer within about 8 seconds), the app's own
  Connect a PC page comes up instead, with one line saying so and Try again. Tailscale, SSH and
  address PCs open from it as before.
  ([#4490](https://github.com/devswha/ovis/pull/4490))
- Typing `demo` into the hosted screen's address field opens the demo the app carries.
  ([#4490](https://github.com/devswha/ovis/pull/4490))
- The phone apps' own page now holds only what the app alone does, in the hosted Connect a PC
  screen's look, light or dark as the phone is. With no internet it says so, with Try again, an
  address field, QR, SSH and every PC the phone saved in one column; SSH setup and an SSH PC's
  Manage open there from the hosted screen. A build whose first screen is the app's own page
  (`OVIS_APP_HOME=bundled`) keeps its three tabs and sign-in, in the new look.
  ([#4498](https://github.com/devswha/ovis/pull/4498))
- The app's covers while a PC or the hosted screen opens, its SSH setup screen, the launch screen
  on Android and the moment before a page paints take the same colours, so nothing flashes dark
  before a light page.
  ([#4498](https://github.com/devswha/ovis/pull/4498))
- The app's pages name the PC's screen Settings → Devices and PCs → Add a connection, and a PC
  at a Tailscale IP is listed by its whole address rather than "100".
  ([#4498](https://github.com/devswha/ovis/pull/4498))
- The approval card of Antigravity CLI and Hermes's classic CLI shows the shell command as the agent stored it
  in its own database, letter for letter, instead of the lines its dialog wrapped on the screen, whenever that
  dialog shows the whole command; the card still answers by keys, and only while the same request is on the screen.
  ([#4569](https://github.com/devswha/ovis/pull/4569))
- The approval card of gjc, Muse Code, Letta Code, Grok Build and GitHub Copilot CLI shows the shell command
  as the agent wrote it in its own session record, letter for letter, instead of the rows its dialog wrapped on
  the screen, wherever that dialog draws the whole command; the card still answers by keys, and only while the
  same request is on the screen. A Letta dialog that clips its command gets no card: answer it in the terminal.
  ([#4568](https://github.com/devswha/ovis/pull/4568))
- A Claude Code that Ovis starts on Windows now sends its Bash approvals through its own hook too,
  as on Linux and macOS, so a card shows the whole command. A Claude Code older than 2.1.286, or
  one whose version Ovis cannot read, keeps answering its approvals with keys.
  ([#4516](https://github.com/devswha/ovis/pull/4516))
- Plain `ovis` at a terminal on Linux and macOS joins a running herdr-core session in the terminal
  screen (`ovis --session NAME` selects another session). If no core answers, on Windows, or when the
  command's input or output isn't a terminal (a script), it does exactly what `ovis status` does. It
  never asks to start a core; `ovis tui` does.
  ([#4579](https://github.com/devswha/ovis/pull/4579))
- The terminal screen can create worktrees and delete linked checkouts through the local Ovis server.
  ([#4579](https://github.com/devswha/ovis/pull/4579))
- A beta build is made once a day, from the newest commit of `main` whose checks pass, instead of
  after every such commit.
  ([#4434](https://github.com/devswha/ovis/pull/4434))
- Your own messages in Chat (sent, queued, and in the setup guide's preview) now sit on a card
  tinted with the theme's accent and edged in it, so they stand out from the agent's long replies
  and its tool and code cards (#4329).
  ([#4474](https://github.com/devswha/ovis/pull/4474))
- In a Claude Ovis started, a `/compact`, a `/clear` and a skill or custom command sent from Chat are marked done
  as soon as Claude's own hooks say they ran (its PostCompact, SessionStart and UserPromptExpansion hooks), instead
  of waiting for the transcript; a `/compact` that finishes after the next message was sent is still marked done.
  ([#4661](https://github.com/devswha/ovis/pull/4661))
- Claude Code's file writes and edits, web fetches and MCP tool calls in a Claude Ovis started are
  approved through Claude's own permission hook, as its shell commands already were: the card
  shows the file's path with the whole text written or the lines an edit takes out and puts in,
  the address fetched, or the MCP tool's name and arguments, from Claude's request itself.
  ([#4555](https://github.com/devswha/ovis/pull/4555))
- A Claude Ovis started reads DONE as soon as Claude's Stop hook says its turn ended, before the
  screen shows it; a prompt queued under the turn keeps it at work until its own turn ends.
  ([#4555](https://github.com/devswha/ovis/pull/4555))
- A Claude Code that Ovis starts on this PC sends its Bash approvals to Ovis through Claude Code's
  own permission hook, over a socket only your account can open. When the terminal's Bash dialog
  shows that very command, the approval card shows it whole, however the pane wraps it, and the
  card's Yes or No goes to Claude as the hook's answer instead of keys. Everything else still
  answers with keys, and the terminal's own dialog stays usable: the card's other options, an
  alert's answer buttons, a command too long for the card or with characters it could not show as
  they are, a Claude started outside Ovis, and Claude on Windows.
  ([#4480](https://github.com/devswha/ovis/pull/4480))
- A Codex started from Ovis on herdr-core runs on its own app server, with the real Codex screen
  on it: its command approvals reach the card as data, showing the whole command as Codex runs it
  and the folder it runs in, and whichever answers first, the card or the terminal, closes the
  other. Codex starts as before, with its approvals read from the screen, on Windows, on another
  machine of the core, on herdr, with a Codex version not checked yet or launch options Ovis does
  not know, and when its server does not come up.
  ([#4560](https://github.com/devswha/ovis/pull/4560))
- In a Codex pane Ovis started, Chat now switches to Plan mode with `/plan` through Codex itself
  instead of typing it, and offers `/plan` in the command list again.
  ([#4674](https://github.com/devswha/ovis/pull/4674))
- Picking an option on a Codex question card answers it through Codex's own server, with no keys, in a
  Codex pane Ovis started on that server; a question answered from the terminal or another device is
  not answered again.
  ([#4667](https://github.com/devswha/ovis/pull/4667))
- A Codex pane Ovis started on Codex's own server shows its context as the server reports it, without
  waiting for the session file, and the model Codex moved a turn to when it reroutes one.
  ([#4660](https://github.com/devswha/ovis/pull/4660))
- My PCs rows no longer carry Forget, so long names keep the row to themselves and end in an
  ellipsis. The ⋮ menu's Forget PCs shows Forget on each PC you can forget until Done, and
  forgetting the PC in use asks once more. A PC you paired that is on now says On, and tapping
  the PC in use goes back to it.
  ([#4500](https://github.com/devswha/ovis/pull/4500))
- Signed out, the Ovis relay tab says what an account gives and that Tailscale and SSH need no
  sign-in. With Tailscale off on the phone, the Tailscale tab keeps its address field under Open
  Tailscale, so a home network address can still be typed.
  ([#4500](https://github.com/devswha/ovis/pull/4500))
- Add a connection's SSH tab always ends in Portal's row: where Portal is not installed, too old or
  has no access token, one line says so with a link to the guide. Its ssh config buttons leave out
  git forges (github.com, gitlab.com, bitbucket.org, codeberg.org and hosts that go to them), and
  Add by address says in one line where that PC shows its code.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Add a connection, the phone app's Connect a PC and app.ovis.sh have three tabs: Ovis relay,
  Tailscale and SSH. Direct is gone with its same-Wi-Fi address line. SSH puts user@host first,
  then Add by address, a text link to another PC's https address and its code, the ssh config and
  saved PCs, the addresses the phone app saved before (Saved addresses, Connect and Forget), and
  Portal as one row at the bottom where the PC has it. This PC's six-digit pairing code is under
  Ovis relay, as Pair with a code.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Settings → Devices and PCs → Manage account now disconnects a lost phone or browser from every PC
  of the account, removes an offline PC from the account whatever its age, and keeps Delete
  account at the bottom.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Delegated agents start in their own default modes and use your usual settings. Any installed
  version can be tried, and Ovis still blocks full-access starts and shows requests as one-time
  approval cards.
  ([#4721](https://github.com/devswha/ovis/pull/4721))
- Agents can now call eligible agents on this PC by default. You can turn off individual agents
  or switch back to look-only in Settings. Existing choices are kept.
  ([#4672](https://github.com/devswha/ovis/pull/4672))
- The sidebar adds the account's other PCs by itself, one at a time, in the hosted app and the
  phone app too, with nothing to press. Where a PC of the relay is shows only as the dot beside
  its name, its words a tooltip: a pulsing dot while it connects, a faded name with a grey dot
  when it is off, and none once it is connected. The approval is asked on the account's devices,
  not in the sidebar; a PC a member declined is not asked again until the account lists it anew,
  and one that failed for a passing reason is tried once more when the window comes back.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- A PC that admitted this one only to watch (another PC of the account joined through it) is
  marked View only, and a device paired with it keeps its own link to it, where it can drive.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- A PC of the relay that is off no longer shows Check again: the server keeps trying it.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Change PC is gone from the sidebar and from Settings' list: the sidebar lists every PC. The
  hosted app no longer lists a PC that is being added twice, as a group and as a link.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- With agent calls enabled, a verified local herdr-core pane can start another agent without a
  separate confirmation. Permission requests from the child still go to a person.
  ([#4679](https://github.com/devswha/ovis/pull/4679))
- app.ovis.sh opens signed out on Connect a PC with the same three tabs as the phone apps and the
  desktop's Add a connection, Ovis relay, Tailscale and SSH, instead of a sign-in first: the
  sign-in is in the Ovis relay tab beside Pair with a code, and Tailscale and SSH each open a
  PC's address. Start without signing in is gone; the PCs this browser paired are listed under the
  tabs.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Usage no longer lists a Hub account that is turned off in the Hub as an account that could not
  be reached; it is listed again once it is turned on.
  ([#4481](https://github.com/devswha/ovis/pull/4481))
- The iPhone and iPad app carries the hosted shell (Connect a PC, My PCs and every relay PC's page)
  and serves it from the app, with no network: My PCs opens at once offline, and an update to those
  screens comes with the app. Its pages moved to an address of the app's own, so after this update
  the app asks you to sign in once more, and a PC paired without an account needs pairing again;
  PCs opened at an address, over Tailscale or over SSH stay as they are.
  ([#4563](https://github.com/devswha/ovis/pull/4563))
- The composer's mic is off by default: turn it on in Settings → Chat → Microphone button. A device
  that saved its settings before keeps the choice it saved.
  ([#4545](https://github.com/devswha/ovis/pull/4545))
- In the phone app, a PC saved by more than one way (the relay and its Tailscale address, say) is
  one row in My PCs, tagged with each way. A row with the relay always opens by the relay. When
  opening fails and the PC has another saved way, the error offers to open that address. In
  Forget PCs each way is a line of its own: one this screen can forget has its own Forget, and a
  PC of your account or one added over SSH says so instead. A PC saved before this update joins
  its row the next time its page opens.
  ([#4511](https://github.com/devswha/ovis/pull/4511))
- In My PCs' Forget PCs, a PC that cannot be forgotten there says why in Forget's place: a PC of
  your account, or a PC added over SSH. While the account cannot be read, no PC is called on or
  off by the account's last word.
  ([#4511](https://github.com/devswha/ovis/pull/4511))
- A PC's address in My PCs is never cut off: it moves under the way tag when it does not fit. A PC
  saved by several ways shows no address on a phone.
  ([#4511](https://github.com/devswha/ovis/pull/4511))
- In an OmO pane, Chat now sets `/efforts <level>` through OmO's own control socket instead of
  typing it. A level OmO does not offer is typed as before, so OmO says why.
  ([#4676](https://github.com/devswha/ovis/pull/4676))
- On a desktop browser, My PCs and Add a PC stand side by side: the list on the left scrolls on
  its own, and the Ovis relay, Tailscale and SSH tabs stay open on the right. Past eight PCs, My PCs
  has a search by name and, on a desktop, All, On and Off chips. Pairing with a code is one small
  line that opens its field, in the phone app beside Scan a QR code; a code that does not work stays
  in the field to correct.
  ([#4492](https://github.com/devswha/ovis/pull/4492))
- In the phone app, opening a PC by its Tailscale, SSH or other address says it is opening, with
  Cancel, and stays in view when you go on to Add PC; an open the app never answers ends after
  25 seconds and says so. A failed open now explains why (off, out of reach, not Ovis, a Tailscale
  address while Tailscale is off) instead of the app's raw error. A saved Tailscale PC tapped while
  Tailscale is off offers Open Tailscale at once.
  ([#4492](https://github.com/devswha/ovis/pull/4492))
- Connect a PC on the hosted app is now one screen: My PCs lists every PC this phone can open, the
  relay's and the ones saved by a Tailscale address or SSH, each with its way and whether it is on,
  with Add PC at the bottom for the Ovis relay, Tailscale and SSH tabs. More → Connect a PC inside a
  PC opens the same list, that PC marked In use now, and a PC is no longer labelled Needs approval.
  ([#4487](https://github.com/devswha/ovis/pull/4487))
- In an OpenCode 2 pane, Chat now runs `/compact` and OpenCode's own commands (`/init`, `/review`,
  your custom commands) through OpenCode itself instead of typing them, so text left in OpenCode's
  input box no longer gets mixed in. Other commands are typed as before.
  ([#4670](https://github.com/devswha/ovis/pull/4670))
- A watched OpenCode 2 pane whose service Ovis already follows now shows a permission card, and closes
  it after an answer from the terminal, as soon as OpenCode announces it rather than on the next
  half-second check.
  ([#4658](https://github.com/devswha/ovis/pull/4658))
- On OpenCode 2, a `/compact` sent from Chat is marked done when the compaction it started ends, instead of staying
  "sent"; a compaction OpenCode starts by itself, or one that was already running, does not count, and one that fails
  leaves it as it was.
  ([#4668](https://github.com/devswha/ovis/pull/4668))
- The `ovis` command speaks like the coding-agent CLIs: `ovis login` adds the PC to your account (and
  opens its sign-in page in the browser on a desktop), `ovis logout` takes it out again after a typed
  yes, `ovis approve` answers the devices waiting to pair and `ovis pair --relay` shows the relay's
  code. `ovis status` also names the account and the relay. The old names (`add`, `link`,
  `link --code`, `pair --approve`) keep working.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- `ovis login` is laid out as `codex login` is: 1/2 Sign in (the browser opens on a desktop; over SSH
  or with `--no-browser`, the address and code to type), 2/2 Let this PC in, and how to check or undo it.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- `ovis logout` says plainly that it cuts off every device of the PC, code-paired ones too, and takes
  the PC off the account's list of PCs with the PC's own proof.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- On Windows, the installer puts an `ovis` command on your PATH.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- `ovis tui` opens Ovis's own terminal screen, built into Ovis: there is no separate program to
  build any more, and `OVIS_TUI_BIN` is no longer used (it says so once). It still shows
  herdr-core's terminals with herdr's keys from your herdr config, on Linux and macOS. With no
  herdr-core running it asks `Start it? [Y/n]` at a terminal instead of only exiting. It draws like
  herdr's own screen: herdr's help that scrolls and filters (`prefix+?`), its small menu, its Go to
  picker of every terminal (`prefix+g`), its right-click menus, and on a narrow window herdr's
  layout and switcher. It adds copy mode with search and copy hints (`prefix+[`) and a lock that
  sends every key to the pane (`ctrl+alt+g`) ([docs/tui.md](docs/tui.md)).
  ([#4544](https://github.com/devswha/ovis/pull/4544))
- Command palette's Recent section now shows up to eight recently visited panes, not counting the
  selected one (up from 3), and stores nine so the selected pane does not take a row (#4035).
  ([#4471](https://github.com/devswha/ovis/pull/4471))
- In the phone app and at app.ovis.sh, a sign-in made there days ago adds a PC with one press: Add on
  a PC's card and Add and pair prove the sign-in with the key it registered instead of asking to sign
  in again. On a PC's own page, in the desktop app, or for a sign-in made from a pairing screen, an
  old sign-in is still asked to sign in again, as before.
  ([#4546](https://github.com/devswha/ovis/pull/4546))
- The card of a PC that asks to join your account shows its system and roughly where it asked from,
  and how many minutes are left. Once the time runs out it says to start again on the PC, and offers
  No only. No works however long ago you signed in.
  ([#4546](https://github.com/devswha/ovis/pull/4546))
- The phone apps open on Connect a PC with the desktop's three tabs, Ovis relay, Tailscale and
  SSH, instead of a sign-in first: the sign-in is in the Ovis relay tab, Tailscale lists the PCs
  this phone opened on the tailnet (on Android, Tailscale turned off shows Open Tailscale alone),
  and SSH takes SSH's user@host, a PC's https address behind Add by address, and the addresses this
  phone opened before as Saved addresses.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- On a phone, More names the account signed in to the Ovis app (it opens the account in Settings)
  above Sign out.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- A device that drives a PC over the relay (the hosted app at app.ovis.sh, the phone app) can now add the
  account's other PCs to that PC, so every PC of the account can show all of them.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- A PC added from another PC of the account lets that PC only watch it: the other PC's devices can see
  it through that PC but cannot type, change or add PCs there until each device is told apart. PCs
  added before keep the access they had.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Relay connections now stay on the relay: a PC no longer moves them to a direct same Wi-Fi or
  Tailscale connection, or listens on those addresses for one, unless you turn on Direct connection
  under Settings → Devices and PCs → More settings → Devices and access, so after this update it is
  off on every PC where you had not turned it on yourself.
  ([#4543](https://github.com/devswha/ovis/pull/4543))
- Add a connection's Ovis relay tab, in this PC's own window signed in to its account, lays its top
  out as the Tailscale tab's: the account QR code, the six-digit pairing code beside it on a press, then
  the other PCs this PC can reach (its Tailscale login's PCs and its ssh config hosts) with Add,
  which opens Add PC for that host to add it to your account over SSH; a PC already in your account
  says so. A field at the foot takes a PC not in the list.
  ([#4518](https://github.com/devswha/ovis/pull/4518))
- The Tailscale tab lists each PC once, however many ssh config aliases reach it, and takes a PC
  not in the list in a field at its foot.
  ([#4518](https://github.com/devswha/ovis/pull/4518))
- **Remove** in Manage account now takes the PC out of the account for good, also a PC that was
  added by pairing a device: once it is online again, the account's devices no longer open it, and
  devices paired with the PC itself still do.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- A PC that was added to an account in one press before this release stays in that account after
  the update, once the account service confirms that add. Until the service answers, the account's
  devices are told the PC could not reach the account, and devices paired with the PC itself keep
  working. Only a PC the account had removed, or that a device merely listed again, is added again
  at the PC: the account's devices show **Add this PC to your account again** for it.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- After a restart, a device paired with the PC itself no longer waits when the PC can read its
  account but cannot confirm its own place in it.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- The server uses a third to a half less CPU while several terminals print busily: the replay kept
  for a late joiner no longer re-encodes its whole tail on every chunk of output.
  ([#4534](https://github.com/devswha/ovis/pull/4534))
- The sidebar's Setup: N left row opens a checklist of the setup parts instead of the whole setup
  guide: each part left opens its own setting (a new workspace, Add a connection on the Ovis relay
  tab, alerts), and the done ones are ticked.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- The hosted app and the phone app open an online PC by themselves: the one used last, else the
  next saved PC that answers, also when the one a launch opened turns out off. The front page shows
  only when no PC is online, with Check again.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- When the open PC goes away (switched off, gone from the relay), the app moves to another saved PC
  that answers, without asking. Typed drafts stay unsent.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Either may also pick an account PC this device was never paired with, once the PC has checked in
  with the account, its first 24 hours have passed, and no "added before you joined" notice for it is
  still open here.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- The agent inbox opens from **Inbox** beside the Settings gear at the sidebar's foot, with a badge
  counting the sessions waiting for you. The sidebar's head keeps only the Ovis mark: on a phone the
  open drawer's header names the PC and workspace instead of the pane's agent and name, and its Ovis
  mark closes the drawer.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- On an account with a signed list, **Sign out every device** now says that this device keeps its
  place in the list (signed in again, it opens your PCs with no Allow) and that **Disconnect** on its
  own row takes it out too, also when it is the only device in the list.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- Desktop split view now draws each half's tab strip in the same browser-style tab row as a
  single pane, with shell icons, an active-tab close button, and a More overflow menu (#3290).
  ([#4467](https://github.com/devswha/ovis/pull/4467))
- Add PC over SSH says where an add to your account's signed list stopped and what to do next (add
  that PC with the number it shows, update Ovis there, or add it again to finish), and never shows a
  reply for another PC or account as Added.
  ([#4649](https://github.com/devswha/ovis/pull/4649))
- Add a connection's Tailscale tab never asks for a terminal: Open with Tailscale has this PC run
  `tailscale serve` itself and then shows the phone QR code, Tailscale off opens the Tailscale app
  (macOS, Windows), Get Tailscale links to the download for this PC's system, and the tab moves on
  by itself once Tailscale is on. The command shows only when Tailscale refuses the serve.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Settings → About → Anonymous usage counts, the ovis.sh FAQ and the privacy policy now name the
  daily counts' panes per kind of agent by who started them, the agents' versions and the way
  answers to agents went.
  ([#4665](https://github.com/devswha/ovis/pull/4665))
- The anonymous daily usage counts also say, per kind of coding agent, how many panes the Ovis
  server started and how many were started otherwise, the agents' versions (major.minor only, for
  Claude Code, Codex and OpenCode), and how the day's answers to agents went (through the agent's
  own channel, as keys for a card read from its record or off the screen, or at the terminal), as
  ranges. Settings → About → Anonymous usage counts shows them under What is sent.
  ([#4663](https://github.com/devswha/ovis/pull/4663))
- Pairing two account PCs no longer requires matching digits. A member can allow watch access
  after their app verifies the requesting PC against their own completed account pairing.
  ([#4435](https://github.com/devswha/ovis/pull/4435))

### Removed
- app.ovis.sh no longer has the account overview page. Old links to it open the app.
  ([#4435](https://github.com/devswha/ovis/pull/4435))

### Fixed
- A phone or browser that reaches a PC through the account no longer shows a red
  "/api/machines failed (403)" card at the top of the sidebar: the PC answers its PC list with
  this PC alone, as the terminal connection already does, and a PC from before this fix keeps
  sending the list over that connection without the card.
  ([#4485](https://github.com/devswha/ovis/pull/4485))
- On a PC that follows no account list, `ovis approve` no longer says a device "is let in" when a
  block on that PC keeps it out: it says the device is not let in until the block is lifted, and
  an up-to-date device says the PC keeps it out for now instead of "Nobody approved this device"
  (an older app still shows that generic message).
  ([#4779](https://github.com/devswha/ovis/pull/4779))
- Settings → Devices and PCs now lists a device that reaches the PC through your account, tagged
  "Through your account", with its own rename and Revoke. The PC's own window also shows a "new
  device" notice when such devices get in, one notice for the devices let in together, and takes it
  back if they are removed again.
  ([#4513](https://github.com/devswha/ovis/pull/4513))
- Manage account offers **Remove** for a PC the account's signed list holds whether it is on or off,
  through the same confirm and fresh sign-in; the confirm says it then comes back only as a new PC.
  On an account with no list, only a PC that is off is offered it, as before.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- A PC row that the account's list does not hold yet and that posted no keys no longer only says to
  update Ovis on it: it says it is added from that PC (`ovis add`, or Add this PC to my account
  there), and that an Ovis older than 0.5.10 is updated first.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- A PC's sidebar says in the page's language why it did not add another PC of the account. A PC that
  refuses before asking anyone (most often one no device of the account was paired at, so nobody
  there may approve) is no longer said to be maybe out of the account: the row says that only a
  device of the account paired with that PC can let another PC in there.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- A row of the account's PCs that said **Sign in again** clears once the page is signed in to that
  account again, and that PC is then added as the others are, with no reload.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- Through a PC's page, the account's other PCs, and a PC added to this app that keeps not answering
  through the relay, no longer read **Switched off**: nothing answering in time does not say a PC is
  off (it may be on another relay, or busy). They read **Can't reach the PC: it may be off**, and a PC
  whose answer was kept away otherwise (the relay unreachable from that PC, a PC that began and did
  not finish) reads **Can't reach the PC**. The check waits 15 seconds for an answer, as a device
  does, instead of 10.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- An agent started over ACP no longer fails now and then to start on a busy PC, or refuses the task
  it was started with as busy: Ovis hands it over only once it has read everything its keeper said.
  ([#4671](https://github.com/devswha/ovis/pull/4671))
- Linux and macOS server installs and desktop apps now carry the ACP keeper. If the keeper is
  unavailable, the server and its terminals still work.
  ([#4601](https://github.com/devswha/ovis/pull/4601))
- `ovis add` says what to press only once the PC said how its account adds it. On an account that
  keeps a signed list it no longer prints **Press Add on a device of your account** first: until the
  PC answers it says that it asks, then **Compare a number with a device of your account** with the
  reason, or the one-press step where the account keeps no list.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- An Antigravity (agy) timer of up to 24 hours keeps its turn waiting until it is due even with a
  command running beside it, instead of letting go after 30 minutes.
  ([#4685](https://github.com/devswha/ovis/pull/4685))
- A pane that switches from Antigravity to Grok while its session is being looked up no longer
  shows the Antigravity session's background tasks.
  ([#4685](https://github.com/devswha/ovis/pull/4685))
- Antigravity question cards wait for write-in text to appear before submitting and no longer
  submit a draft with different spacing or mistake indented terminal output for a question footer.
  ([#4730](https://github.com/devswha/ovis/pull/4730))
- Antigravity Chat recovers when a ledger is rewritten in place, retries a refresh when the ledger
  is replaced during the read, and no longer shows a fresh greeting for a missing ledger with
  recorded history or for a deleted presence lock the process still holds.
  ([#4730](https://github.com/devswha/ovis/pull/4730))
- Antigravity usage on Linux shows a locked desktop keyring when the stored sign-in is unavailable.
  ([#4292](https://github.com/devswha/ovis/pull/4292) by @Haeminway1)
- Chat no longer goes blank for an Antigravity (agy) session that has run for a day or two: Ovis
  reads its conversation database up to 256 MiB instead of stopping at 64 MiB.
  ([#4680](https://github.com/devswha/ovis/pull/4680))
- Antigravity (agy) Chat mode now reads the model and reasoning effort from `transcript_full.jsonl`
  (`Model Selection` settings changes and `PLANNER_RESPONSE.model`) when the live terminal status
  row is unavailable (such as on `herdr-core` or a scrolled terminal).
  ([#4468](https://github.com/devswha/ovis/pull/4468))
- Antigravity (agy) Chat mode now attaches matching consecutive `GENERIC` tool outputs directly to
  their `PLANNER_RESPONSE` tool calls instead of emitting duplicate `Tool output` rows for every
  call.
  ([#4468](https://github.com/devswha/ovis/pull/4468))
- On herdr-core, an Antigravity CLI (agy) turn that ends on an artifact or plan for review ("Approve plan")
  no longer shows an Enter/Esc card that refuses a typed reply: the pane is at rest, and the composer's
  message goes to agy's input box.
  ([#4326](https://github.com/devswha/ovis/pull/4326) by @jimbb)
- Send now on a working Antigravity CLI (agy) sends the message at once (agy's alt+m) instead of
  leaving it in agy's own queue until the turn ends.
  ([#4325](https://github.com/devswha/ovis/pull/4325) by @jimbb)
- A PC that took its keys in your account's list while you took a while to confirm the number no
  longer refuses the first device it allows: it waits the moment the account service asks and
  sends the same entry again.
  ([#4750](https://github.com/devswha/ovis/pull/4750))
- The card that asks a device of the account to approve a new device names the PC the request came
  through by the account's name for it when this device opens that PC through the account, not by
  the start of its id.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- On Android, pasted RSA and ECDSA PEM keys now open with non-ASCII OpenSSH passphrases.
  ([#4684](https://github.com/devswha/ovis/pull/4684))
- In the phone apps, SSH from the hosted Add a PC opens the SSH setup right over that screen: Back
  or Cancel returns to it as it was, instead of to the app's own page.
  ([#4501](https://github.com/devswha/ovis/pull/4501))
- Offline with a saved PC, the app says it cannot connect to the internet instead of blaming the
  PC, and no error page shows a raw network error code; when the hosted app itself did not open,
  it is not called "this PC".
  ([#4501](https://github.com/devswha/ovis/pull/4501))
- The sign-in buttons of a build whose first screen is the app's own page read "Continue with
  Google" and "Continue with Apple", as the hosted screen does.
  ([#4501](https://github.com/devswha/ovis/pull/4501))
- Answers to Grok's and Muse's approval cards are no longer refused as changed while the agent's timer ticks.
  ([#4568](https://github.com/devswha/ovis/pull/4568))
- Refusing a GitHub Copilot CLI or Letta Code approval from its card now refuses it: the card presses
  Esc for their "No, and tell … what to do differently" row, which neither takes as a typed number.
  ([#4678](https://github.com/devswha/ovis/pull/4678))
- A Grok Build approval card can be refused: it offers Grok's own "No, reject" row instead of Esc,
  which in Grok moves to the scrollback and leaves the approval waiting.
  ([#4678](https://github.com/devswha/ovis/pull/4678))
- `ovis approve` (and `ovis add`'s wait for a first device) on a PC pinned to its account's signed
  list no longer says "is let in" for a join from an Ovis older than 0.5.10, which that PC cannot
  let in: it approves nothing and says to update Ovis on that device, then ask to join again. The
  PC's own window says the same, with no Allow or number field for that join, and so does a
  member's approval card on another device, where Approve approves nothing for it either.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- `ovis add --approve` asks about the device that adds the PC as that device shows it: the number is
  typed there (or compared), then its last three digits here, as the PC's own window asks. It used to
  say to approve only if the device's screen showed the number, which that device shows only once
  it was typed.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- A file that could not be attached says why on the note's own line, and an answer with no words
  names its HTTP status.
  ([#4612](https://github.com/devswha/ovis/pull/4612) by @Danipulok)
- A device that came in when its account moved onto a device list now forgets its copy of that
  list when it signs out, leaves the account or is removed, as every other device does.
  ([#4753](https://github.com/devswha/ovis/pull/4753))
- An unsent answer in a prompt card moves with its pane to another workspace, so it is no longer
  offered under the pane's old ID after herdr restarts; newer text typed in another tab is kept.
  ([#4472](https://github.com/devswha/ovis/pull/4472))
- On desktop, the composer's context ring can be reached by keyboard; its focus shows how much
  context is left and the token counts.
  ([#4472](https://github.com/devswha/ovis/pull/4472))
- The times in Recover unsent text keep counting while the dialog stays open.
  ([#4472](https://github.com/devswha/ovis/pull/4472))
- A Codex `$` skill is no longer kept from "No command matches" by a hidden `/` command of the
  same name.
  ([#4472](https://github.com/devswha/ovis/pull/4472))
- An event from another pane no longer draws every message of the open conversation again, which
  made typing in Chat stutter on a phone while other panes were busy.
  ([#4567](https://github.com/devswha/ovis/pull/4567))
- Chat no longer suggests plan, permission, model or effort commands whose results it cannot show.
  Commands labeled Terminal are still listed, and commands typed by hand still work as before.
  ([#4639](https://github.com/devswha/ovis/pull/4639))
- Chat keeps your reading position when you return from another tab, workspace, or the terminal,
  including when you were reading an earlier page.
  ([#4439](https://github.com/devswha/ovis/pull/4439) by @yulong-ge)
- Chat drops Stop's second Escape when the turn ends or a new immediate send starts, without interrupting Stop when a follow-up is held or queued.
  ([#4728](https://github.com/devswha/ovis/pull/4728))
- Chat reads Claude Code's experimental Code Mode, where the model's calls are JavaScript a REPL tool
  runs: a REPL call shows its script's output once it arrives instead of `(dispatched #N)`, Code Mode's
  Poll calls are no longer rows of raw event markup, and each call a script made shows its own output.
  ([#4390](https://github.com/devswha/ovis/pull/4390) by @nocstah)
- A Claude Code Bash approval that Ovis started Claude for is built from Claude's own request:
  the whole command and Claude's words, also when the dialog says "This command requires
  approval" or is taller than the pane. Two requests for the same command each get their own card.
  ([#4523](https://github.com/devswha/ovis/pull/4523))
- A long command in an approval card wraps inside the card instead of running out past its edge.
  ([#4523](https://github.com/devswha/ovis/pull/4523))
- Chat finds a Claude pane's default conversation store even when the Ovis server was
  started with a different `CLAUDE_CONFIG_DIR`.
  ([#4727](https://github.com/devswha/ovis/pull/4727))
- A Chat message queued for a Claude Code session whose own turn has ended while its teammates or
  background agents keep working is sent at that rest again, as typing in its terminal would be,
  instead of waiting under "Next turn" until all that work is over. Claude Code reports such a
  session as working and writes no turn end of its usual kind then; its answer, and its Stop hooks'
  summary where it runs any, now mark the rest.
  ([#4484](https://github.com/devswha/ovis/pull/4484))
- A stop in Claude Code (Esc) shows in the chat as one quiet "Stopped" line where the turn stopped,
  not as a message from you reading `[Request interrupted by user]`.
  ([#4466](https://github.com/devswha/ovis/pull/4466) by @nocstah)
- Clear a Send now copy when an Ovis-managed Codex server acknowledges that request or records
  its message ID. A matching line from another terminal no longer counts as confirmation.
  A stale copy already cleared by that transcript receipt is not sent again after a bridge restart.
  ([#4478](https://github.com/devswha/ovis/pull/4478) by @christso)
- Codex chat recognizes complete formatted progress messages while tools are running and keeps
  their verified conversation connection when subsequent tool output scrolls the message away.
  ([#4252](https://github.com/devswha/ovis/pull/4252) by @chung-song)
- Codex Chat no longer falls back to the previous conversation when an older thread could be
  open and the terminal does not show which conversation is current.
  ([#4727](https://github.com/devswha/ovis/pull/4727))
- A Codex pane Ovis started on Codex's own server no longer counts a subagent's finished turn as the
  end of its own turn.
  ([#4660](https://github.com/devswha/ovis/pull/4660))
- On a phone, a model name cut to its shortest steps out of the message box's model pill again, so
  the context ring after it is drawn whole instead of cut.
  ([#4160](https://github.com/devswha/ovis/pull/4160) by @Yoonwoo-Ha)
- Retrying an unchanged chat draft after a brief disconnect no longer enters it twice.
  ([#4641](https://github.com/devswha/ovis/pull/4641))
- A PC added from the unconfirmed-PC notice shows in Your PCs at once, without a reload, and a
  sign-in that cannot add it there no longer shows the warning about a typed code beside the line
  that says to add it with the number on the PC.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- A PC added to your account with a sign-in code is no longer stuck unconfirmed when your only
  other device is a phone: a signed-in phone or browser asks to add it (Add / No), naming it only by
  the name it gave itself, for ten minutes after it was listed; an older one offers Remove from my
  account. No removes it from the account, and an added PC is new for 24 hours like a one-press add.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Add a connection scrolls on every tab, the Mac app's window included, with its header and tabs
  kept in place. The Tailscale tab shows the phone's QR code and code above its list of PCs, and
  a PC an ssh config names by its Tailscale IP is listed by its Tailscale name, the IP beside it.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- On iPhone, Back from My PCs to a PC page no longer leaves it reconnecting for good: a page
  brought back from the browser's page cache connects again.
  ([#4500](https://github.com/devswha/ovis/pull/4500))
- Copilot Chat no longer opens a possibly stale session from a lone marker when the retained logs
  start after launch and no longer name the active session.
  ([#4727](https://github.com/devswha/ovis/pull/4727))
- Shortening a Copilot log in place without a matching rotation no longer revives an older
  session from that log.
  ([#4727](https://github.com/devswha/ovis/pull/4727))
- Chat reads the foreground session from Copilot's `--ui-server` again with Copilot CLI 1.0.113
  and later, which speak protocol 4. Panes on an older CLI (protocol 3) keep their Chat; any other
  version uses Terminal.
  ([#4133](https://github.com/devswha/ovis/pull/4133) by @YuuuXie)
- On herdr-core, opening or switching terminals groups the initial history into larger updates,
  reducing visible scrolling to the newest rows.
  ([#4768](https://github.com/devswha/ovis/pull/4768))
- A parent agent can stop a child it started even after its delegation permissions are reduced.
  ([#4673](https://github.com/devswha/ovis/pull/4673))
- Decline on a PC's request to join the account now refuses it: the PC is taken off the account for
  every device and is not added, and its Settings says another device declined it; the PC asks
  again only when Add this PC to my account is pressed again.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- A macOS staging preview opens its own profile and connects to staging without a launcher script.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Add PC, opened from the relay tab's list of PCs in this PC's own window, offers Add it to my
  account again: it read the hosted app's account service, which a PC's own page does not have.
  ([#4530](https://github.com/devswha/ovis/pull/4530))
- On a phone with Tailscale off, opening a PC by its other saved Tailscale address from a relay PC's
  failure card shows Turn on Tailscale with Open Tailscale, instead of doing nothing.
  ([#4530](https://github.com/devswha/ovis/pull/4530))
- Add a connection no longer shows six pairing digits nobody asked for after Add this PC: a code the
  setup guide's QR code made shows there only once Get a pairing code was pressed in that sheet.
  ([#4530](https://github.com/devswha/ovis/pull/4530))
- Chat does not press Enter when an agent menu appears after the fallback paste. It asks the user
  to check the terminal before trying again.
  ([#4726](https://github.com/devswha/ovis/pull/4726))
- A new account's first phone can now open the PC it just added: the PC's own window shows a card with
  the number to compare and Allow / Decline, and the phone says which PC to press Allow on, instead of
  "cannot take this device yet".
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- On a PC in an account, a device paired by QR code or code that waits for this PC's screen now shows in
  the PC's own window with its fingerprint and a button that opens the confirm page, where it is approved.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- With Step 2 off, a PC no longer takes the rows and pairings of another PC's state folder left
  beside its own: a device paired to that other PC is not let in here.
  ([#4647](https://github.com/devswha/ovis/pull/4647))
- A question Gajae Code asks with its ask tool shows on its card whole and in its own Markdown,
  instead of its last line as the question and the lines above it in a plain box under it. The
  card is only rebuilt when the session's one open ask call is the selector on screen.
  ([#4581](https://github.com/devswha/ovis/pull/4581) by @najy97)
- Chat no longer confirms Grok's Send now in minimal mode just because the queue count is not drawn.
  ([#4726](https://github.com/devswha/ovis/pull/4726))
- An iPhone photo saved as HEIC or HEIF is attached as a JPEG, which the agents can read.
  ([#4611](https://github.com/devswha/ovis/pull/4611) by @Danipulok)
- On herdr-core with hc 0.1.21, a chat message to a Claude Code that was typed at a shell prompt is
  no longer refused with "Claude Code's input box in the terminal may not be empty" while the box
  shows only Claude's grey tip or suggested prompt. hc 0.1.21 paints the shell's lines before the
  full-screen program's screen, and Ovis read the shell's last line into that screen's top row, so
  its colors never matched the screen. Every full-screen program there, whether a shell started it
  or it is the terminal's own, is again read without history, so Ovis no longer makes hc scroll it
  to read its history (#3128).
  ([#4323](https://github.com/devswha/ovis/pull/4323) by @nocstah)
- On a herdr-core server the page reads an agent's input row from the attach on, not only once the
  agent draws again: herdr-core's attach paint begins by ending a synchronized update that never
  began (`CSI ? 2026 l`), which no longer makes the page wait for a whole synchronized frame. Chat's
  note that a command's screen (Codex's `/model` list) is still open in the terminal shows again.
  ([#4491](https://github.com/devswha/ovis/pull/4491) by @nocstah)
- A workspace of another PC's herdr-core machine (one added with `hc machine add`) that sits on a
  linked git worktree is drawn under its repository's row, as on this PC's own core. git is asked
  on that machine through the core; those worktrees are only drawn, never opened or removed from
  here.
  ([#4438](https://github.com/devswha/ovis/pull/4438) by @ybaha)
- On herdr-core, a tab with no name of its own takes its agent's session title again: a tab the Herdr
  app named after its agent's program ("Claude Code") counts as unnamed, as in the app, and a tab's
  number no longer counts an app tab with no terminals left, so the strip no longer reads either as a
  name someone gave the tab.
  ([#4314](https://github.com/devswha/ovis/pull/4314) by @todor-a)
- Recognize Hermes panes, approval cards, and native conversations when the official POSIX installer launches its CLI, and confirm that Hermes started.
  ([#4784](https://github.com/devswha/ovis/pull/4784))
- An HTML page drawn from a PC (an agent's report or chart) shows again in the hosted app at
  app.ovis.sh: Pages answered the page's frame with a redirect to an address that carried the
  app's own policy, which refused the frame's script, so the page stayed blank.
  ([#4564](https://github.com/devswha/ovis/pull/4564))
- In the phone app, the hosted app's SSH tab takes SSH's user@host: it opens the app's own SSH
  screen with that login filled in, as the connect screen's SSH field does. A browser shows no SSH
  there, and Add a PC's SSH no longer fails on the hosted page.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Inbox rows behind slow panes get another chance to show their last words in smaller batches.
  ([#4724](https://github.com/devswha/ovis/pull/4724))
- **Invite a PC** (Add PC → Ovis relay) is now offered on every device that may write the account's
  signed list, in the phone apps and in the hosted app in a browser. Before, it was drawn only in a
  build no shipped app ran, so no invite could be made for `ovis join`. A PC's own window, which
  makes no invites, now says where to make one.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- In the iPhone and iPad app, a page shown in a frame inside a PC's page (a dev server's page in
  the web panel, a file's page with its scripts on) can no longer ask the app to open or forget a
  PC, change its alerts or start a sign-in.
  ([#4563](https://github.com/devswha/ovis/pull/4563))
- In the iPhone app the status bar's clock and icons stand out on the page under them: dark on a
  light theme, light on a dark one, and they follow a theme change at once. They were light on
  every PC and on the hosted Connect a PC screen, so invisible on a light theme.
  ([#4497](https://github.com/devswha/ovis/pull/4497))
- A PC that joined an account's signed list by an invite no longer offers `ovis approve` for a
  device that asks to join it, which it cannot let in: it says to allow that device on another
  device of the account, and asks for no six digits.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- `ovis join` with an invite that the account's signed list does not hold as open (revoked, used,
  run out, or made before the list) says so in words, as `invite_invalid`, instead of printing the
  account service's code (`invite_not_in_list`).
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- The "a new device joined" notice now waits on the PC until someone sees it: a window of that PC opened
  later (the desktop app, localhost, or app.ovis.sh through the relay) still shows it, also after a
  restart, until one window dismisses it, which clears it everywhere. The new device itself never
  sees a notice about its own join.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Asking to join a PC whose Ovis cannot reach the account service now says that the PC is on but could not
  reach your Ovis account, within seconds, instead of "Machine offline" or that the PC takes no devices.
  The PC still lets no device in that it cannot check with the account.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- Kimi Code panes on Windows show their native conversation and keep it while the pane's own Kimi process is idle.
  ([#4285](https://github.com/devswha/ovis/pull/4285) by @nobyArdor)
- Chat no longer mistakes Kilo's earlier message for an unsent draft across a blank screen row.
  ([#4728](https://github.com/devswha/ovis/pull/4728))
- Chat recognizes a private-use glyph typed in the terminal and a lone inverted character in Letta.
  ([#4728](https://github.com/devswha/ovis/pull/4728))
- A large Codex edit (an exec script over about 1.3MB) shows its file summary in Chat again, and
  scripts over about 120KB no longer stall the server for tens of milliseconds while it is read.
  ([#4517](https://github.com/devswha/ovis/pull/4517))
- An interrupted Letta Code approval no longer sends a failure alert when a different approval ends.
  ([#4727](https://github.com/devswha/ovis/pull/4727))
- A PC that follows its account's signed list names the list's devices in its own Devices list as
  the list names them (opened with the key to the names it was given), with their kind, instead of
  "Device · Browser" for each, also on a PC just added to the list, with no restart, and for devices
  named before that PC came into the list. A name it cannot open stays "Device", and a name a person
  gave a row at the PC is kept.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- A device asking to join through a PC that joined the account by an invite, approved at that PC,
  is told that this PC lets nobody into the account's list itself and to approve it on another
  device of the account, instead of only "could not add it. Ask to join again."
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- `ovis logout` can read the local account on a server protected by `OVIS_TOKEN`.
  ([#4773](https://github.com/devswha/ovis/pull/4773))
- A pane opened while its program waits at a password prompt shows the masked input again on a slow
  device: the prompt drawn before the terminal's renderer finished loading is now read once it has.
  ([#4785](https://github.com/devswha/ovis/pull/4785))
- A device approved by another device can finish joining after the PC's account-list rate limit
  resets. The number comparison for adding a PC also waits long enough for that limit to reset.
  ([#4774](https://github.com/devswha/ovis/pull/4774))
- On a phone, More → Connect a PC on a PC page of the hosted app opens Add a PC again: the menu's
  own step back as it closed cancelled the load, or brought the PC page back right after it.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- On a phone, Back from Add a PC opened by More → Connect a PC while a terminal peek was up lands on
  the PC page, and one more Back leaves it, instead of taking two presses.
  ([#4482](https://github.com/devswha/ovis/pull/4482))
- A PC that came into its account's signed list as the account moved, with no key of its own in it
  yet, no longer says it joined by an invite when it is asked to approve a device: `ovis approve`,
  the asking device and an add over SSH say what it is and that `ovis add` on that PC gives it its
  keys. `ovis add` there now does that, by the number compared with a device of the account,
  instead of saying the PC is in an account already.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- Such a PC's own window offers **Add this PC to my account's list**, and a device of the account
  offers Add for it in Manage account and My PCs once it asks for its keys: the number both show
  gives it its keys, after which it can let a new device in.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- A device that a PC keeps out by a block on that PC is no longer told that it was not added to
  the account: `ovis approve` and the device say that the PC keeps every device newer than the
  blocked one out until the block is lifted, and where to lift it.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- Moving a pane that has already resumed work no longer sends a stale question alert.
  ([#4724](https://github.com/devswha/ovis/pull/4724))
- Keep an open question's alert when a moved pane's new status or roster arrives before the move.
  ([#4790](https://github.com/devswha/ovis/pull/4790))
- With no internet on the phone, My PCs says so in one line with Try again instead of blaming the
  account service, keeps listing the PCs of your account it showed last, and a tapped PC says to
  connect first rather than that its name was not found. The list reads everything again once the
  network is back.
  ([#4509](https://github.com/devswha/ovis/pull/4509))
- On a phone, a long PC name in My PCs gets the whole first line: the In use now, On and Off words
  move to the second line, beside the way tag.
  ([#4509](https://github.com/devswha/ovis/pull/4509))
- A device that signs in to your account is named after its browser and system ("Chrome
  (Android)", "Ovis app (iPhone)") in the new-device notice and the account's lists, instead of
  "Device 9". Devices already named stay as they are.
  ([#4506](https://github.com/devswha/ovis/pull/4506))
- The new-device notice no longer says "Two-step sign-in not confirmed": most sign-ins never report
  two-step, so the line alarmed without anything to do. It still names the sign-in method when the
  account knows it, and still says when two-step is set.
  ([#4506](https://github.com/devswha/ovis/pull/4506))
- A PC added to your account less than 24 hours ago (by `ovis add`, the Mac app's add over SSH or
  one press) opens when you press **Ask to join** on its page: the device signs in through your
  account first, as for any other PC of the account, and asks the PC to let it in only when that is
  refused. Before, the press always asked the PC, so a PC with no screen could not be opened for a
  day. It still never opens without that press, and keeps its **New PC** mark and
  **I didn't add this**.
  ([#4531](https://github.com/devswha/ovis/pull/4531))
- On a phone, **Ask to join** on a PC added to your account less than 24 hours ago now asks that PC
  to let the device in when it does not let it in through your account. Before, the page went back
  to My PCs and asked nothing, so nobody could open such a PC from a phone.
  ([#4540](https://github.com/devswha/ovis/pull/4540))
- "Not me" on a new device's notice is kept by the account service too, so a PC that was off also
  blocks that device and its sign-in ends. The block named the device by the PC's own count of
  the devices it let in, which the account service refused whenever that count ran apart from
  the account's.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- When the account service does not take a "Not me" block, the device no longer asks you to block
  again from the same device, which cannot work. It now says that a PC that was off may still let
  that device in, and to block it from an older device or use Sign out every device.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- An answer to an OmO question that did not wait no longer shows the `[Answer to question …]` line
  or internal `[The user's …]` label blocks OmO wraps around it in the chat, as OmO's own screen
  shows the answer inline.
  ([#4473](https://github.com/devswha/ovis/pull/4473) by @Yoonwoo-Ha)
- An OmO that Ovis started stays RUN while it waits to retry a request the model provider failed,
  instead of reading DONE with a failure alert at the first failed attempt, and reads DONE (or
  failed) once OmO answers or gives up. A retry that shows nothing for over a minute still reads
  DONE, as before.
  ([#4659](https://github.com/devswha/ovis/pull/4659))
- OmO chat keeps finding conversations in folders crowded with artifacts and session sidecars.
  ([#4727](https://github.com/devswha/ovis/pull/4727))
- On herdr-core, Ovis gives pending OpenCode session saves time to finish on orderly shutdown.
  ([#4727](https://github.com/devswha/ovis/pull/4727))
- An OpenCode 2 sign-in made with `opencode auth login`'s device or browser flow is now listed as a
  signed-in account, with its Go limits when the account has Go, instead of "No accounts signed in".
  ([#4749](https://github.com/devswha/ovis/pull/4749) by @josephdburdick)
- Chat shows assistant replies, reasoning and tool calls from OpenCode 2.4 sessions.
  ([#4609](https://github.com/devswha/ovis/pull/4609) by @iyuzhang)
- Stopping a pane's agents now reports children that were still opening when Stop began, even if
  they become ready before the result comes back.
  ([#4786](https://github.com/devswha/ovis/pull/4786))
- `ovis add` (and `install.sh --add`) no longer stops after 30 seconds waiting for a relay that a PC
  signed in on the link page cannot bring online. After the sign-in it names the account that signed
  in and its PCs, asks you to type `yes`, then waits up to 10 minutes for **Add** on that PC's card
  in Ovis on your phone or another PC, comes online and says **Added**. `--account <id>` checks the
  account instead of asking, and is needed where the command does not run in a terminal (a script,
  a coding agent). On Ctrl+C or after the 10 minutes it tries to take the PC off the account's list
  again, and says what is left and what to do.
  `ovis add --qr` keeps the QR code.
  ([#4514](https://github.com/devswha/ovis/pull/4514))
- **Add this PC to your account?** adds the PC with any fresh sign-in of the account, a Google
  sign-in without two-step included, instead of saying to add it with the number. It says when the
  account added as many PCs as it may in a day, and to press No for a code someone else gave you.
  ([#4514](https://github.com/devswha/ovis/pull/4514))
- A PC with no screen can now let in a phone that asks for six digits when it first opens the PC after
  `ovis add`. Only the PC itself may accept that request, and `ovis approve` used to skip it and say no
  device was waiting. Now `ovis approve` names the device, its account and when it asked, and lets it
  in once the six digits it shows are typed. `ovis add` at a terminal goes on after "Added." and asks
  for those digits itself, ending as soon as the phone opens the PC without them; without a terminal it
  says to run `ovis approve`.
  ([#4532](https://github.com/devswha/ovis/pull/4532))
- `ovis <command> --help` only prints the command's help: `ovis stop --help` no longer stops Ovis,
  and a flag a command does not take (`ovis login --aprove`) is refused instead of ignored.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- `ovis --version` prints the version of the Ovis that runs.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- `ovis add --account <id>` on a PC already in another account no longer reports success: it
  fails, names that account by the start of its id, and says to run `ovis logout` first. The same
  account still ends with exit 0.
  ([#4549](https://github.com/devswha/ovis/pull/4549))
- **Add this PC to my account** in the PC's own window now adds the PC to an account that keeps a
  signed list. It asks the PC to start the add by the list first, as `ovis add` does: the phone's
  row offers Add, both screens show the number, and the window confirms it. Before, the window
  waited with no end and the phone said to update Ovis on the PC. Stop waiting gives the add up,
  an add that ends says why, and an account service that does not answer is said as such.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- A terminal you click on a PC no longer falls back to a phone's size a moment later when the
  phone had just opened the same pane: a window in use that learns late whether herdr can attach
  no longer asks for its own size again.
  ([#4444](https://github.com/devswha/ovis/pull/4444))
- Queued Pi messages, including a new workspace's first message, stay held if the original session cannot be confirmed.
  ([#4728](https://github.com/devswha/ovis/pull/4728))
- A signed-in phone that opens straight into one PC of the account now sees a second PC that asks
  to join from its own Settings: a row names it as it named itself, with Allow, which opens that
  PC's page to add it with the number its screen shows, and Decline. The Ovis relay tab also shows
  the new-PC card for a PC added in one press, with its one-tap removal.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- On a phone, More → Pane and tab stays available and its commands still work when the keyboard closes and the tab row comes back.
  ([#4783](https://github.com/devswha/ovis/pull/4783))
- On a phone, a pane picked from a split tab's list while you were typing takes the typing: its field
  is focused, so the keyboard comes back on the pane now shown. Before, the focus stayed on the list's
  button and the keyboard stayed down until you tapped the field again.
  ([#4145](https://github.com/devswha/ovis/pull/4145) by @truth0530)
- A JPEG or HEIC photo is shrunk to at most 2048 pixels a side before it uploads, so it uploads
  much faster, without its location, device and date. If the browser cannot redraw a JPEG but
  can read its markers, only JFIF, its color profile and valid orientation are kept alongside
  the image. If neither works, or a HEIC cannot be redrawn, the original file is sent unchanged.
  ([#4738](https://github.com/devswha/ovis/pull/4738) by @Danipulok)
- On Chromium, later phone sheets clear their entries even when the browser finished an earlier
  sheet's Back without notifying Ovis.
  ([#4724](https://github.com/devswha/ovis/pull/4724))
- A phone sheet no longer overwrites another pane's address when its return from Back fails.
  ([#4724](https://github.com/devswha/ovis/pull/4724))
- Widening Settings with a confirmation open keeps the confirmation and the current Settings page.
  ([#4724](https://github.com/devswha/ovis/pull/4724))
- OmO's permission dialog shows as a card with its own options on herdr-core, where it showed
  only as a generic "Waiting for input" card.
  ([#4536](https://github.com/devswha/ovis/pull/4536))
- A chat message to Pi with pasted tabs (text copied from a table) no longer leaves a second bubble
  waiting under the sent one: Pi records a tab as four spaces, and the bubble now matches it.
  ([#4333](https://github.com/devswha/ovis/pull/4333) by @ricardofelixb)
- A message sent to Pi that Pi recorded with different text (a notice typed into its box before
  Enter, pasted tabs, a trailing backslash) no longer leaves it and every later message in that chat
  on "waiting for transcript": a plain send whose text no record has takes the next new record.
  ([#4374](https://github.com/devswha/ovis/pull/4374) by @ricardofelixb)
- With pi-powerline-footer, a chat send to Pi while it works no longer joins text already typed in
  Pi's input box: the box is recognized with the turn's spinner in its border, so the send waits
  with the usual notice.
  ([#4334](https://github.com/devswha/ovis/pull/4334) by @ricardofelixb)
- System dictation and IME commits that bypass React's change handler stay in the Chat draft
  and the Terminal input line.
  ([#4456](https://github.com/devswha/ovis/pull/4456) by @yulong-ge)
- Live terminals no longer fall back to a mirrored view when the PC's Node takes more than 3 seconds
  to answer its first start (a cold disk right after boot) and the Rust PTY host is not there.
  ([#4756](https://github.com/devswha/ovis/pull/4756))
- A workspace drag queued behind a failed move can recover the order after the PC restarts.
  ([#4724](https://github.com/devswha/ovis/pull/4724))
- Relay and direct LAN uploads larger than 3 MiB (such as phone camera photos over ~2.3 MB whose
  JSON request body arrives as one chunk) no longer fail with `resource_exhausted` / "Relay request
  failed": `HttpStream.sendBody` now slices each chunk to one `HTTP_DATA` frame at a time (#4476).
  ([#4479](https://github.com/devswha/ovis/pull/4479))
- A phone that keeps reconnecting to a PC no longer says "Reconnecting…" forever: after ten seconds the header
  says "Turn on Ovis on the PC" when the relay has nobody there for it, or "Can't reach the PC" when no relay
  answers, and goes on reconnecting.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- A signed-in device that a PC of its account does not let in, and never let in (a sign-in the
  account does not count yet, such as one without two-step), is offered the PC's join instead of
  being told it was removed from that PC.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- **Ask again** on the line that says a device was removed from a PC asks that PC to let it join,
  at once. It used to open the PC by the account's key again, which brought the same line back.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- The join a sign-in's launch asked, refused by the PC before anybody was asked (a PC not in the
  account yet, or one paused after too many tries), says the PC cannot take this device yet,
  rather than that it was not allowed.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- The app reconnects to a PC through the relay at once when it comes back from the background,
  instead of waiting a second or more for a connection attempt that was frozen in the background,
  and that attempt no longer moves the connection to the other relay. The app's own connection
  then reopens as soon as the relay is back, rather than after its retry wait.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Reopening the app on a phone connected through the relay no longer shows a red "Relay carrier is
  disconnected" card while it reconnects: the last screen stays as it was, the header says
  Reconnecting… in grey only when reconnecting takes longer than a second, and a translated "Can't
  reach the PC" card appears only after ten seconds of failed reconnecting.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- The PC's server log names a relay session whose device went away (a reload, the app put away, the
  network gone) `carrier_lost`, not `internal_error`: nothing failed on the PC, and `internal_error`
  is left to a session the PC itself could not go on with.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- A PC removed from an account with **I didn't add this** no longer keeps opening for that account's
  devices. Before it lets one in, the PC asks the account service whether its own add still stands,
  and it leaves the account when that add is gone or was replaced. One answer is used for at most
  60 seconds, so a removal refuses new sign-ins within a minute.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- When a PC cannot reach the account service to ask, the device says so and keeps its key, instead
  of reading the refusal as its own removal.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- On this PC's own page, adding it to an account that still shows its earlier add as complete works
  again.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- After an hour in which a PC could not confirm its account, the account's devices are signed out of
  it until it can, also those another device of the account approved. Devices paired with the PC
  itself keep working.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- A PC removed from an account is no longer put back by a device that still has it paired: opening
  it adds nothing to the account, and the PC joins an account again only when it is added at the PC
  itself.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- When a PC leaves an account, a phone that was paired with the PC's own QR code and then joined the
  account with the same key keeps its own access to the PC.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- A device that an account's removal of a PC cut off can join again with the number approved at the
  PC after the PC was restarted, where the PC used to turn it away although its owner pressed
  Approve.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- A phone that is already paired with a PC can put that PC back in its account by scanning the PC's
  QR code. The scan used to end with the phone told it was removed, and without the pairing it had.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- A device of the account that opens a PC which left the account is told to add the PC to the
  account again, and keeps its key. It used to be told that it was removed from the PC.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- Adding this PC with a sign-in that has no two-step sign-in now says so and what works instead; it
  no longer offers **Sign in again**, which could not help, and a second refused press says why.
  ([#4435](https://github.com/devswha/ovis/pull/4435))
- When the phone app reaches a PC directly over its Tailscale address instead of through the relay,
  the header's connection mark now says **Tailscale** ("Directly over Tailscale, not through the
  relay") instead of the Wi-Fi mark and "direct", which read as Wi-Fi on mobile data.
  ([#4507](https://github.com/devswha/ovis/pull/4507))
- Safari's terminal sends ordinary iPhone and iPad keyboard input immediately. Dictation
  revisions and their continuations stay in the editor until commit, then correct only the
  affected text already sent.
  ([#4772](https://github.com/devswha/ovis/pull/4772))
- A failed repair of the read receipts file no longer removes it from its original location.
  ([#4574](https://github.com/devswha/ovis/pull/4574) by @liumoon)
- Read receipts saved while the server stops are written in one go, still mark the terminal read in the Herdr app, and a busy server asks the browser to send them again instead of dropping them.
  ([#4574](https://github.com/devswha/ovis/pull/4574) by @liumoon)
- Signing in on Settings → Devices and PCs → Add a connection to the account this PC is already in
  no longer closes Settings: the sheet closes and Settings shows the account and its PCs. A sign-in
  that the setup checklist's Connect your phone started still goes on to the main screen.
  ([#4510](https://github.com/devswha/ovis/pull/4510))
- Compact sidebar workspace rows now hide the `⋯` menu button while the inline rename field is open
  so it no longer covers the end of the input, drop the `2.5em` minimum width on short branch names,
  and keep the branch tail visible while the row menu is open (#3455).
  ([#4469](https://github.com/devswha/ovis/pull/4469))
- One-line agent rows with the context ring enabled now keep the hover `⋯` button beside the ring
  instead of covering it, and use a `mask-image` fade on the text so forced-colors mode does not
  strip the fade behind `⋯` (#3455).
  ([#4469](https://github.com/devswha/ovis/pull/4469))
- An agent's helper (an ACP child that finished, for one) no longer drops into the folded
  "+N resting" line while the agent that started it still works: the family stays together, above
  the line while any of it is busy.
  ([#4675](https://github.com/devswha/ovis/pull/4675))
- ovis.sh no longer says the app has "no analytics": a new FAQ answer says the Ovis server sends
  anonymous usage counts by default, what they hold and never hold, and how to turn them off, and
  the privacy policy's summary matches it.
  ([#4638](https://github.com/devswha/ovis/pull/4638))
- A slow phone that is the only one viewing a pane on herdr-core no longer loses its terminal
  ("reopen the pane") when an agent prints a large burst of Korean or emoji text: it may now hold
  the pane's output paused for up to 60 s while it catches up, instead of 10 s.
  ([#4662](https://github.com/devswha/ovis/pull/4662))
- Adding a PC over SSH from a PC's window asks to sign in again at once when that window's sign-in
  is too old for an add (more than nine minutes, with no key of its own to prove it), instead of
  saying "Adding it to your account…" while the account service is asked first.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- A PC added to your account over SSH (Add PC with "Add it to my account") now turns its Ovis relay
  on and waits for it to come online, as `ovis add` does, so your phone can open it. The dialog says
  "Added" only once its relay is online; otherwise it says the PC is in your account but its relay
  is not online yet, and to run `ovis status` there. Adding a PC that is already in your account
  again leaves a relay you turned off there off, and says so.
  ([#4542](https://github.com/devswha/ovis/pull/4542))
- When the account service refuses Add PC's account add because your sign-in is too old, the dialog
  now offers Sign in again in place, and the add goes on by itself without typing the host again.
  ([#4542](https://github.com/devswha/ovis/pull/4542))
- A PC that is only listed in your account (an add that stopped at the sign-in) no longer shows as
  "In your account" in Settings → Devices and PCs or in Add a connection's relay tab: Settings says
  "Waiting to be added", and the relay tab keeps Add on its row, which adds the PC already saved here
  instead of saving it a second time.
  ([#4542](https://github.com/devswha/ovis/pull/4542))
- The "Machine offline" messages on a phone now name a relay turned off on the PC as a cause, next to
  the PC being off.
  ([#4542](https://github.com/devswha/ovis/pull/4542))
- Switching tabs no longer flashes a chat and scrolls it from the oldest message to the newest:
  a pane holds the frame it already has and a tab switch appends the presented ones instead of
  reordering the frames already mounted, so React moves none of them and the `scrollTop` of what a
  moved frame scrolled is no longer reset to 0. A split inserts its pane at the new pane's place
  without moving a sibling, and an explicit swap still reorders the two frames so Tab follows the
  left-to-right order, moving no frame of another tab.
  ([#4155](https://github.com/devswha/ovis/pull/4155) by @Shunamxiao)
- When an Ovis server stops partway through turning usage counts off, and another server shares
  its state folder, a browser tab that missed the off can no longer get settings from before
  the off sent with the next install or update event.
  ([#4767](https://github.com/devswha/ovis/pull/4767))
- Back from Chat to the terminal of a herdr-core pane that another device shows at another size,
  the terminal now lands on its newest rows and follows new output, instead of stopping a few
  rows above them and drifting further up with each switch.
  ([#4688](https://github.com/devswha/ovis/pull/4688))
- Dragging a workspace row on a touch screen measures the list once per animation frame; while the
  list scrolled at its top or bottom edge, it was measured twice in each frame.
  ([#4152](https://github.com/devswha/ovis/pull/4152) by @pt-act)
- `ovis tui` no longer stays frozen after a quick `fg`: when its job was stopped from the shell, the
  shell could report it stopped before the screen had stopped, and an `fg` typed at once was lost.
  ([#4752](https://github.com/devswha/ovis/pull/4752))
- A refused jump to a zoom-covered pane no longer changes the terminal screen's last-pane history.
  ([#4725](https://github.com/devswha/ovis/pull/4725))
- `ovis tui` finds the core named in herdr's plugin settings, honors the desktop app's custom
  session, and keeps relative socket paths tied to the folder where the command was run.
  ([#4725](https://github.com/devswha/ovis/pull/4725))
- A core started by `ovis tui` over SSH no longer passes the forwarded X display to later panes.
  ([#4725](https://github.com/devswha/ovis/pull/4725))
- The desktop `ovis` command no longer uses a remembered port after its app's server stops.
  ([#4725](https://github.com/devswha/ovis/pull/4725))
- `ovis tui` stops with its job again on a busy machine: when the shell stopped the job, the screen
  could read its launcher as still running in the moment before it stopped, and then stayed running
  in the stopped job instead of stopping with it.
  ([#4776](https://github.com/devswha/ovis/pull/4776))
- The X on an unconfirmed message dismisses only its saved display copy, including while offline.
  Exact dismissed IDs stay hidden after reconnecting or reloading; no pending input is cancelled
  or resent, and uncertain delivery is not treated as confirmation. When this connection still holds
  the message, the PC also drops its unconfirmed record, so the pane takes queued messages again,
  and dismissing a copy in another tab never hides the message from the tab that still holds it.
  ([#4176](https://github.com/devswha/ovis/pull/4176) by @odfalik)
  ([#4477](https://github.com/devswha/ovis/pull/4477))
- A device the account just let in, opening a PC (in an account with no signed list) that has not
  read it yet, is told the PC is checking the account and asks again, instead of being refused
  until the PC's next read. Once a read finished without the device, it is refused as before.
  ([#4735](https://github.com/devswha/ovis/pull/4735))
- Delete worktree checkout… on a herdr-core PC deletes only the checkout its confirmation named: when
  the workspace has moved to another checkout since, or one was added again at that folder, the delete
  is refused and nothing is removed.
  ([#4766](https://github.com/devswha/ovis/pull/4766))

### Maintenance
- Tests: the in-memory account service answers the signed list's routes (the genesis, the log, wraps,
  placing entries at the head, claims and posts) on the accounts, sign-ins and PCs it already holds,
  and lies on request (an injected entry, a withheld tail, a fork, a wrong head, a flipped byte) so
  that tests can show a member is not fooled.
  ([#4582](https://github.com/devswha/ovis/pull/4582))
- Tests: the in-memory account service does what a signed list adds there: it links a device's
  member key to its sign-in, lets a device another member allowed into an older PC's snapshot at
  once, signs out a device that is put out, makes a list's invite the service's own, takes wraps
  with no entry, and refuses a one-press admission for an account that keeps a list. It also takes
  the one-request move of an account onto its list, and can fake such a move, withhold an answer
  or list a removed key again.
  ([#4608](https://github.com/devswha/ovis/pull/4608))
- Tests: the in-memory account service takes a PC's post of its keys with the plain invite it
  joined by and that line's proof, refuses one the list does not hold or that does not verify, and
  shows both to the account's devices. A PC completes its listing on its own mailbox pull, as the
  service allows, so a PC of an account that keeps a list can finish its add.
  ([#4646](https://github.com/devswha/ovis/pull/4646))
- The server can run an agent over ACP under a keeper program (`ovis-acp-keeper`) in a herdr-core
  terminal, show its permission requests as approval cards, and pick the session up again after a
  restart. Nothing starts such an agent yet; the keeper ships beside the Rust PTY host.
  ([#4573](https://github.com/devswha/ovis/pull/4573))
- `bun run build:web` puts the shell into the Android build (`OVIS_APP_SHELL_DIR` names the
  dist-shell to carry, else it is built from the checkout). `OVIS_APP_SHELL=hosted`, the default
  with `OVIS_APP_URL`, loads it from the network as before, for a preview app; Gradle refuses to
  package that as the store app or as an app bundle.
  ([#4558](https://github.com/devswha/ovis/pull/4558))
- The oldest client a PC supports is one constant, `MIN_SUPPORTED_CLIENT_VERSION`, and a test keeps it
  at or below a client both app stores have carried for 14 days (`server/relay/store-app-versions.json`).
  `scripts/relay-client-skew-regression.ts`, in the browser lane, runs an older release's client against this server.
  ([#4557](https://github.com/devswha/ovis/pull/4557))
- `OVIS_APP_HOME=bundled` at `bun run build:web` builds a phone app whose first screen is its own
  Connect a PC page, as before.
  ([#4490](https://github.com/devswha/ovis/pull/4490))
- Panes no longer each ask the server for this device's role when they open; they use the role the
  app already knows.
  ([#4472](https://github.com/devswha/ovis/pull/4472))
- CI: what a pull request changed is read from the run's own merge commit, not from the base branch as
  the pull request last saw it, so the files of pull requests merged in between no longer keep its
  docs-only and browser-job skips from applying.
  ([#4447](https://github.com/devswha/ovis/pull/4447))
- CI: a pull request that changes the desktop app runs the app's unit tests, its type check and its
  build on Linux x64 and Windows x64 instead of all five builds. The five builds run every day on
  main, at a release, and for a pull request that changes the build workflow itself.
  ([#4449](https://github.com/devswha/ovis/pull/4449))
- A pull request that changes only server or shared code builds and smoke-tests the remote bundle on
  Linux x64 and Windows; the Linux arm64 and macOS bundles are built for a pull request that changes
  the bundle or PTY host builds, the lockfile, the integrations' installers or the server's PTY and
  macOS code, and always for a `remote-v*` tag.
  ([#4433](https://github.com/devswha/ovis/pull/4433))
- The SSH job of the remote bundles fails on a GitHub-hosted runner without `sudo` or Docker instead
  of passing with the password checks skipped.
  ([#4433](https://github.com/devswha/ovis/pull/4433))
- CI's Fast checks and Integration tests can prefer the fastest self-hosted machine's own label
  (`CI_FAST_SELF_HOSTED_LABELS`, `CI_INTEGRATION_SELF_HOSTED_LABELS`) and fall back to the shared
  pool while its queue is long or it looks offline. herdr-core live contract runs GitHub-hosted
  unless `CI_HC_LIVE_LABELS` moves it back.
  ([#4745](https://github.com/devswha/ovis/pull/4745))
- A pull request's Remote PC bundles run takes two GitHub-hosted runners instead of four: its
  Linux job also assembles the Windows bundle and runs the SSH checks on the bundle it built, and
  a change to the server's unit tests or notes alone no longer starts it. A tag or a manual run
  keeps every job as before.
  ([#4748](https://github.com/devswha/ovis/pull/4748))
- CI's runner route reads the Actions API's queued and running jobs once for the Linux, Rust PTY
  host and Native Windows install routes, instead of a second full read for winvm's jobs.
  ([#4742](https://github.com/devswha/ovis/pull/4742))
- A pull request that changes only the server (its fixtures aside, beside paths that cannot reach
  the browser jobs) runs Browser regression without the demo scripts that load no file of the
  server: they check the static demo build, which no server change reaches. Every other pull
  request, and every push, manual run and release validation, runs them all as before.
  ([#4744](https://github.com/devswha/ovis/pull/4744))
- A pull request whose changes cannot reach the browser jobs (unit tests, the terminal client, the
  phone and native apps' own folders, the push worker, the site, the installers, the runner
  launcher, another workflow, changelog fragments) skips the Browser regression jobs; "Integration
  and browser" then passes on the integration tests. Any other path, and every push to `main`, runs
  them as before.
  ([#4441](https://github.com/devswha/ovis/pull/4441))
- A pull request that changes only the client (`src/` but the account and relay code the `ovis`
  command shares, `public/`, `index.html`, changelog fragments) skips the herdr-core live contract,
  Rust PTY host and Native macOS session identity jobs, none of whose tests loads those files. Any
  other path, and every push to `main`, Release and manual run, runs them as before.
  ([#4747](https://github.com/devswha/ovis/pull/4747))
- CI: a draft pull request's Native Windows install, which fails at its first step without running a
  test, no longer takes the maintainer's Windows VM for a whole round: it stays on GitHub's runner.
  ([#4443](https://github.com/devswha/ovis/pull/4443))
- The loopback Pages server the browser scripts serve the hosted shell with now follows Pages' own
  html handling (its `.html` redirects, and the rules it ignores), and
  `scripts/pages-dev-check.ts` checks the built shell under `wrangler pages dev`.
  ([#4564](https://github.com/devswha/ovis/pull/4564))
- `bun run build:web` puts the shell into the iOS build too (the same `app/bundled-shell` the
  Android build takes). `OVIS_APP_SHELL=hosted`, the default with `OVIS_APP_URL`, loads it from the
  network as before, for a preview app; the Xcode build refuses to archive that as `sh.ovis.app`.
  ([#4563](https://github.com/devswha/ovis/pull/4563))
- Five checks that failed on a loaded CI runner now wait for what they check: the account card
  tests wait for the press's work to finish, two demo browser checks hold the demo's opening turn,
  and the prompt card check times the quick re-read at the server instead of the whole page.
  ([#4698](https://github.com/devswha/ovis/pull/4698))
- Keep the demo's finish notification from intercepting the workspace reorder regression's
  long presses.
  ([#4724](https://github.com/devswha/ovis/pull/4724))
- The terminal screen's job-control test now cleans up its launcher and screen, even on failure.
  ([#4725](https://github.com/devswha/ovis/pull/4725))

## [0.5.9] - 2026-11-21

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.5.9

## [0.5.8] - 2026-11-21

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.5.8

## [0.5.7] - 2026-11-21

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.5.7

## [0.5.6] - 2026-11-20

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.5.6

## [0.5.5] - 2026-11-19

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.5.5

## [0.5.4] - 2026-11-15

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.5.4

## [0.5.3] - 2026-11-12

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.5.3

## [0.5.2] - 2026-11-10

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.5.2

## [0.5.1] - 2026-11-08

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.5.1

## [0.5.0] - 2026-11-07

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.5.0

## [0.4.22] - 2026-10-31

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.22

## [0.4.21] - 2026-10-30

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.21

## [0.4.20] - 2026-10-29

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.20

## [0.4.19] - 2026-10-28

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.19

## [0.4.18] - 2026-10-26

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.18

## [0.4.17] - 2026-10-26

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.17

## [0.4.16] - 2026-10-25

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.16

## [0.4.15] - 2026-10-25

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.15

## [0.4.14] - 2026-10-25

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.14

## [0.4.13] - 2026-10-22

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.13

## [0.4.12] - 2026-10-18

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.12

## [0.4.11] - 2026-10-16

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.11

## [0.4.10] - 2026-10-16

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.10

## [0.4.9] - 2026-10-16

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.9

## [0.4.8] - 2026-10-12

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.8

## [0.4.7] - 2026-10-12

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.7

## [0.4.6] - 2026-10-11

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.6

## [0.4.5] - 2026-10-09

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.5

## [0.4.4] - 2026-10-09

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.4

## [0.4.3] - 2026-10-09

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.3

## [0.4.2] - 2026-10-09

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.2

## [0.4.1] - 2026-10-08

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.1

## [0.4.0] - 2026-10-08

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.4.0

## [0.3.52] - 2026-10-06

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.52

## [0.3.51] - 2026-10-06

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.51

## [0.3.50] - 2026-10-06

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.50

## [0.3.49] - 2026-10-04

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.49

## [0.3.48] - 2026-10-04

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.48

## [0.3.47] - 2026-10-03

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.47

## [0.3.46] - 2026-10-03

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.46

## [0.3.45] - 2026-10-03

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.45

## [0.3.44] - 2026-10-03

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.44

## [0.3.43] - 2026-10-02

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.43

## [0.3.42] - 2026-10-02

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.42

## [0.3.41] - 2026-10-02

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.41

## [0.3.40] - 2026-10-01

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.40

## [0.3.39] - 2026-10-01

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.39

## [0.3.38] - 2026-10-01

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.38

## [0.3.37] - 2026-10-01

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.37

## [0.3.36] - 2026-10-01

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.36

## [0.3.35] - 2026-09-30

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.35

## [0.3.34] - 2026-09-30

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.34

## [0.3.33] - 2026-09-29

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.33

## [0.3.32] - 2026-09-29

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.32

## [0.3.31] - 2026-09-29

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.31

## [0.3.30] - 2026-09-29

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.30

## [0.3.29] - 2026-09-28

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.29

## [0.3.28] - 2026-09-28

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.28

## [0.3.27] - 2026-09-27

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.27

## [0.3.26] - 2026-09-27

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.26

## [0.3.25] - 2026-09-27

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.25

## [0.3.24] - 2026-09-27

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.24

## [0.3.23] - 2026-09-27

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.23

## [0.3.22] - 2026-09-27

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.22

## [0.3.21] - 2026-09-27

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.21

## [0.3.20] - 2026-09-27

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.20

## [0.3.19] - 2026-09-27

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.19

## [0.3.18] - 2026-09-26

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.18

## [0.3.17] - 2026-09-26

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.17

## [0.3.16] - 2026-09-26

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.16

## [0.3.15] - 2026-09-26

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.15

## [0.3.14] - 2026-09-26

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.14

## [0.3.13] - 2026-09-26

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.13

## [0.3.12] - 2026-09-26

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.12

## [0.3.11] - 2026-09-26

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.11

## [0.3.10] - 2026-09-26

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.10

## [0.3.9] - 2026-09-26

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.9

## [0.3.8] - 2026-09-26

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.8

## [0.3.7] - 2026-09-25

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.7

## [0.3.6] - 2026-09-25

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.6

## [0.3.5] - 2026-09-25

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.5

## [0.3.4] - 2026-09-25

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.4

## [0.3.3] - 2026-09-25

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.3

## [0.3.2] - 2026-09-25

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.2

## [0.3.1] - 2026-09-25

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.1

## [0.3.0] - 2026-09-25

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.3.0

## [0.2.1] - 2026-09-23

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.2.1

## [0.2.0] - 2026-09-23

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.2.0

## [0.1.0] - 2026-09-22

- Full release notes: https://github.com/devswha/ovis/releases/tag/v0.1.0

[0.5.15]: https://github.com/devswha/ovis/compare/v0.5.14...v0.5.15
[Unreleased]: https://github.com/ovis-sh/ovis/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/ovis-sh/ovis/compare/v0.5.19...v0.6.0
[0.5.19]: https://github.com/ovis-sh/ovis/compare/v0.5.18...v0.5.19
[0.5.18]: https://github.com/ovis-sh/ovis/compare/v0.5.17...v0.5.18
[0.5.17]: https://github.com/ovis-sh/ovis/compare/v0.5.16...v0.5.17
[0.5.16]: https://github.com/ovis-sh/ovis/compare/v0.5.15...v0.5.16
