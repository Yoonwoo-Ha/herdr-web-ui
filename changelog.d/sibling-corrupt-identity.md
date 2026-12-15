### Fixed
- A sibling state folder whose relay identity file cannot be read or parsed (or when this folder's
  own relay identity file cannot be read or parsed) is no longer treated as the same install: it is
  neither repaired, migrated, nor merged, and paired devices and Tailscale sign-ins stay out with
  guidance until the identity file is restored or the unrelated folder is removed.
