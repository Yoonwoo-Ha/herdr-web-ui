### Fixed
- An Agy back at its prompt while a background command it started still runs no longer shows as working: its
  screen's status row is read while herdr-core reports it working, and `? for shortcuts` ends its turn there.
- Its "work finished" alert waits until its background tasks are counted: while a task still runs it holds as a
  Claude turn's does, and with none it is sent once. A count still unread after a minute alerts done then, and that
  turn's task found later alerts nothing more until the next prompt.
