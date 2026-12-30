### Fixed
- Ovis goes on where an alert was sent and its own folder cannot be written, as on a full disk. It stopped
  some seconds later. It also starts when one of its files is empty or damaged, as after a power cut: it does
  without that one, and its log says so.
- A Hub account that you hid stays hidden after its file and its address changed and Ovis was started again,
  and no other account goes missing with it.
- Plan limits are read again on a Mac where Ovis was started over SSH. They were shown as locked.
