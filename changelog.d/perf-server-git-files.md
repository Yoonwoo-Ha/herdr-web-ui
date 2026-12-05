### Changed
- Repository diff metadata lookups resolve the root first and parallelize branch/HEAD checks,
  file search deduplicates in-flight inventories with lazy search indexing and top-K ranking, and
  directory listings reuse a shared locale collator.
