# src/

- The auth token lives only in the HttpOnly cookie, never in localStorage or sessionStorage.
- Secret input stays in the DOM input only: never React state, a draft, a queue or a retry.
