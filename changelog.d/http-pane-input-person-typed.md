### Fixed
- `POST /api/pane/input` and `POST /api/pane/keys` now record person-typed input through the pane
  input lane's counter, so pending's omp start guard holds queued messages instead of appending them
  behind text or keys sent over HTTP.
