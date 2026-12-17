import { candidateService, candidateView, discardCandidate, resumeCandidate } from "../agents/resume-candidate-service.ts";
import { badRequest, jsonResponse, readJsonObject } from "../platform/http.ts";

/** local patch 26: the conversations no report brings back (resume-candidates.ts), and a person's resume or discard of one. */
export const RESUME_CANDIDATES_PATH = "/api/resume-candidates";
export const RESUME_CANDIDATE_RESUME_PATH = "/api/resume-candidates/resume";
export const RESUME_CANDIDATE_DISCARD_PATH = "/api/resume-candidates/discard";

const headers = { "cache-control": "no-store" };

export async function handleResumeCandidateRequest(request: Request, pathname: string, options: { readOnly: boolean; holdOpen?: (seconds: number) => void }): Promise<Response | null> {
  if (pathname !== RESUME_CANDIDATES_PATH && pathname !== RESUME_CANDIDATE_RESUME_PATH && pathname !== RESUME_CANDIDATE_DISCARD_PATH) return null;
  if (options.readOnly) return jsonResponse({ error: { code: "read_only", message: "this device can only watch" } }, 403);
  const service = candidateService();
  if (pathname === RESUME_CANDIDATES_PATH) {
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const candidates = service === null ? [] : service.store.list().map((entry) => candidateView(service, entry));
    return jsonResponse({ candidates }, 200, headers);
  }
  if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
  const body = await readJsonObject<{ id?: unknown; confirm?: unknown }>(request);
  if (body instanceof Response) return body;
  if (typeof body.id !== "string" || body.id === "") return badRequest("invalid_id", "id must name a kept conversation");
  if (service === null) return jsonResponse({ error: { code: "unsupported", message: "Kept conversations need herdr-core on this PC." } }, 409, headers);
  if (pathname === RESUME_CANDIDATE_DISCARD_PATH) {
    const answer = discardCandidate(service, body.id);
    return jsonResponse(answer.body, answer.status, headers);
  }
  const confirm = Array.isArray(body.confirm) ? body.confirm.filter((word): word is string => word === "executable" || word === "config") : [];
  // agent.start waits up to a minute for the agent to come up
  options.holdOpen?.(90);
  const answer = await resumeCandidate(service, body.id, confirm);
  return jsonResponse(answer.body, answer.status, headers);
}
