import type { Finding } from "./types.ts";

export type Role = "owner" | "manager" | "staff";

export const MIN_OVERRIDE_REASON = 10;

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
    const reason = request.overrideReason?.trim() ?? "";
    if (reason.length === 0) return { allowed: false, reason: "override_required" };
    if (reason.length < MIN_OVERRIDE_REASON) return { allowed: false, reason: "override_reason_too_short" };
  }
  if (findings.some((f) => f.severity === "yellow") && request.acknowledgedYellow !== true) {
    return { allowed: false, reason: "acknowledgement_required" };
  }
  return { allowed: true, override: hasRed };
}
