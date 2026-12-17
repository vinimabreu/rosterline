import { redirect } from "next/navigation.js";
import { dayLabel, schedulePageState } from "../../server/app/pages.ts";
import { appPool } from "../../server/app/runtime.ts";
import { AssistantPanel } from "../_ui/assistant-panel.tsx";
import { PlanNotice } from "../_ui/plan-notice.tsx";
import { ScheduleBoard } from "../_ui/schedule-board.tsx";
import { currentToken, oneParam, type SearchParams } from "../_server/session.ts";

export const dynamic = "force-dynamic";

export default async function SchedulePage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const page = await schedulePageState(appPool(), await currentToken(), { location: oneParam(params.location), week: oneParam(params.week) });
  if (page.kind === "signed_out") redirect("/login");
  if (page.kind === "forbidden") redirect("/my-shifts");

  const href = (location: string | undefined, week: string) => `/schedule?${new URLSearchParams({ ...(location ? { location } : {}), week })}`;
  const exportHref = (locationId: string, format: "csv" | "pdf") => `/api/export/${format}?${new URLSearchParams({ locationId, weekStart: page.weekStart })}`;
  const location = page.location;
  return (
    <main>
      <PlanNotice mode={page.access.mode} banner={page.access.banner} />
      <div className="toolbar">
        <h1 data-testid="week-title">
          {location ? location.name : "Schedule"} · week of {dayLabel(page.weekStart)}
        </h1>
        <span className="spacer" />
        <a className="pill" href={href(location?.id, page.prevWeek)}>
          Previous week
        </a>
        <a className="pill" href={href(location?.id, page.nextWeek)}>
          Next week
        </a>
      </div>
      {page.locations.length > 1 ? (
        <div className="toolbar" data-testid="location-tabs">
          {page.locations.map((l) => (
            <a key={l.id} className={`pill${l.id === location?.id ? " current" : ""}`} href={href(l.id, page.weekStart)}>
              {l.name}
            </a>
          ))}
        </div>
      ) : null}
      <p className="muted">Times are {page.timeZone} time.</p>
      {location ? (
        <>
          <div className="toolbar" data-testid="exports">
            <span className="muted">Export this week:</span>
            {page.access.canExportCsv ? (
              <a className="pill" href={exportHref(location.id, "csv")} download data-testid="export-csv">
                CSV
              </a>
            ) : (
              <span className="pill disabled" title="Exports come with a plan">
                CSV
              </span>
            )}
            {page.access.canExportPdf ? (
              <a className="pill" href={exportHref(location.id, "pdf")} download data-testid="export-pdf">
                PDF
              </a>
            ) : (
              <span className="pill disabled" title={page.access.canExportCsv ? "PDF export is part of the Pro plan" : "Exports come with a plan"}>
                PDF{page.access.canExportCsv ? " (Pro)" : ""}
              </span>
            )}
          </div>
          <div className="card">
            <h2>
              Findings: {page.red} red, {page.yellow} yellow
            </h2>
            {page.findings.length === 0 ? (
              <p className="muted" data-testid="no-findings">
                Nothing to fix this week.
              </p>
            ) : (
              <ul className="findings" data-testid="findings">
                {page.findings.map((f, i) => (
                  <li key={`${f.ruleId}-${f.date}-${i}`} className={f.severity} data-rule={f.ruleId}>
                    {f.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <AssistantPanel locationId={location.id} weekStart={page.weekStart} canAsk={page.access.canAsk} configured={page.access.assistantConfigured} replay={page.assistant.replay} suggestions={page.assistant.suggestions} />
          <ScheduleBoard page={{ ...page, location }} />
        </>
      ) : (
        <div className="card" data-testid="no-locations">
          <p>
            There are no locations yet. {page.role === "owner" ? <a href="/team">Add the first one in Team.</a> : "Ask the owner to add one."}
          </p>
        </div>
      )}
    </main>
  );
}
