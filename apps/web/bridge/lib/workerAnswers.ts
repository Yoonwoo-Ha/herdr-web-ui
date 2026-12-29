/** So long a worker that knows the question may take: it may only be starting. */
const ANSWER_MS = 1_500;

/** Whether `worker` answers `type` (apps/web/public/sw.js): one of an older build controls pages too, and does not know what this build asks for. */
export function workerAnswers(worker: ServiceWorker, type: string): Promise<boolean> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const finish = (answers: boolean): void => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(answers);
    };
    const timer = setTimeout(() => finish(false), ANSWER_MS);
    channel.port1.onmessage = (event: MessageEvent<{ type?: unknown } | null>) => finish(event.data?.type === type);
    worker.postMessage({ type }, [channel.port2]);
  });
}
