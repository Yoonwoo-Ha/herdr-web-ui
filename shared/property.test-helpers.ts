/**
 * Property tests (fast-check) for the bug classes Ovis has fixed. Every run uses one fixed seed, so a
 * failure in CI fails the same way on any PC; fast-check's report names the seed, the path and the
 * shrunk counterexample. FC_SEED replays a reported seed or tries another: `FC_SEED=7 bun test <file>`.
 * Each property names the pull requests whose bug it would have caught, as `(#N)` in its test name.
 */
import fc from "fast-check";

export const PROPERTY_SEED = Number(process.env["FC_SEED"] ?? 20261204);
fc.configureGlobal({ seed: PROPERTY_SEED, numRuns: 200 });

export { fc };
