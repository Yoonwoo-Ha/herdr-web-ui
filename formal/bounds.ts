/**
 * Whether the models search their larger bounds. `verify:tla --full` compiles them with true here
 * (`scripts/verify-tla-ts-worker.mjs`). `--fast`, which every pull request runs, takes the smaller ones, and so do the
 * mutants: each has to be caught there.
 */
export const FULL: boolean = false;
