### Fixed
- A terminal write waiting on a revoked typing lease now re-checks active fences before proceeding,
  so it can no longer slip past a fence installed while the revocation was in flight.

### Maintenance
- Upgraded the toolchain to Bun 1.5.0 (`bun lint`, `bun check`, `Bun.Archive`) and TypeScript 7.1.2,
  and added formal TLA-ts verification (`formal/*.tla.ts`, `bun run verify:tla --fast`) to Fast
  checks.
