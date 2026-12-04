### Changed
- Initial page load is faster and lighter: heavy secondary surfaces (Settings, Diff viewer, File
  viewer/reader, Files browser, and Setup guide) now load on demand behind isolated error
  boundaries, startup health checks run in parallel, and roster updates compare structured records
  directly without JSON re-serialization.
