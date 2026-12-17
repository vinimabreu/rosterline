import { redirect } from "next/navigation.js";
import type { ReactNode } from "react";
import { hoursLabel, schedulePageState } from "../../server/app/pages.ts";
import { appPool, demoWeekStart } from "../../server/app/runtime.ts";
import { assistantConfig, probeQuestions } from "../../server/assistant/runtime.ts";
import { AssistantPanel } from "../_ui/assistant-panel.tsx";
import { coverageSummary } from "../_ui/coverage.ts";
import { AlertIcon, ChevronLeft, ChevronRight, ClockIcon, DownloadIcon, GaugeIcon, ShieldIcon, TeamIcon } from "../_ui/icons.tsx";
import { PlanNotice } from "../_ui/plan-notice.tsx";
import { ScheduleBoard } from "../_ui/schedule-board.tsx";
import { currentToken, oneParam, type SearchParams } from "../_server/session.ts";

export const dynamic = "force-dynamic";

/** "America/New_York" reads as "New York". */
const zoneName = (timeZone: string) => (timeZone.split("/").pop() ?? timeZone).replaceAll("_", " ");

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/** "Dec 21" from "Mon Dec 21". */
const shortDay = (label: string) => label.split(" ").slice(1).join(" ");

function Stat({ icon, label, value, sub, tone }: { icon: ReactNode; label: string; value: string; sub: string; tone?: "red" | "yellow" | "ok" }) {
  return (
    <div className={`stat${tone ? ` ${tone}` : ""}`}>
      <p className="stat-label">
        {icon}
        {label}
      </p>
      <p className="stat-value">{value}</p>
      <p className="stat-sub">{sub}</p>
    </div>
  );
}

