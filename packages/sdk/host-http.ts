/**
 * `code` is the server's error-envelope code when it sent one, so callers can branch on `status`
 * (401 = the token gate) without parsing the message.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly detail: string;
  readonly retryAfterMs: number | null;
  readonly fromStatusText: boolean;
  /** a refused answer's text was typed into the agent first (or may have been): it may be left in its input */
  readonly answerTyped: boolean;

  constructor(url: string, status: number, detail: string, code: string | null, retryAfterMs: number | null = null, fromStatusText = false,
    answerTyped = false) {
    super(`${url} failed (${status}): ${detail}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.retryAfterMs = retryAfterMs;
    this.fromStatusText = fromStatusText;
    this.answerTyped = answerTyped;
  }
}

export const routeMissing = (error: unknown): boolean => error instanceof ApiError && error.status === 404 && error.code === "not_found";

export interface HostHttpOptions {
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** Application-specific wording, evaluated in the caller's current locale. */
  describeError?(code: string): string | undefined;
}

export type HostHttp = ReturnType<typeof createHostHttp>;

/** A host's raw responses, JSON requests and typed failures. Keep the transport instance scoped to the caller. */
export function createHostHttp(options: HostHttpOptions) {
  const apiFetch = (url: string, init?: RequestInit) => options.fetch(url, init);

  async function errorFrom(url: string, response: Response): Promise<ApiError> {
    let detail = response.statusText;
    let fromStatusText = true;
    let code: string | null = null;
    let answerTyped = false;
    try {
      const body = (await response.json()) as { error?: { code?: string; message?: string; answer_typed?: unknown } };
      if (body.error?.message) { detail = body.error.message; fromStatusText = false; }
      if (body.error?.code) code = body.error.code;
      answerTyped = body.error?.answer_typed === true;
    } catch {
    }
    const description = code === null ? undefined : options.describeError?.(code);
    if (description !== undefined) { detail = description; fromStatusText = false; }
    const retryAfter = response.headers.get("retry-after");
    const seconds = retryAfter !== null && /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter.trim()) : null;
    return new ApiError(url, response.status, detail, code, seconds === null ? null : seconds * 1000, fromStatusText, answerTyped);
  }

  async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await apiFetch(url, init);
    if (!response.ok) throw await errorFrom(url, response);
    return (await response.json()) as T;
  }

  async function sendJson(url: string, method: "POST" | "PATCH" | "PUT" | "DELETE", body: unknown, keepalive = false, signal?: AbortSignal): Promise<Response> {
    const response = await apiFetch(url, {
      method,
      headers: { "content-type": "application/json", "x-herdr-machine": "1" },
      body: JSON.stringify(body),
      ...(keepalive ? { keepalive } : {}),
      ...(signal && { signal }),
    });
    if (!response.ok) throw await errorFrom(url, response);
    return response;
  }

  async function postJson<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return (await sendJson(url, "POST", body, false, signal)).json() as Promise<T>;
  }

  return { apiFetch, getJson, postJson, sendJson, errorFrom };
}
