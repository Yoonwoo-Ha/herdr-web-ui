import { join } from "node:path";
import { requestIdContext } from "../platform/http.ts";
import { errorCode, JsonlFile } from "../platform/jsonl-file.ts";
import { errorResponse } from "../herdr/worded-errors.ts";

const FILE_BYTES = 1024 * 1024;
const CLIENT_ID = /^[A-Za-z0-9._-]{1,64}(?![\s\S])/;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "CONNECT", "TRACE"]);

export const clientRequestId = (value: string | null): string | undefined => value !== null && CLIENT_ID.test(value) ? value : undefined;
export const requestMethod = (value: string): string => METHODS.has(value) ? value : "OTHER";

export class RequestLog {
  private readonly file: JsonlFile;
  /** a log that failed once, or was closed, stays off until the next start (a failure with its one warning) */
  private disabled = false;

  constructor(stateDir: string) {
    this.file = new JsonlFile(join(stateDir, "http-requests.jsonl"), { fileBytes: FILE_BYTES, files: 2 });
    try {
      this.file.open();
    } catch (error) {
      this.disable(error);
    }
  }

  private disable(error: unknown): void {
    this.file.close();
    if (this.disabled) return;
    this.disabled = true;
    try {
      console.warn(`Request log disabled: http-requests.jsonl (${errorCode(error)})`);
    } catch { /* A diagnostic failure must not change the response or recurse. */ }
  }

  close(): void {
    this.disabled = true;
    this.file.close();
  }

  async handle(request: Request, dispatch: (headers: Headers) => Promise<Response | undefined>): Promise<Response | undefined> {
    const requestId = crypto.randomUUID();
    const started = performance.now();
    const clientId = clientRequestId(request.headers.get("x-request-id"));
    const headers = new Headers({
      "x-request-id": requestId,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    });
    const context = { id: requestId, route: "unmatched" };
    return requestIdContext.run(context, async () => {
      let response: Response | undefined;
      try {
        response = await dispatch(headers);
      } catch (error) {
        response = errorResponse(error);
      }
      if (response !== undefined) {
        // Only correlation is authoritative. Route-authored security and cache headers win.
        response.headers.set("x-request-id", requestId);
        for (const name of ["x-content-type-options", "referrer-policy"]) {
          const value = headers.get(name);
          if (!response.headers.has(name) && value !== null) response.headers.set(name, value);
        }
      }
      const line = JSON.stringify({
        request_id: requestId,
        ...(clientId === undefined ? {} : { client_request_id: clientId }),
        method: requestMethod(request.method),
        route: context.route,
        status: response?.status ?? 101,
        latency_ms: Math.round((performance.now() - started) * 1000) / 1000,
      }) + "\n";
      try {
        const bytes = Buffer.from(line);
        if (!this.disabled && bytes.length <= 1024) this.file.append(bytes);
      } catch (error) {
        // Never change the answer or recursively log a writer failure.
        this.disable(error);
      }
      return response;
    });
  }
}
