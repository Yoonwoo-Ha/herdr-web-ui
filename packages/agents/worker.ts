/** A helper that rests between two pieces of work, as its own record tells. `at`: the last that is told of it. It stands apart from `Task`, for the host reads it too. */
export interface Worker {
  id: string; title: string; model?: string;
  state: "runs" | "done" | "failed" | "cancelled";
  began: number | null; ended: number | null; at: number;
}
