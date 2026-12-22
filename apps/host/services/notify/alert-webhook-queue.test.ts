import { describe, expect, it } from "bun:test";

import { AlertQueue, type QueuedAlert } from "./alert-webhook-queue.ts";

const finish = (key: string): QueuedAlert => ({ key, question: false });
const alone = (alerts: readonly QueuedAlert[]): boolean => alerts.length <= 1;
const keys = (alerts: readonly QueuedAlert[]): string[] => alerts.map((alert) => alert.key);

describe("the order of alerts that came back from a failed post", () => {
  it("drops the oldest finish for room, not the one that was tried last", () => {
    const queue = new AlertQueue(4, 2);
    queue.add(finish("a"));
    queue.take(() => true, alone);
    queue.failed(true);
    queue.add(finish("b"));
    expect(keys(queue.take(() => true, alone))).toEqual(["b"]);
    queue.add(finish("c"));
    expect(keys(queue.failed(true))).toEqual(["a"]);
  });

  it("tries the oldest first again among those tried as often", () => {
    const queue = new AlertQueue(4);
    queue.add(finish("a"));
    queue.add(finish("b"));
    for (const key of ["a", "b", "a", "b"]) {
      expect(keys(queue.take(() => true, alone))).toEqual([key]);
      queue.failed(true);
    }
  });
});
