/** Words of a failure that name its cause plainly, read by the web app (userError.ts) and the desktop app's start (startFailure.ts). */
export const DISK_FULL = /\bENOSPC\b|disk full|no space left/i;
export const NO_PERMISSION = /\bEACCES\b|\bEPERM\b|permission denied/i;
/**
 * Rust's (hc's) io::Error on Windows: the system's message, in the system's language, then `(os error N)`. The codes
 * mean other things elsewhere (112 is EHOSTDOWN on Linux, 5 is EIO), so these are read only where the failure came
 * from Windows: 112 ERROR_DISK_FULL, 39 ERROR_HANDLE_DISK_FULL, 5 ERROR_ACCESS_DENIED.
 */
export const WINDOWS_DISK_FULL = /\(os error (?:112|39)\)/;
export const WINDOWS_ACCESS_DENIED = /\(os error 5\)/;
