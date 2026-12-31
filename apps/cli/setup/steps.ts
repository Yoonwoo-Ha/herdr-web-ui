/** What takes its time while Ovis is set up, in this order, for whoever watches. */
export const STEPS = ["core", "ovis", "start"] as const;
export type Step = (typeof STEPS)[number];
