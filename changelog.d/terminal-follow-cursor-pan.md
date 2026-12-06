### Fixed
- Typing, pasting, submitting from the input line, or starting an IME composition after scrolling
  up on an adopted, folded, or native-scrolled terminal now re-engages vertical cursor following
  and returns the viewport to the cursor row while preserving manual horizontal pan. Mouse reports,
  focus events, and automatic terminal replies leave the scrolled viewport untouched.
