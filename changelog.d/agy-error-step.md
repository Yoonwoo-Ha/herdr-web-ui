### Fixed
- An Agy chat whose turn Agy ended on an error (a model request answered 404 or 503) no longer stays working:
  Agy keeps that end only in its conversation database, as it does a stopped reply.
