type OutputError = NodeJS.ErrnoException;

const outputErrors = new Map<NodeJS.WriteStream, OutputError>();
let watching = false;

export function watchOutputStreams(): void {
  if (watching) return;
  watching = true;
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", (error: OutputError) => { outputErrors.set(stream, outputErrors.get(stream) ?? error); });
  }
}

const remembered = (stream: NodeJS.WriteStream): OutputError | undefined => outputErrors.get(stream);

const ended = (stream: NodeJS.WriteStream) => new Promise<OutputError | undefined>((resolve) => {
  const existing = remembered(stream);
  if (existing !== undefined) return resolve(existing);
  const onError = (error: OutputError): void => { outputErrors.set(stream, outputErrors.get(stream) ?? error); stream.off("error", onError); resolve(error); };
  stream.on("error", onError);
  stream.end(() => setImmediate(() => {
    stream.off("error", onError);
    resolve(remembered(stream));
  }));
});

export async function exitAfterOutput(code: number): Promise<never> {
  watchOutputStreams();
  const stdoutError = await ended(process.stdout);
  if (stdoutError !== undefined && stdoutError.code !== "EPIPE" && remembered(process.stderr) === undefined) process.stderr.write(`ovis: could not write output (${stdoutError.code ?? "error"})\n`);
  const stderrError = await ended(process.stderr);
  const failed = [stdoutError, stderrError].find((error) => error !== undefined && error.code !== "EPIPE");
  process.exit(failed === undefined ? code : code || 1);
}
