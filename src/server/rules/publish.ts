import type { Finding } from "./types.ts";

export type Role = "owner" | "manager" | "staff";

export const MIN_OVERRIDE_REASON = 10;

/**
 * How long a reason reads: characters, not UTF-16 units, leaving out zero-width and other
 * format characters and the spaces around the text. Postgres counts the stored reason in
 * characters too, so whatever passes here also passes its check.
 */
export function visibleLength(text: string): number {
  return [...text.replace(/\p{Cf}/gu, "").trim()].length;
}

export interface PublishRequest {
  role: Role;
  /** Required when any red finding is present. */
  overrideReason?: string;
  /** Required when any yellow finding is present. */
  acknowledgedYellow?: boolean;
}

export type PublishDecision =
  | { allowed: true; override: boolean }
  | {
      allowed: false;
      reason:
        | "not_permitted"
        | "invalid_schedule"
        | "override_required"
        | "override_reason_too_short"
        | "acknowledgement_required";
    };

/**
 * Invalid findings block publishing with no way around them. Red findings need an
 * override with a written reason from a manager or owner. Yellow findings need an
 * acknowledgement.
 */
export function decidePublish(findings: readonly Finding[], request: PublishRequest): PublishDecision {
  if (request.role === "staff") return { allowed: false, reason: "not_permitted" };
  if (findings.some((f) => f.severity === "invalid")) return { allowed: false, reason: "invalid_schedule" };
  const hasRed = findings.some((f) => f.severity === "red");
  if (hasRed) {
    const length = visibleLength(request.overrideReason ?? "");
    if (length === 0) return { allowed: false, reason: "override_required" };
    if (length < MIN_OVERRIDE_REASON) return { allowed: false, reason: "override_reason_too_short" };
  }
  if (findings.some((f) => f.severity === "yellow") && request.acknowledgedYellow !== true) {
    return { allowed: false, reason: "acknowledgement_required" };
  }
  return { allowed: true, override: hasRed };
}
