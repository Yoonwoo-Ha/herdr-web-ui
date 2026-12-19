### Fixed
- Claude usage requests refused with HTTP 403 for an unexpired sign-in now report a read failure
  instead of marking the sign-in as expired, cap retry waiting at the token's expiry, and keep
  offering the status-line fallback.
