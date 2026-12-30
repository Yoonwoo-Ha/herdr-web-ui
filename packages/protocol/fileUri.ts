export function fileUriPath(uri: string): string | null {
  // Codex writes a file that it made as `sandbox:/mnt/data/a.pdf`
  const file = uri.replace(/^sandbox:(?=\/(?!\/))/i, "file://");
  // a control character belongs to no path, and URL drops a trailing one before it can be seen
  if (!/^file:\/\/\//i.test(file) || /[\u0000-\u001f\u007f]/.test(file)) return null;
  try {
    const url = new URL(file);
    if (url.host || url.search || url.hash) return null;
    const path = decodeURIComponent(url.pathname);
    // The viewer reads a trailing line reference as a location inside a different file.
    if (file !== uri && /(?::\d+(?:[:-]\d+)?|#L\d+(?:-L?\d+)?)$/.test(path)) return null;
    // two separators in front name a network share on a Windows PC, however the second was written
    if (/[\u0000-\u001f\u007f]/.test(path) || /^[\\/]{2}/.test(path)) return null;
    // `/C:/Users/me/a.md` is how a URI writes a Windows drive path
    return /^\/[A-Za-z]:[\\/]/.test(path) ? path.slice(1) : path;
  } catch {
    return null;
  }
}
