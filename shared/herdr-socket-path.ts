/** herdr's default socket, under XDG_CONFIG_HOME when set, as herdr itself resolves it. Read from the environment: never for browser code. */
export const HERDR_SOCKET_PATH = `${process.env["XDG_CONFIG_HOME"] || `${process.env["HOME"] ?? ""}/.config`}/herdr/herdr.sock`;
