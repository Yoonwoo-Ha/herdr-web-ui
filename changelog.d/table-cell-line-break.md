### Fixed
- A table cell's `<br>` (also `<br/>`, `<br />`) breaks the line in Chat, as on GitHub, instead of showing
  as text; bold, links and other marks around it stay. A code span, math and an escaped `\<br>` keep it as
  written, and a file's Preview draws its tables as before. Copying the table as Markdown writes the break
  back as `<br>`; as CSV it stays a line inside the cell.
