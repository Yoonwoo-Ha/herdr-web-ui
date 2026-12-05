### Changed
- Terminal output reaches the app compressed (zstd), on direct and relay connections alike, so a
  large burst arrives many times faster on a slow link. Typing echo is sent as before, and older
  apps and PCs keep working uncompressed.