export default async function SchedulePage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const page = await schedulePageState(appPool(), await currentToken(), { location: oneParam(params.location), week: oneParam(params.week) ?? demoWeekStart() ?? undefined });
  if (page.kind === "signed_out") redirect("/login");
  if (page.kind === "forbidden") redirect("/my-shifts");

  const href = (location: string | undefined, week: string) => `/schedule?${new URLSearchParams({ ...(location ? { location } : {}), week })}`;
  const exportHref = (locationId: string, format: "csv" | "pdf") => `/api/export/${format}?${new URLSearchParams({ locationId, weekStart: page.weekStart })}`;
  const location = page.location;
  const first = page.days[0]?.label ?? page.weekStart;
  const last = page.days[6]?.label ?? page.weekStart;
  const year = page.weekStart.slice(0, 4);

  const invalid = page.findings.filter((f) => f.severity === "invalid").length;
  const minutes = page.rows.reduce((sum, r) => sum + r.minutes, 0);
  const shifts = page.rows.reduce((sum, r) => sum + r.cells.reduce((n, c) => n + c.length, 0), 0);
  const yellowLine = page.limits?.weeklyYellowMinutes ?? null;
  const over = yellowLine === null ? 0 : page.rows.filter((r) => r.minutes > yellowLine).length;
  const gaps = page.findings.filter((f) => f.ruleId === "coverage").length;
  const status = !page.publication ? { label: "Draft", tone: "" } : page.publication.changedSince ? { label: "Changed since publishing", tone: " yellow" } : { label: "Published", tone: " ok" };

  return (
    <main className="schedule">
      <PlanNotice mode={page.access.mode} banner={page.access.banner} />
      <header className="page-head">
        <div>
          <p className="eyebrow">Schedule</p>
          <div className="title">
            <h1 data-testid="week-title">{location ? location.name : "Schedule"}</h1>
            {location ? (
              <span className={`badge${status.tone}`}>
                <span className="dot" aria-hidden="true" />
                {status.label}
              </span>
            ) : null}
          </div>
          <p className="sub">
            {first} to {last}, {year} · {zoneName(page.timeZone)} time
          </p>
        </div>
        {location ? (
          <div className="actions" data-testid="exports">
            {page.access.canExportCsv ? (
              <a className="btn" href={exportHref(location.id, "csv")} download data-testid="export-csv">
                <DownloadIcon size={16} />
                CSV
              </a>
            ) : (
              <span className="btn disabled" title="Exports come with a plan" aria-disabled="true">
                <DownloadIcon size={16} />
                CSV
              </span>
            )}
            {page.access.canExportPdf ? (
              <a className="btn" href={exportHref(location.id, "pdf")} download data-testid="export-pdf">
                <DownloadIcon size={16} />
                PDF
              </a>
            ) : (
              <span className="btn disabled" title={page.access.canExportCsv ? "PDF export is part of the Pro plan" : "Exports come with a plan"} aria-disabled="true">
                <DownloadIcon size={16} />
                PDF{page.access.canExportCsv ? " (Pro)" : ""}
              </span>
            )}
          </div>
        ) : null}
      </header>

      <div className="toolbar">
        {page.locations.length > 1 ? (
          <nav className="tabs" data-testid="location-tabs" aria-label="Locations">
            {page.locations.map((l) => (
              <a key={l.id} className={l.id === location?.id ? "current" : undefined} aria-current={l.id === location?.id ? "page" : undefined} href={href(l.id, page.weekStart)}>
                {l.name}
              </a>
            ))}
          </nav>
        ) : (
          <span />
        )}
        <div className="week-nav" aria-label="Week">
          <a className="btn icon-only" href={href(location?.id, page.prevWeek)} aria-label="Previous week" title="Previous week">
            <ChevronLeft size={16} />
          </a>
          <span className="week-label">
            Week of {shortDay(first)}
          </span>
          <a className="btn icon-only" href={href(location?.id, page.nextWeek)} aria-label="Next week" title="Next week">
            <ChevronRight size={16} />
          </a>
        </div>
      </div>

      {location ? (
        <>
          <section className="stats" aria-label="This week in numbers">
            <Stat icon={<ClockIcon size={15} />} label="Scheduled" value={minutes ? hoursLabel(minutes) : "0 h"} sub={`${plural(shifts, "shift")} across 7 days`} />
            <Stat
              icon={<TeamIcon size={15} />}
              label="People"
              value={String(page.rows.length)}
              sub={yellowLine === null ? "on this week" : over ? `${over} over ${hoursLabel(yellowLine)}` : `all at or under ${hoursLabel(yellowLine)}`}
              {...(over ? { tone: "yellow" as const } : {})}
            />
            <Stat
              icon={<ShieldIcon size={15} />}
              label="Coverage"
              value={gaps ? plural(gaps, "gap") : "Covered"}
              sub={coverageSummary(page.coverage, page.dayparts)}
              tone={gaps ? "red" : "ok"}
            />
            <Stat
              icon={page.red + invalid > 0 ? <AlertIcon size={15} /> : <GaugeIcon size={15} />}
              label="Findings"
              value={page.findings.length ? [invalid ? `${invalid} invalid` : "", page.red ? `${page.red} red` : "", page.yellow ? `${page.yellow} yellow` : ""].filter(Boolean).join(", ") : "None"}
              sub={invalid ? "fix before publishing" : page.red ? "publishing needs a written reason" : page.yellow ? "acknowledge before publishing" : "ready to publish"}
              tone={invalid || page.red ? "red" : page.yellow ? "yellow" : "ok"}
            />
          </section>
          <ScheduleBoard
            page={{ ...page, location }}
            assistant={
              <AssistantPanel locationId={location.id} weekStart={page.weekStart} canAsk={page.access.canAsk} configured={page.access.assistantConfigured} replay={page.assistant.replay} suggestions={page.assistant.suggestions} probes={probeQuestions(assistantConfig())} />
            }
          />
        </>
      ) : (
        <div className="card empty-state" data-testid="no-locations">
          <h2>No locations yet</h2>
          <p className="muted">{page.role === "owner" ? <a href="/team">Add the first one in Team.</a> : "Ask the owner to add one."}</p>
        </div>
      )}
    </main>
  );
}
