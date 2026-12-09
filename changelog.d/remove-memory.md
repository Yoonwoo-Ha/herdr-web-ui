### Removed
- Ovis Memory (the on-PC memory store under `server/memory`, the `/api/memory` routes, the
  Settings → Memory page, its Experimental toggle, and the demo `/api/memory` handler). Any notes
  already stored under `<stateDir>/memory` stay on disk until you delete them. The `/api/memory`
  routes are removed on purpose, an exception to the API only growing.
