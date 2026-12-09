### Added
- The connection map in Settings → PCs & devices shows what each of your account's PCs has of
  its own: its SSH and address PCs and the browsers paired with it by code hang off it as small
  nodes, the same from whichever PC you look. More than three fold into "+N"; the ones that are on
  keep their places first, and none is drawn over another mark or name. A device of your account
  has a green dot while a PC that is on has it connected, and a browser paired by code that is also
  one of your account's devices is drawn once, as that device. The map's top line counts the green
  dots it draws.

### Changed
- One PC has one word everywhere: an SSH, address or relay entry of a PC that is also one of your
  account's PCs says what the account says of that PC in the sidebar, the list, Manage account and
  the map. A route that fails, or a saved pairing that PC refused, shows as a detail of that route
  ("SSH: could not connect"), so a PC that is on through another route reads On.
- On a phone, a map with more PCs and devices than fit keeps this device first, then the ones that
  are on, and folds the ones that are off or failed first.
- Every device of your account shows the same "Last used" date for another device, in Manage
  account and on the map, taken from whichever of your PCs or the account knows it; only the device
  you are using reads "In use now".

### Fixed
- An account check of a PC that could not be made (on the page of a PC that runs Ovis 0.5.15, or
  when the relay closes before the PC answers) no longer makes it read "Could not reach this
  machine". The PC reads Unknown until the page's own check starts, Checking… while it runs, and
  then On or Off as that check finds it.
- A PC that answered and was then stopped reads Off on the map as soon as the list does, and the
  map's count drops with it.
