### Fixed
- When two copies of the same PC keep replacing each other's relay connection, they space out
  retries. A normal network interruption still gets a fast retry after a successful connection.
- Switching apps or browser tabs for less than 15 seconds keeps healthy relay connections to
  the other PCs open in the sidebar.
