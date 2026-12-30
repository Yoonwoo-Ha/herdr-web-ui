### Changed
- Browser pages keep their image bytes in binary form while a frame moves through Ovis, and use WebP for the settled catch-up picture. This reduces intermediate allocations and keeps the final picture sharper at a smaller size.
