"use client";

import { useRouter } from "next/navigation.js";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { GridShift, SchedulePage } from "../../server/app/pages.ts";
import { api, describeFailure } from "./api.ts";
import { coverageSummary, measuredDayparts } from "./coverage.ts";
import { AlertIcon, CircleCheckIcon, CircleIcon, ClockIcon, CloseIcon, GaugeIcon, MoonIcon, PlusIcon, ShieldIcon } from "./icons.tsx";

const STATIONS = ["line", "server", "host", "dish"] as const;
const STATION_LABEL: Record<string, string> = { line: "Line", server: "Server", host: "Host", dish: "Dish" };
const SEVERITY_LABEL: Record<string, string> = { invalid: "Invalid", red: "Red", yellow: "Yellow" };
const RULE_ICON: Record<string, ReactNode> = {
  clopening: <MoonIcon size={16} />,
  weekly_hours: <GaugeIcon size={16} />,
  coverage: <ShieldIcon size={16} />,
  no_overlap: <AlertIcon size={16} />,
  shift_bounds: <ClockIcon size={16} />,
};

type Page = SchedulePage & { location: NonNullable<SchedulePage["location"]> };
type Finding = Page["findings"][number];

const DAY_MINUTES = 24 * 60;
const two = (n: number) => String(n).padStart(2, "0");

/** "16:30" to minutes after midnight. Positions come from the local strings, never from Date. */
const minutesOf = (time: string) => {
  const [h = 0, m = 0] = time.split(":").map(Number);
  return h * 60 + m;
};

/** "7.5 h" for minutes, the way the grid writes hours. */
const hours = (minutes: number) => {
  const h = minutes / 60;
  return `${Number.isInteger(h) ? h : Math.round(h * 10) / 10} h`;
};

/** Quarter hours in 24-hour time; an existing shift's own time is kept even off the quarter. */
const QUARTERS = Array.from({ length: 96 }, (_, i) => `${two(Math.floor(i / 4))}:${two((i % 4) * 15)}`);
const timeChoices = (current: string | undefined) => (current && !QUARTERS.includes(current) ? [...QUARTERS, current].sort() : QUARTERS);

/**
 * The hours each day column shows: an hour before the earliest start to an hour after the
 * latest end, at least six hours, never past midnight. A shift that runs into the next day
 * is drawn to the column's end and labelled "+1".
 */
