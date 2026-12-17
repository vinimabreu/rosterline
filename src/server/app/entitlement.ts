import type pg from "pg";
import { entitlementFor, type Entitlement } from "../billing/entitlement.ts";
import { cheapestPlanWith, PLAN_FEATURES, type Feature, type Plan } from "../billing/plans.ts";
import { AppError } from "./errors.ts";

/** What the organization's subscription allows right now. No subscription = no paid access. */
export async function currentEntitlement(client: pg.PoolClient): Promise<Entitlement & { status: string | null }> {
  const { rows } = await client.query<{ status: string; plan: Plan | null }>("select status, plan from subscriptions");
  const row = rows[0];
  if (!row) return { mode: "none", plan: null, banner: null, status: null };
  return { ...entitlementFor(row.status, row.plan), status: row.status };
}

export const canPublish = (e: Entitlement) => e.mode === "full" || e.mode === "grace";

/** Writes are refused once a subscription has ended; a new organization may still draft before paying. */
export async function requireWritable(client: pg.PoolClient): Promise<void> {
  const e = await currentEntitlement(client);
  if (e.mode === "read_only") throw new AppError("plan_required", "this organization has no active plan, so its schedules are read-only", { entitlement: e });
}

export type ExportFormat = "csv" | "pdf";
const EXPORT_FEATURE: Record<ExportFormat, Feature> = { csv: "csv_export", pdf: "pdf_export" };

/** Exports come with a plan that is running (trial, active or retrying a payment) and includes the format. */
export function canExport(e: Entitlement, format: ExportFormat): boolean {
  return (e.mode === "full" || e.mode === "grace") && e.plan !== null && PLAN_FEATURES[e.plan].includes(EXPORT_FEATURE[format]);
}

export function requireExport(e: Entitlement, format: ExportFormat): void {
  if (canExport(e, format)) return;
  if ((e.mode === "full" || e.mode === "grace") && e.plan !== null) {
    const needs = cheapestPlanWith(EXPORT_FEATURE[format]);
    throw new AppError("plan_required", `${format.toUpperCase()} export is not part of the ${e.plan} plan`, { entitlement: e, format, needs });
  }
  throw new AppError("plan_required", "exports need an active plan or trial", { entitlement: e, format });
}
