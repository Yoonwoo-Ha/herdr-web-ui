### Fixed
- The first Chat message to a Pi that has only just started is no longer refused with "Pi's session could not be confirmed". Pi's extension now says when its session is new and empty, and Ovis sends to that one session (bound to that Pi process); a new session, a resumed one, a restart or an unreadable state is still refused.