function dayWindow(rows: Page["rows"]): [number, number] {
  let first = Infinity;
  let last = -Infinity;
  for (const row of rows)
    for (const cell of row.cells)
      for (const s of cell) {
        first = Math.min(first, minutesOf(s.start));
        last = Math.max(last, s.endsNextDay ? DAY_MINUTES : minutesOf(s.end));
      }
  if (!Number.isFinite(first)) return [6 * 60, DAY_MINUTES];
  const start = Math.max(0, Math.floor(first / 60) * 60 - 60);
  const end = Math.min(DAY_MINUTES, Math.ceil(last / 60) * 60 + 60);
  return end - start < 360 ? [Math.max(0, end - 360), end] : [start, end];
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

/** The station a person works most this week, for the avatar's colour. */
const mainStation = (row: Page["rows"][number]) => {
  const count = new Map<string, number>();
  for (const s of row.cells.flat()) count.set(s.station, (count.get(s.station) ?? 0) + s.minutes);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "none";
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-17 11:48" (the location's own clock) to "Dec 17 at 11:48". */
const stamp = (local: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2})$/.exec(local);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])} at ${m[4]}` : local;
};

/** One line per rule family: what this group measures and how the week stands against it. */
function RuleChecks({ findings, limits, dayparts, coverage }: { findings: Finding[]; limits: NonNullable<Page["limits"]>; dayparts: Page["dayparts"]; coverage: Page["coverage"] }) {
  const count = (rule: string) => findings.filter((f) => f.ruleId === rule);
  const rest = count("clopening");
  const weekly = count("weekly_hours");
  const gaps = count("coverage");
  const invalid = findings.filter((f) => f.ruleId === "no_overlap" || f.ruleId === "shift_bounds");
  const weeklyRed = weekly.filter((f) => f.severity === "red").length;
  const checks = [
    {
      icon: <MoonIcon size={16} />,
      name: "Rest between shifts",
      rule: `At least ${hours(limits.minRestMinutes)}`,
      status: rest.length ? `${rest.length} short` : "Passes",
      tone: rest.length ? "red" : "ok",
    },
    {
      icon: <GaugeIcon size={16} />,
      name: "Weekly hours",
      rule: `Yellow above ${hours(limits.weeklyYellowMinutes)}, red above ${hours(limits.weeklyRedMinutes)}`,
      status: weekly.length ? `${weekly.length} over` : "Passes",
      tone: weeklyRed ? "red" : weekly.length ? "yellow" : "ok",
    },
    {
      icon: <ShieldIcon size={16} />,
      name: "Coverage",
      rule: coverageSummary(coverage, dayparts),
      status: gaps.length ? `${gaps.length} gap${gaps.length === 1 ? "" : "s"}` : "Passes",
      tone: gaps.length ? "red" : "ok",
    },
    {
      icon: <ClockIcon size={16} />,
      name: "Shift times",
      rule: "No overlaps; every shift ends after it starts",
      status: invalid.length ? `${invalid.length} invalid` : "Passes",
      tone: invalid.length ? "red" : "ok",
    },
  ];
  return (
    <div className="checks">
      <h3>Rules checked</h3>
      <ul>
        {checks.map((c) => (
          <li key={c.name} className={c.tone}>
            <span className="c-icon" aria-hidden="true">
              {c.icon}
            </span>
            <span className="c-text">
              <b>{c.name}</b>
              <small>{c.rule}</small>
            </span>
            <span className={`c-status ${c.tone}`}>
              {c.tone === "ok" ? <CircleCheckIcon size={14} /> : <AlertIcon size={14} />}
              {c.status}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** An example reason that fits the first red finding, so the box shows what a reason looks like. */
const reasonExample = (findings: Finding[]) => {
  const f = findings.find((x) => x.severity === "red");
  const who = f?.person ?? "The team";
  if (f?.ruleId === "clopening") return `For example: ${who} asked to swap and agreed to the short rest.`;
  if (f?.ruleId === "weekly_hours") return `For example: ${who} asked for the extra hours this week.`;
  if (f?.ruleId === "coverage") return "For example: a manager covers the open station that night.";
  return "For example: agreed with the team; a cover is on call.";
};

type Drawer = { mode: "add"; date?: string } | { mode: "edit"; shift: GridShift } | null;

/** The week with its findings, the publish steps, the timeline and the shift drawer. */
export function ScheduleBoard({ page, assistant }: { page: Page; assistant: ReactNode }) {
  const [drawer, setDrawer] = useState<Drawer>(null);
  // The control that opened the drawer, recorded before the drawer's first field takes focus, to hand focus back on close.
  const opener = useRef<HTMLElement | null>(null);
  const show = (d: NonNullable<Drawer>) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDrawer(d);
  };
  const hide = () => {
    setDrawer(null);
    if (opener.current?.isConnected) opener.current.focus();
  };

  const [from, to] = dayWindow(page.rows);
  const span = to - from;
  const dayIndex = new Map(page.days.map((d, i) => [d.date, i]));
  const shiftById = new Map(page.rows.flatMap((row) => row.cells.flat().map((s) => [s.id, s] as const)));
  const personName = new Map(page.rows.map((r) => [r.personId, r.personName]));
  /** Percent across the whole track for a day and a minute, held inside that day's window. */
  const at = (day: number, minute: number) => ((day + Math.min(1, Math.max(0, (minute - from) / span))) / 7) * 100;
  /** Percent inside one day column. */
  const inDay = (minute: number) => Math.min(100, Math.max(0, ((minute - from) / span) * 100));
  const ticks: number[] = [];
  for (let m = Math.floor(from / 180) * 180 + 180; m < to; m += 180) ticks.push(m);

  // A short rest is drawn between the two shifts of the finding, when both are this week.
  const rests = page.findings.flatMap((f) => {
    if (!f.rest || f.shiftIds.length !== 2) return [];
    const [a, b] = f.shiftIds.map((id) => shiftById.get(id));
    if (!a || !b || a.personId !== b.personId) return [];
    const da = dayIndex.get(a.date);
    const db = dayIndex.get(b.date);
    if (da === undefined || db === undefined) return [];
    const left = at(da + (a.endsNextDay ? 1 : 0), minutesOf(a.end));
    const right = at(db, minutesOf(b.start));
    return right > left ? [{ personId: a.personId, left, right, label: `${f.rest} rest` }] : [];
  });
  const coverage = page.findings.filter((f) => f.ruleId === "coverage" && f.gaps.length > 0);
  const measured = measuredDayparts(page.coverage);
  const perDay = page.days.map((_, i) => {
    const cells = page.rows.map((r) => r.cells[i] ?? []);
    return { people: cells.filter((c) => c.length > 0).length, minutes: cells.flat().reduce((sum, s) => sum + s.minutes, 0) };
  });
  const busiest = Math.max(1, ...perDay.map((d) => d.minutes));
  const limits = page.limits;
  const meterMax = limits ? limits.weeklyRedMinutes * 1.1 : 3300;

  /** The shift a finding points at: the later one of a short rest, otherwise the first on this sheet. */
  const shiftOf = (f: Finding) => {
    if (f.ruleId === "coverage") return undefined;
    const ids = f.ruleId === "clopening" ? [...f.shiftIds].reverse() : f.shiftIds;
    return ids.map((id) => shiftById.get(id)).find(Boolean);
  };
  const dayName = (date: string) => page.days.find((d) => d.date === date)?.label ?? date;
  const shiftLabel = (s: GridShift) =>
    `${personName.get(s.personId) ?? "Someone"}, ${STATION_LABEL[s.station] ?? s.station}, ${dayName(s.date)}, ${s.start} to ${s.end}${s.endsNextDay ? " the next day" : ""}, ${s.hours}${s.flagged ? ", part of a finding" : ""}`;
  const open = (s: GridShift) => page.access.canWrite && show({ mode: "edit", shift: s });

  return (
    <>
      <div className="board-top">
        <section className="card findings-card" aria-labelledby="findings-title">
          <div className="card-head">
            <h2 id="findings-title">Findings</h2>
            {page.findings.length ? (
              <span className="counts">
                {page.red ? <span className="badge red">{page.red} red</span> : null}
                {page.yellow ? <span className="badge yellow">{page.yellow} yellow</span> : null}
              </span>
            ) : null}
          </div>
          {page.findings.length === 0 ? (
            <div className="all-clear" data-testid="no-findings">
              <CircleCheckIcon size={22} />
              <div>
                <b>Nothing to fix this week.</b>
                <p className="muted small">Every rule passes for {page.location.name}.</p>
              </div>
            </div>
          ) : (
            <ul className="findings" data-testid="findings">
              {page.findings.map((f, i) => {
                const target = shiftOf(f);
                return (
                  <li key={`${f.ruleId}-${f.date}-${i}`} className={f.severity} data-rule={f.ruleId}>
                    <span className={`f-icon ${f.severity}`} aria-hidden="true">
                      {RULE_ICON[f.ruleId] ?? <AlertIcon size={16} />}
                    </span>
                    <div className="f-body">
                      <p className="f-title">
                        <b>{f.title}</b>
                        {f.person ? <span> · {f.person}</span> : null}
                        <span className="muted"> · {f.day}</span>
                      </p>
                      <p className="f-detail">{f.detail}</p>
                    </div>
                    <div className="f-side">
                      <span className={`badge ${f.severity === "yellow" ? "yellow" : "red"}${f.severity === "invalid" ? " solid" : ""}`}>{SEVERITY_LABEL[f.severity] ?? f.severity}</span>
                      {target && page.access.canWrite ? (
                        <button type="button" className="ghost small" onClick={() => open(target)}>
                          Show shift
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {limits ? <RuleChecks findings={page.findings} limits={limits} dayparts={page.dayparts} coverage={page.coverage} /> : null}
        </section>
        <PublishPanel page={page} />
      </div>

      <section className="card timeline" aria-labelledby="week-heading">
        <div className="card-head pad">
          <h2 id="week-heading">Week</h2>
          <div className="legend">
            {STATIONS.map((s) => (
              <span className="key" key={s}>
                <i className={`swatch ${s}`} aria-hidden="true" />
                {STATION_LABEL[s]}
              </span>
            ))}
            <span className="key">
              <i className="swatch flagged" aria-hidden="true" />
              In a finding
            </span>
            {page.dayparts && measured.length ? (
              <span className="key">
                <i className="swatch daypart" aria-hidden="true" />
                {measured.length === 2 ? "Lunch and dinner" : measured[0] === "lunch" ? "Lunch" : "Dinner"}, where coverage is measured
              </span>
            ) : null}
          </div>
          {page.access.canWrite ? (
            <button type="button" className="end small" onClick={() => show({ mode: "add" })} data-testid="add-shift">
              <PlusIcon size={16} />
              Add shift
            </button>
          ) : null}
        </div>
        {page.rows.length === 0 ? (
          <div className="empty-state" data-testid="grid-empty">
            <h3>No shifts at {page.location.name} this week yet</h3>
            <p className="muted">{page.access.canWrite ? "Add the first shift, or open another week." : "Nothing is scheduled for this week."}</p>
          </div>
        ) : (
          <>
            <div className="tl-scroll">
              <div className="tl" data-testid="week-grid">
                <div className="tl-head">
                  <div className="tl-person">
                    Team
                    <small>hours this week</small>
                  </div>
                  <div className="tl-days">
                    {page.days.map((d, i) => {
                      const [weekday, ...rest] = d.label.split(" ");
                      const day = perDay[i] ?? { people: 0, minutes: 0 };
                      return (
                        <div className={`tl-day${i >= 5 ? " weekend" : ""}`} key={d.date}>
                          <div className="tl-day-top">
                            <b>
                              {weekday} <span>{rest.join(" ")}</span>
                            </b>
                            <small title="People on shift and hours scheduled">
                              {day.people} on · {hours(day.minutes)}
                            </small>
                          </div>
                          <div className="load" aria-hidden="true">
                            <i style={{ width: `${(day.minutes / busiest) * 100}%` }} />
                          </div>
                          <div className="tl-ticks" aria-hidden="true">
                            {ticks.map((m) => (
                              <span key={m} style={{ left: `${inDay(m)}%` }}>
                                {two(m / 60)}
                              </span>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div className="tl-body">
                  <div className="tl-bands" aria-hidden="true">
                    {page.days.map((d, i) => (
                      <div className={`tl-band-day${i >= 5 ? " weekend" : ""}`} key={d.date}>
                        {page.dayparts
                          ? measured.map((part) => {
                              const w = page.dayparts?.[part];
                              if (!w) return null;
                              const l = inDay(minutesOf(w.start));
                              const r = inDay(minutesOf(w.end));
                              return r > l ? <i key={part} className="daypart" style={{ left: `${l}%`, width: `${r - l}%` }} /> : null;
                            })
                          : null}
                        {ticks.map((m) => (
                          <i key={m} className="hour" style={{ left: `${inDay(m)}%` }} />
                        ))}
                        {coverage
                          .filter((f) => f.date === d.date)
                          .flatMap((f) => f.gaps)
                          .map((g, k) => {
                            const l = inDay(minutesOf(g.start));
                            const r = inDay(g.end === "00:00" ? DAY_MINUTES : minutesOf(g.end));
                            return r > l ? <i key={k} className="gap-band" style={{ left: `${l}%`, width: `${r - l}%` }} /> : null;
                          })}
                      </div>
                    ))}
                  </div>
                  {page.rows.map((row) => {
                    const stations = [...new Set(row.cells.flat().map((s) => STATION_LABEL[s.station] ?? s.station))];
                    const rowRests = rests.filter((r) => r.personId === row.personId);
                    const level = limits ? (row.minutes > limits.weeklyRedMinutes ? "red" : row.minutes > limits.weeklyYellowMinutes ? "yellow" : "ok") : "ok";
                    return (
                      <div className={`tl-row${rowRests.length ? " has-rest" : ""}`} key={row.personId}>
                        <div className="tl-person">
                          <span className={`avatar st-${mainStation(row)}`} aria-hidden="true">
                            {initials(row.personName)}
                          </span>
                          <span className="name">
                            <b>{row.personName}</b>
                            <small>
                              <span className={`hrs ${level}`}>{row.hours}</span>
                              {stations.length ? ` · ${stations.join(", ")}` : ""}
                            </small>
                            {limits ? (
                              <span
                                className={`meter ${level}`}
                                role="img"
                                aria-label={`${row.hours} scheduled; yellow above ${hours(limits.weeklyYellowMinutes)}, red above ${hours(limits.weeklyRedMinutes)}`}
                                title={`${row.hours} scheduled; yellow above ${hours(limits.weeklyYellowMinutes)}, red above ${hours(limits.weeklyRedMinutes)}`}
                              >
                                <i style={{ width: `${Math.min(100, (row.minutes / meterMax) * 100)}%` }} />
                                <b style={{ left: `${(limits.weeklyYellowMinutes / meterMax) * 100}%` }} />
                              </span>
                            ) : null}
                          </span>
                        </div>
                        <div className="tl-track">
                          {row.cells.flatMap((cell, day) =>
                            cell.map((s) => {
                              const left = at(day, minutesOf(s.start));
                              const end = s.endsNextDay ? DAY_MINUTES + minutesOf(s.end) : minutesOf(s.end);
                              const right = at(day, end);
                              const label = shiftLabel(s);
                              const editing = drawer?.mode === "edit" && drawer.shift.id === s.id;
                              return (
                                <button
                                  key={s.id}
                                  type="button"
                                  className={`chip ${s.station}${s.flagged ? " flagged" : ""}${editing ? " editing" : ""}`}
                                  style={{ left: `calc(${left}% + 2px)`, width: `calc(${right - left}% - 4px)` }}
                                  data-testid="shift"
                                  data-start={s.start}
                                  aria-label={label}
                                  title={label}
                                  disabled={!page.access.canWrite}
                                  onClick={() => open(s)}
                                >
                                  <span className="t">{s.start}</span>
                                  <small className="end">
                                    {s.end}
                                    {s.endsNextDay ? " +1" : ""}
                                  </small>
                                </button>
                              );
                            }),
                          )}
                          {rowRests.map((r, i) => (
                            <div key={i} className="rest" style={{ left: `${r.left}%`, width: `${r.right - r.left}%` }} aria-hidden="true">
                              <span>{r.label}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                  {coverage.length ? (
                    <div className="tl-row coverage-row">
                      <div className="tl-person">
                        <span className="avatar warn" aria-hidden="true">
                          <ShieldIcon size={14} />
                        </span>
                        <span className="name">
                          <b>Coverage</b>
                          <small>{coverage.length === 1 ? "1 gap" : `${coverage.length} gaps`}</small>
                        </span>
                      </div>
                      <div className="tl-track">
                        {coverage.flatMap((f) => {
                          const day = dayIndex.get(f.date);
                          if (day === undefined) return [];
                          return f.gaps.map((g, k) => {
                            const left = at(day, minutesOf(g.start));
                            const right = at(day, g.end === "00:00" ? DAY_MINUTES : minutesOf(g.end));
                            const who = f.station ? STATION_LABEL[f.station] : "Staff";
                            return (
                              <div key={`${f.date}-${k}`} className="gap" style={{ left: `calc(${left}% + 2px)`, width: `calc(${right - left}% - 4px)` }} title={f.detail}>
                                <span className="t">{who}</span>
                                <small className="end">
                                  {g.onFloor} of {f.needed ?? "?"}
                                </small>
                                <span className="sr-only">{f.detail}</span>
                              </div>
                            );
                          });
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="daylist">
              {page.days.map((d, i) => {
                const shifts = page.rows
                  .flatMap((r) => r.cells[i] ?? [])
                  .sort((a, b) => a.start.localeCompare(b.start) || (personName.get(a.personId) ?? "").localeCompare(personName.get(b.personId) ?? ""));
                const day = perDay[i] ?? { people: 0, minutes: 0 };
                const dayGaps = coverage.filter((f) => f.date === d.date);
                return (
                  <section key={d.date} className="dl-day" aria-label={d.label}>
                    <h3>
                      {d.label}
                      <small>
                        {day.people} on · {hours(day.minutes)}
                      </small>
                    </h3>
                    {dayGaps.map((f, k) => (
                      <p key={k} className="dl-gap">
                        <ShieldIcon size={14} />
                        {f.detail}
                      </p>
                    ))}
                    {shifts.length === 0 ? <p className="muted small">No shifts.</p> : null}
                    <ul>
                      {shifts.map((s) => (
                        <li key={s.id}>
                          <button type="button" className={`dl-shift ${s.station}${s.flagged ? " flagged" : ""}`} disabled={!page.access.canWrite} onClick={() => open(s)} aria-label={shiftLabel(s)}>
                            <span className="t">
                              {s.start} to {s.end}
                              {s.endsNextDay ? " +1" : ""}
                            </span>
                            <span className="n">{personName.get(s.personId)}</span>
                            <span className="s">{STATION_LABEL[s.station]}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          </>
        )}
        {page.access.canWrite && page.rows.length > 0 ? <p className="foot pad">Select a shift to change or delete it. Times are the restaurant&apos;s own.</p> : null}
      </section>

      {assistant}

      {drawer ? <ShiftDrawer page={page} drawer={drawer} findings={page.findings} onClose={hide} /> : null}
    </>
  );
}

/** A person's hours this week against the yellow and red lines, for the shift drawer. */
function WeekMeter({ person, limits }: { person: Page["rows"][number]; limits: NonNullable<Page["limits"]> }) {
  const max = limits.weeklyRedMinutes * 1.1;
  const level = person.minutes > limits.weeklyRedMinutes ? "red" : person.minutes > limits.weeklyYellowMinutes ? "yellow" : "ok";
  const at = (m: number) => `${Math.min(100, (m / max) * 100)}%`;
  return (
    <div className="week-meter">
      <p>
        <span>This week</span>
        <b className={`hrs ${level}`}>{person.hours}</b>
      </p>
      <span className={`meter big ${level}`} aria-hidden="true">
        <i style={{ width: at(person.minutes) }} />
        <b style={{ left: at(limits.weeklyYellowMinutes) }} />
        <b className="red-line" style={{ left: at(limits.weeklyRedMinutes) }} />
      </span>
      <p className="muted small">
        Yellow above {hours(limits.weeklyYellowMinutes)}, red above {hours(limits.weeklyRedMinutes)}.
      </p>
    </div>
  );
}

function ShiftDrawer({ page, drawer, findings, onClose }: { page: Page; drawer: NonNullable<Drawer>; findings: Finding[]; onClose: () => void }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const editing = drawer.mode === "edit" ? drawer.shift : null;
  const related = editing ? findings.filter((f) => f.ruleId !== "coverage" && f.shiftIds.includes(editing.id)) : [];
  const person = editing ? page.rows.find((r) => r.personId === editing.personId) : undefined;
  const dayName = (date: string) => page.days.find((d) => d.date === date)?.label ?? date;

  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Runs once per opening. Esc closes; Tab stays inside the drawer. The board hands focus back on close.
  // Editing opens on the drawer itself, so the shift is read first; adding a shift starts in the person field.
  useEffect(() => {
    if (drawer.mode === "edit") panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return close.current();
      if (e.key !== "Tab" || !panel.current) return;
      const items = [...panel.current.querySelectorAll<HTMLElement>("button, select, input, textarea, [href]")].filter((el) => !el.hasAttribute("disabled"));
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) (e.preventDefault(), last.focus());
      else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function save(form: HTMLFormElement) {
    const data = new FormData(form);
    const body = {
      locationId: page.location.id,
      personId: String(data.get("personId")),
      station: String(data.get("station")),
      date: String(data.get("date")),
      start: String(data.get("start")),
      end: String(data.get("end")),
    };
    setBusy(true);
    setError(null);
    const r = editing ? await api(`/api/shifts/${editing.id}`, "PATCH", body) : await api("/api/shifts", "POST", body);
    setBusy(false);
    if (!r.ok) return setError(r.error === "overlap" ? "That person already has a shift at that time." : describeFailure(r));
    onClose();
    router.refresh();
  }

  async function remove() {
    if (!editing) return;
    setBusy(true);
    setError(null);
    const r = await api(`/api/shifts/${editing.id}`, "DELETE");
    setBusy(false);
    if (!r.ok) return setError(describeFailure(r));
    onClose();
    router.refresh();
  }

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title" ref={panel} tabIndex={-1}>
        <div className="drawer-head">
          <h2 id="drawer-title">{editing ? "Edit shift" : "Add a shift"}</h2>
          <button type="button" className="ghost icon-only" onClick={onClose} aria-label="Close" title="Close">
            <CloseIcon />
          </button>
        </div>
        {editing ? (
          <div className="drawer-summary">
            <div className={`shift-card ${editing.station}${editing.flagged ? " flagged" : ""}`}>
              <span className={`avatar st-${editing.station}`} aria-hidden="true">
                {initials(person?.personName ?? "")}
              </span>
              <div className="shift-card-body">
                <p className="shift-card-who">
                  <b>{person?.personName ?? "Someone"}</b>
                  <span>{STATION_LABEL[editing.station] ?? editing.station}</span>
                </p>
                <p className="shift-card-when">
                  {dayName(editing.date)} · {editing.start} to {editing.end}
                  {editing.endsNextDay ? " the next day" : ""} · {editing.hours}
                </p>
              </div>
              {editing.flagged ? <span className="badge red">In a finding</span> : null}
            </div>
            {person && page.limits ? (
              <WeekMeter person={person} limits={page.limits} />
            ) : null}
            {related.map((f, i) => (
              <p key={i} className={`notice ${f.severity === "yellow" ? "warn" : "stop"} small`}>
                <b>{f.title}.</b> {f.detail}
              </p>
            ))}
          </div>
        ) : (
          <p className="muted small">New shifts are drafts until the week is published.</p>
        )}
        <form
          key={editing?.id ?? "new"}
          className="stack"
          data-testid="shift-form"
          onSubmit={(e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            void save(e.currentTarget);
          }}
        >
          <label>
            Person
            <select name="personId" defaultValue={editing?.personId ?? ""} required autoFocus={!editing}>
              <option value="" disabled>
                Choose…
              </option>
              {page.people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <div className="row">
            <label>
              Station
              <select name="station" defaultValue={editing?.station ?? "line"}>
                {STATIONS.map((s) => (
                  <option key={s} value={s}>
                    {STATION_LABEL[s]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Day
              <select name="date" defaultValue={editing?.date ?? (drawer.mode === "add" ? drawer.date : undefined) ?? page.days[0]?.date}>
                {page.days.map((d) => (
                  <option key={d.date} value={d.date}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row">
            <label>
              Starts
              <select name="start" defaultValue={editing?.start ?? "16:00"}>
                {timeChoices(editing?.start).map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Ends
              <select name="end" defaultValue={editing?.end ?? "23:00"}>
                {timeChoices(editing?.end).map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="muted small">24-hour time. An end at or before the start means the next day.</p>
          {error ? (
            <p className="error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="drawer-actions">
            {editing ? (
              <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
                Delete
              </button>
            ) : null}
            <span className="spacer" />
            <button type="button" className="secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" disabled={busy}>
              {editing ? "Save changes" : "Add shift"}
            </button>
          </div>
        </form>
      </aside>
    </>
  );
}

const visible = (text: string) => [...text.replace(/\p{Cf}/gu, "").trim()].length;

function PublishPanel({ page }: { page: Page }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const invalid = page.findings.filter((f) => f.severity === "invalid").length;

  async function publish() {
    setBusy(true);
    setError(null);
    setDone(null);
    const r = await api<{ shifts: number }>("/api/schedule/publish", "POST", {
      locationId: page.location.id,
      weekStart: page.weekStart,
      ...(reason.trim() ? { overrideReason: reason } : {}),
      ...(page.yellow > 0 ? { acknowledgedYellow: acknowledged } : {}),
    });
    setBusy(false);
    if (!r.ok) return setError(describeFailure(r));
    setDone(`Published ${r.data.shifts} shifts. Staff see them now.`);
    setReason("");
    setAcknowledged(false);
    router.refresh();
  }

  const when = page.publication ? stamp(page.publication.publishedAt) : "";
  const status = page.publication
    ? page.publication.changedSince
      ? `Published ${when}. There are changes since then that staff do not see yet.`
      : `Published ${when}. Staff see this version.`
    : "Not published yet. Staff see nothing for this week.";
  // A week that is published and unchanged shows its state, not the form: there is nothing new to publish.
  const settled = Boolean(page.publication && !page.publication.changedSince);

  const steps: Array<{ ok: boolean; text: string }> = [];
  if (invalid) steps.push({ ok: false, text: `Fix ${invalid} invalid finding${invalid === 1 ? "" : "s"}: they block publishing` });
  steps.push(page.red ? { ok: visible(reason) >= 10, text: `Explain ${page.red} red finding${page.red === 1 ? "" : "s"} (10 characters or more)` } : { ok: true, text: "No red findings" });
  steps.push(page.yellow ? { ok: acknowledged, text: `Acknowledge ${page.yellow} yellow finding${page.yellow === 1 ? "" : "s"}` } : { ok: true, text: "No yellow findings" });

  return (
    <section className="card publish" id="publish" data-testid="publish-panel" aria-labelledby="publish-title">
      <div className="card-head">
        <h2 id="publish-title">Publish this week</h2>
      </div>
      {settled ? (
        <div className="published">
          <p className="published-head">
            <CircleCheckIcon size={18} />
            <b>Published</b>
            {page.publication?.override ? <span className="badge">with a written reason</span> : null}
          </p>
          <p data-testid="publish-status" className="muted small">
            {status}
          </p>
          {done ? (
            <p className="small" role="status" data-testid="publish-done">
              {done}
            </p>
          ) : null}
        </div>
      ) : (
        <p data-testid="publish-status" className={page.publication?.changedSince ? "notice warn small" : "muted small"}>
          {status}
        </p>
      )}
      {settled ? null : (
        <ol className="steps">
          {steps.map((s) => (
            <li key={s.text} className={s.ok ? "ok" : undefined}>
              {s.ok ? <CircleCheckIcon size={16} /> : <CircleIcon size={16} />}
              {s.text}
            </li>
          ))}
        </ol>
      )}
      <div className="stack">
        {!settled && page.red > 0 ? (
          <label>
            Why publish with {page.red} red finding{page.red === 1 ? "" : "s"}?
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} placeholder={reasonExample(page.findings)} />
          </label>
        ) : null}
        {!settled && page.yellow > 0 ? (
          <label className="check">
            <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />I saw the {page.yellow} yellow finding{page.yellow === 1 ? "" : "s"}.
          </label>
        ) : null}
        {!page.access.canPublish ? <p className="muted small">{page.access.canWrite ? "Publishing needs a plan. Drafts are saved as you go." : "Editing and publishing need an active plan."}</p> : null}
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
        {done && !settled ? (
          <p className="notice ok-notice" role="status" data-testid="publish-done">
            {done}
          </p>
        ) : null}
        {settled ? (
          <p className="muted small">Change a shift and this panel asks for a new publication.</p>
        ) : (
          <button type="button" className="wide" disabled={busy || !page.access.canPublish} onClick={() => void publish()} data-testid="publish-button">
            {busy ? "Publishing…" : page.publication ? "Publish this version" : "Publish week"}
          </button>
        )}
        <p className="muted small center">Each publication is kept as an insert-only snapshot with its reason.</p>
      </div>
    </section>
  );
}
