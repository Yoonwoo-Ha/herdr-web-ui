/** How many tokens a conversation takes of the `window` there is for it. */
export interface Context { used: number; window: number }

/** So much of it is left, in whole percents. */
export const leftOf = ({ used, window }: Context): number => Math.max(0, Math.min(100, Math.round((1 - used / window) * 100)));

/** The same in steps of one percent: a list that tells each change tells no more than a hundred of a whole conversation. */
export const inSteps = (context: Context): Context => ({ used: Math.round(context.window * (100 - leftOf(context)) / 100), window: context.window });
