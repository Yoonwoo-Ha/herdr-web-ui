### Removed
- Five addresses of the server that no part of Ovis called are gone: `GET /api/workspace/git/log`, `/branches` and
  `/show`, `GET /api/pane/summary` and `POST /api/machines/runtime/move-all`. Each PC is moved
  by its own `POST /api/machines/:id/runtime/move`. A script of your own that asks one of them gets a 404.
