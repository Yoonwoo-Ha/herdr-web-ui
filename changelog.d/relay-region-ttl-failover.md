### Fixed
- Stay `online` and keep minting regional QR pairing offers when a PC's regional relay is online
  during a transient global relay outage, while continuing to reject typed pairing codes
  (`POST /api/relay/code`) as `relay_offline` until the global relay recovers.
- Expire cached regional relay measurements (`relay/region.json`) after 24 hours so traveling
  laptops re-probe relays on startup and switch to a closer regional relay or remove the stale cache
  when the global relay is closer.
