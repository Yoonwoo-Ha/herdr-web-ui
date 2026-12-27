/**
 * Whether a PC opens the new screens: `/`, and every link of today's that they can show. OVIS_NEW_FIRST=0 or =1 overrides the default for one server.
 */
export const NEW_FIRST = true;
/** The `<meta>` by which a page knows that its PC does. */
export const FIRST = "ovis-new-first";

/** What a window keeps under its name: it stays with today's, which somebody opened for something only those have. */
export const VISIT = "ovis:next-stay";
/** Says so in an address of today's. Its value is the new screen to come back to, or anything else for none. */
export const TODAY = "today";
