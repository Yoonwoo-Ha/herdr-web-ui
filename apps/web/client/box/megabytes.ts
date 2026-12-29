/** Of all of it a little more, so that a part is not said to be all. */
export const megabytes = (bytes: number, round: (n: number) => number): string => `${round(bytes / 2 ** 20 * 10) / 10} MB`;
