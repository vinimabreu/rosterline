export type ErrorCode =
  | "unauthenticated"
  | "forbidden"
  | "bad_origin"
  | "not_found"
  | "invalid_input"
  | "email_taken"
  | "conflict"
  | "overlap"
  | "invalid_bounds"
  | "plan_required"
  | "publish_blocked"
  | "invite_invalid"
  | "not_configured"
  | "rate_limited"
  | "upstream_failed";

const STATUS: Record<ErrorCode, number> = {
  unauthenticated: 401,
  forbidden: 403,
  bad_origin: 403,
  not_found: 404,
  invalid_input: 400,
  email_taken: 409,
  conflict: 409,
  overlap: 409,
  invalid_bounds: 400,
  plan_required: 402,
  publish_blocked: 409,
  invite_invalid: 410,
  not_configured: 503,
  rate_limited: 429,
  upstream_failed: 502,
};

/** An error the client may see: a stable code, a short message and optional details. */
export class AppError extends Error {
  override name = "AppError";
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: unknown;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.status = STATUS[code];
    this.details = details;
  }
}

/** Maps the database's own refusals on shifts to the words the app uses. */
export function fromShiftWrite(error: unknown): never {
  const code = (error as { code?: string }).code;
  if (code === "23P01") throw new AppError("overlap", "this person already has a shift that overlaps this time");
  if (code === "23514") throw new AppError("invalid_bounds", "a shift must end after it starts");
  if (code === "23503") throw new AppError("not_found", "unknown person or location");
  throw error;
}
