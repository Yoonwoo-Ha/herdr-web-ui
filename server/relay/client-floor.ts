/**
 * The oldest client this PC still serves. The phone apps carry their own copy of the client, so a PC keeps working
 * with every app build at or above this: HTTP and WebSocket changes in server/ and shared/ are additive, and the floor
 * rises only as docs/development.md#the-phone-apps-client says.
 */
export const MIN_SUPPORTED_CLIENT_VERSION = "0.4.20";
