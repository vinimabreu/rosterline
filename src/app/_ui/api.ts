// Browser side of the JSON API. Every write in the UI goes through these routes, so the
// Origin check and the error mapping live in one place on the server. This module must
// not import anything from src/server except types.

export type ApiFailure = { ok: false; status: number; error: string; message: string; details?: unknown };
export type ApiResult<T> = { ok: true; status: number; data: T } | ApiFailure;

export async function api<T = unknown>(path: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" = "POST", body?: unknown): Promise<ApiResult<T>> {
  const init: RequestInit = { method, credentials: "same-origin", cache: "no-store" };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    return { ok: false, status: 0, error: "network", message: "Could not reach the server. Check the connection and try again." };
  }
  const data = (await response.json().catch(() => null)) as { error?: string; message?: string; details?: unknown } | null;
  if (response.ok) return { ok: true, status: response.status, data: data as T };
  return { ok: false, status: response.status, error: data?.error ?? "error", message: data?.message ?? `Request failed (${response.status})`, details: data?.details };
}

const PUBLISH_REASONS: Record<string, string> = {
  override_required: "This week has red findings. Write why it should go out anyway (at least 10 characters).",
  override_reason_too_short: "The reason needs at least 10 characters.",
  acknowledgement_required: "Tick the box to confirm you saw the yellow findings.",
  invalid_schedule: "Fix the invalid shifts before publishing.",
  not_permitted: "Only owners and managers publish schedules.",
};

/** One line a person can act on. */
/** API messages are lower case so they read well inside logs; on screen they start a sentence. */
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;

export function describeFailure(failure: ApiFailure): string {
  if (failure.error === "publish_blocked") return PUBLISH_REASONS[failure.message] ?? sentence(failure.message);
  if (failure.error === "plan_required") return `${failure.message}. See Billing.`;
  if (failure.error === "invalid_input" && Array.isArray(failure.details)) {
    return sentence((failure.details as Array<{ path: string; message: string }>).map((d) => (d.path ? `${d.path}: ${d.message}` : d.message)).join("; "));
  }
  return sentence(failure.message);
}
