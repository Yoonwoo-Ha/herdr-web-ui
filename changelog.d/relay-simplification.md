### Changed
- Cloudflare (`relay.ovis.sh`) and Bun (`relay-ap.ovis.sh` / self-hosted) relays now share the same
  `RELAY_PASS` policy. The hosted app uses `https://app.ovis.sh`. PCs that automatically select a
  regional relay keep a global connection open for v0.5.17 clients and switch to it if the region
  stays unreachable.
- Unified multi-PC relay connections across browsers, mobile apps, and the Electron desktop app to
  connect client-direct over `RelayTransport` / `OtherPcs`, and streamlined CLI onboarding to
  `ovis login` and `ovis pair [--relay]`.

### Removed
- Removed typed pairing codes (`/v1/pair`), codeless numeric-comparison pairing (`pair-sas`),
  regional app mirroring (`app-ap.ovis.sh`), Bun-only monthly byte metering (`4430` /
  `?channel=control`), Electron host-proxied window tunnels (`windowPcTunnels` / `desktopPcs`),
  host-stored relay PC proxies, signed `suite_record` / downgrade history, and pre-0.5.17 relay
  compatibility shims.
